begin;

create table public.special_activity_oil_cart_releases (
 organization_id uuid not null,
 activity_id uuid not null,
 version integer not null,
 configuration jsonb not null,
 pool_snapshot jsonb not null,
 approved_by text not null,
 approved_at timestamptz not null default now(),
 primary key (activity_id,version),
 foreign key (activity_id,version) references public.special_activity_qualification_versions(activity_id,version)
);
create table public.special_activity_oil_cart_intents (
 organization_id uuid not null,
 request_id uuid not null,
 location_id uuid not null,
 member_id uuid not null,
 activity_id uuid not null,
 version integer not null,
 cart jsonb not null,
 method text not null check(method in ('CASH','CARD','TRANSFER','OTHER')),
 actor text not null,
 created_at timestamptz not null default now(),
 receipt_id uuid unique references public.transactions(id),
 primary key(organization_id,request_id),
 foreign key(activity_id,version) references public.special_activity_oil_cart_releases(activity_id,version)
);
create unique index oil_cart_one_unconfirmed_payment
 on public.special_activity_oil_cart_intents(organization_id,location_id,member_id) where receipt_id is null;
alter table public.special_activity_oil_cart_releases enable row level security;
alter table public.special_activity_oil_cart_intents enable row level security;
revoke all on public.special_activity_oil_cart_releases,public.special_activity_oil_cart_intents from public,anon,authenticated,service_role;

-- This validates a published version before allowing its first dedicated sale.
-- Draft edits are never written or normalized in-place.
create function public.special_activity_approve_oil_cart(p_org uuid,p_activity uuid,p_version int,p_updated timestamptz,p_actor text)
returns boolean language plpgsql security definer set search_path='' as $$
declare design public.special_activity_designs%rowtype; cfg jsonb; pool jsonb; bag_product_id text; items jsonb; normalized jsonb;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'oil_cart_approval_forbidden'; end if;
 select * into design from public.special_activity_designs where organization_id=p_org and id=p_activity
  and status='published' and qualification_activated_at is null and updated_at=p_updated for update;
 if not found or coalesce(btrim(design.published_design->>'rules'),'')='' then raise exception 'oil_cart_publication_required'; end if;
 select v.configuration into cfg from public.special_activity_qualification_versions v where v.activity_id=p_activity and v.version=p_version
    and v.version=(select max(q.version) from public.special_activity_qualification_versions q where q.activity_id=p_activity);
 if not found or cfg->>'checkoutActive' is distinct from 'false' or not(cfg ? 'oilBag') then raise exception 'oil_cart_version_invalid'; end if;
 bag_product_id:=cfg->'oilBag'->>'productId'; items:=cfg->'oilBag'->'eligibleProducts'; pool:=design.published_design->'prizePool';
 if coalesce(cfg->>'validDays','') !~ '^[1-9][0-9]{0,3}$' or (cfg->>'validDays')::int>3650
   or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 50
   or not exists(select from public.products where id::text=bag_product_id and organization_id=p_org and is_active and currency='TWD' and price_minor=500 and category='福袋')
   or exists(select from jsonb_array_elements_text(items) i(id) where not exists(select from public.products where id::text=i.id and organization_id=p_org and is_active and currency='TWD' and price_minor>0 and category='精油'))
 then raise exception 'oil_cart_catalog_invalid'; end if;
 if jsonb_typeof(pool) is distinct from 'array' or jsonb_array_length(pool)<>4 or exists(
  select from (values ('幸福獎','20'),('暖心獎','25'),('豐盛獎','30'),('金喜大獎','40')) required(name,amount)
  where not exists(select from jsonb_array_elements(pool) p where p->>'name'=required.name and p->'policy'->>'amount'=required.amount
    and p->'policy'->>'type'='percent_coupon'
    and coalesce(p->>'stock','')~'^[1-9][0-9]{0,5}$' and coalesce(p->>'weight','')~'^[1-9][0-9]{0,5}$')
 ) then raise exception 'oil_cart_prize_pool_invalid'; end if;
 select jsonb_agg(jsonb_set(p,'{policy}',(p->'policy')||jsonb_build_object('oilPurchaseLimit',null,'uses',1,'stackable',false,
   'items',(select jsonb_agg(jsonb_build_object('kind','product','id',id,'name',name) order by name,id)
      from public.products where organization_id=p_org and items ? id::text))) order by ord)
 into normalized from jsonb_array_elements(pool) with ordinality t(p,ord);
 insert into public.special_activity_oil_cart_releases(organization_id,activity_id,version,configuration,pool_snapshot,approved_by)
 values(p_org,p_activity,p_version,cfg||'{"oilCart":true}'::jsonb,normalized,p_actor) on conflict do nothing;
 if not found and not exists(select from public.special_activity_oil_cart_releases where organization_id=p_org and activity_id=p_activity
  and version=p_version and configuration=cfg||'{"oilCart":true}'::jsonb and pool_snapshot=normalized)
 then raise exception 'oil_cart_approval_requires_new_version'; end if;
 return true;
end;
$$;
revoke all on function public.special_activity_approve_oil_cart(uuid,uuid,int,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_approve_oil_cart(uuid,uuid,int,timestamptz,text) to service_role;

create function public.special_activity_oil_cart_bag_payment(p_org uuid,p_activity uuid,p_location uuid,p_member uuid,p_actor text,
 p_request uuid,p_items jsonb,p_method text,p_confirm boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 intent public.special_activity_oil_cart_intents%rowtype;
 snapshot public.special_activity_oil_cart_releases%rowtype;
 receipt uuid;
 unit uuid;
 bag_product_id uuid;
 capacity bigint;
 reserved bigint;
begin
 if p_request is null or p_confirm is null or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'oil_cart_payment_invalid'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('oil-cart-payment:'||p_org||':'||p_request,0));
 select * into intent from public.special_activity_oil_cart_intents where organization_id=p_org and request_id=p_request for update;
 if found then
  if (intent.activity_id,intent.location_id,intent.member_id,intent.cart,intent.method,intent.actor)
    is distinct from (p_activity,p_location,p_member,p_items,p_method,p_actor) then raise exception 'oil_cart_request_changed'; end if;
  if intent.receipt_id is not null then
    select id into unit from public.special_activity_oil_bag_units where organization_id=p_org and request_id=p_request;
    return jsonb_build_object('state','paid','receiptId',intent.receipt_id,'unitId',unit,'bagPaid',500);
  end if;
 elsif p_confirm then raise exception 'oil_cart_payment_intent_required';
 end if;
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
    or not exists(select from public.locations where organization_id=p_org and id=p_location and is_active)
 then raise exception 'oil_cart_member_or_location_unavailable'; end if;
 perform 1 from public.special_activity_designs where organization_id=p_org and id=p_activity for update;
 if not found then raise exception 'oil_cart_release_closed'; end if;
 if intent.request_id is null then
  select v.* into snapshot from public.special_activity_oil_cart_releases v
   join public.special_activity_free_bag_releases r using(organization_id,activity_id,version)
   join public.special_activity_designs a on a.id=v.activity_id
   where r.enabled and r.kind='oil' and r.organization_id=p_org and r.activity_id=p_activity and a.status='published'
   and a.qualification_activated_at is null
   and (nullif(a.published_design->>'startsAt','') is null or now()>=(a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei')
   and (nullif(a.published_design->>'endsAt','') is null or now()<(a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei');
  if not found then raise exception 'oil_cart_release_closed'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 30
   or exists(select from jsonb_array_elements(p_items) i where jsonb_typeof(i) is distinct from 'object'
    or i-'productId'-'quantity'<>'{}' or coalesce(i->>'productId','') !~ '^[a-f0-9-]{36}$'
    or jsonb_typeof(i->'quantity') is distinct from 'number' or coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,2}$'
    or not exists(select from public.products p where p.id::text=i->>'productId' and p.organization_id=p_org and p.is_active and p.currency='TWD' and p.price_minor>0)
    or i->>'productId'=snapshot.configuration->'oilBag'->>'productId')
   or not exists(select from jsonb_array_elements(p_items) i where snapshot.configuration->'oilBag'->'eligibleProducts' ? (i->>'productId')
     and exists(select from public.products where id::text=i->>'productId' and organization_id=p_org and category='精油'))
  then raise exception 'oil_cart_eligible_item_required'; end if;
  select sum((p->>'stock')::int) into capacity from jsonb_array_elements(snapshot.pool_snapshot) p;
  select (select count(*) from public.special_activity_oil_cart_intents i where i.activity_id=p_activity and i.version=snapshot.version and i.receipt_id is null)+
   (select count(*) from public.special_activity_oil_bag_sales s join public.special_activity_oil_bag_units u using(organization_id,request_id)
     where s.activity_id=p_activity and s.version=snapshot.version and (u.revoked_at is null or u.prize_slot is not null)) into reserved;
  if reserved>=capacity then raise exception 'oil_cart_sold_out'; end if;
  insert into public.special_activity_oil_cart_intents(organization_id,request_id,location_id,member_id,activity_id,version,cart,method,actor)
   values(p_org,p_request,p_location,p_member,p_activity,snapshot.version,p_items,p_method,p_actor);
 end if;
 if not p_confirm then return jsonb_build_object('state','pending','requestId',p_request,'due',500); end if;
 select * into strict snapshot from public.special_activity_oil_cart_releases
  where organization_id=p_org and activity_id=p_activity and version=intent.version;
 bag_product_id:=(snapshot.configuration->'oilBag'->>'productId')::uuid;
 insert into public.special_activity_paid_bag_checkout_scopes values(p_org,p_request,bag_product_id);
 receipt:=public.settle_standalone_product_checkout(p_org,p_location,p_member,p_actor,p_request,
   jsonb_build_array(jsonb_build_object('productId',bag_product_id,'quantity',1)),p_method,500);
 delete from public.special_activity_paid_bag_checkout_scopes where organization_id=p_org and request_id=p_request;
 insert into public.special_activity_oil_bag_sales(organization_id,request_id,activity_id,version,customer_id,
  receipt_id,quantity,configuration,pool_snapshot,checkout_payload)
 values(p_org,p_request,p_activity,intent.version,p_member,receipt,1,snapshot.configuration,snapshot.pool_snapshot,
   jsonb_build_array('oil-cart',p_items,p_method,500));
 insert into public.special_activity_oil_bag_units(organization_id,request_id,ordinal,expires_at)
 values(p_org,p_request,1,clock_timestamp()+make_interval(days=>(snapshot.configuration->>'validDays')::int)) returning id into unit;
 update public.special_activity_oil_cart_intents set receipt_id=receipt where organization_id=p_org and request_id=p_request;
 return jsonb_build_object('state','paid','receiptId',receipt,'unitId',unit,'bagPaid',500);
end;
$$;
revoke all on function public.special_activity_oil_cart_bag_payment(uuid,uuid,uuid,uuid,text,uuid,jsonb,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_cart_bag_payment(uuid,uuid,uuid,uuid,text,uuid,jsonb,text,boolean) to service_role;

CREATE OR REPLACE FUNCTION public.special_activity_stage_draw_oil_bag(p_org uuid, p_member uuid, p_unit uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare sale public.special_activity_oil_bag_sales%rowtype; unit public.special_activity_oil_bag_units%rowtype;
  weight_total bigint; ticket bigint; sample bigint; entropy bytea; selected record;
begin
 select s.* into sale from public.special_activity_oil_bag_sales s
  join public.special_activity_oil_bag_units u using(organization_id,request_id)
  where s.organization_id=p_org and s.customer_id=p_member and u.id=p_unit;
 if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'oil_bag_draw_unavailable'; end if;
 perform 1 from public.special_activity_designs where id=sale.activity_id and (sale.configuration->'oilCart'='true'::jsonb or status='draft' or (status='published' and exists(select 1
    from public.special_activity_free_bag_releases r where r.activity_id=sale.activity_id
      and r.organization_id=p_org and r.version=sale.version and r.kind='oil' and r.enabled))) for update;
 if not found then raise exception 'oil_bag_draw_unavailable'; end if;
 select * into unit from public.special_activity_oil_bag_units where id=p_unit for update;
 if exists(select from jsonb_array_elements(sale.pool_snapshot) p where not (p->'policy' ? 'oilPurchaseLimit'))
   and exists(select 1 from public.special_activity_free_bag_releases r where r.activity_id=sale.activity_id and r.enabled)
 then raise exception 'oil_bag_invalid_purchase_policy' using errcode='23514'; end if;
 if unit.prize_slot is not null then return sale.pool_snapshot->(unit.prize_slot-1); end if;
 if unit.review_required or unit.revoked_at is not null or unit.expires_at<=clock_timestamp()
 then raise exception 'oil_bag_draw_unavailable'; end if;
 perform 1 from public.transactions where id=sale.receipt_id and organization_id=p_org
   and customer_id=p_member and status='COMPLETED' and voided_at is null for share;
 if not found then raise exception 'oil_bag_draw_unavailable'; end if;

 select sum((p.prize->>'weight')::bigint) into weight_total
  from jsonb_array_elements(sale.pool_snapshot) with ordinality p(prize,slot)
  where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_oil_bag_sales s
    join public.special_activity_oil_bag_units u using(organization_id,request_id)
    where s.activity_id=sale.activity_id and u.prize_slot=p.slot and (sale.configuration->'oilCart' is distinct from 'true'::jsonb or s.version=sale.version));
 if coalesce(weight_total,0)<=0 then raise exception 'oil_bag_sold_out'; end if;
 loop
   entropy:=extensions.gen_random_bytes(4);
   sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3);
   exit when sample<4294967296::bigint-(4294967296::bigint%weight_total);
 end loop;
 ticket:=sample%weight_total;
 for selected in select p.prize,p.slot from jsonb_array_elements(sale.pool_snapshot) with ordinality p(prize,slot)
   where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_oil_bag_sales s
    join public.special_activity_oil_bag_units u using(organization_id,request_id)
    where s.activity_id=sale.activity_id and u.prize_slot=p.slot and (sale.configuration->'oilCart' is distinct from 'true'::jsonb or s.version=sale.version)) order by p.slot
 loop
   if ticket<(selected.prize->>'weight')::bigint then
     update public.special_activity_oil_bag_units set prize_slot=selected.slot,drawn_at=clock_timestamp() where id=p_unit;
     return selected.prize;
   end if;
   ticket:=ticket-(selected.prize->>'weight')::bigint;
 end loop;
 raise exception 'oil_bag_draw_unavailable';
end;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_free_bag_member_draw(p_org uuid, p_activity uuid, p_member uuid, p_unit uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.special_activity_free_bag_releases%rowtype; result jsonb;
begin
  if exists(select from public.special_activity_oil_bag_units u join public.special_activity_oil_bag_sales s using(organization_id,request_id)
    where u.id=p_unit and s.activity_id=p_activity and s.organization_id=p_org and s.customer_id=p_member
    and s.configuration->'oilCart'='true'::jsonb) then
    result:=public.special_activity_stage_draw_oil_bag(p_org,p_member,p_unit);
    return jsonb_build_object('id',p_unit,'prize',result->>'name');
  end if;
  select release.* into r from public.special_activity_free_bag_releases release
  join public.special_activity_designs a on a.id=release.activity_id and a.organization_id=release.organization_id
    and a.status='published' and a.qualification_activated_at is null
  where release.activity_id=p_activity and release.organization_id=p_org and release.enabled for share of release;
  if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return null; end if;
  if r.kind='oil' then
    if not exists(select 1 from public.special_activity_oil_bag_units u
      join public.special_activity_oil_bag_sales s using(organization_id,request_id)
      where u.id=p_unit and s.activity_id=p_activity and s.version=r.version and s.customer_id=p_member and s.organization_id=p_org
        and s.pool_snapshot->0->'policy' ? 'oilPurchaseLimit')
    then return null; end if;
    result:=public.special_activity_stage_draw_oil_bag(p_org,p_member,p_unit);
    return jsonb_build_object('id',p_unit,'prize',result->>'name');
  end if;
  if not exists(select 1 from public.special_activity_qualified_course_bag_units u
    join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
    where u.id=p_unit and o.activity_id=p_activity and o.version=r.version and o.customer_id=p_member and o.organization_id=p_org)
  then return null; end if;
  return public.special_activity_stage_draw_qualified_course_bag(p_org,p_member,p_unit);
end;
$function$;

create or replace function public.special_activity_free_bag_member_rights(p_org uuid,p_activity uuid,p_member uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with release as (
    select r.* from public.special_activity_free_bag_releases r
    join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=p_org and a.status='published'
      and a.qualification_activated_at is null
    where r.activity_id=p_activity and r.organization_id=p_org and r.enabled
      and public.customer_line_membership_is_current(p_org,p_member)
  ), units as (
    select u.id,s.receipt_id,s.version,u.expires_at,case
      when u.review_required or t.status='VOIDED' then 'review'
      when u.revoked_at is not null then 'revoked'
      when u.drawn_at is not null then 'drawn'
      when u.expires_at<=now() then 'expired'
      when t.status='COMPLETED' and t.voided_at is null then 'ready' else 'pending' end as state
    from public.special_activity_oil_bag_sales s
    join public.special_activity_oil_bag_units u on u.organization_id=s.organization_id and u.request_id=s.request_id
    join public.transactions t on t.id=s.receipt_id and t.organization_id=s.organization_id
    where s.organization_id=p_org and s.activity_id=p_activity and s.customer_id=p_member
      and public.customer_line_membership_is_current(p_org,p_member)
      and (s.configuration->'oilCart'='true'::jsonb or exists(
        select from release r where r.kind='oil' and r.version=s.version))
    union all
    select u.id,o.bag_receipt_id,o.version,o.expires_at,case
      when exists(select from public.special_activity_paid_bag_refund_reviews rvr where rvr.receipt_id=t.id and rvr.organization_id=o.organization_id) or b.status='VOIDED' or t.status='VOIDED' or t.voided_at is not null then 'review'
      when u.drawn_at is not null then 'drawn'
      when o.expires_at<=now() then 'expired'
      when t.status='COMPLETED' and t.voided_at is null then 'ready' else 'pending' end
    from release r
    join public.special_activity_qualified_course_bag_orders o on r.kind='course' and o.activity_id=r.activity_id and o.version=r.version
      and o.customer_id=p_member and o.organization_id=r.organization_id
    join public.special_activity_qualified_course_bag_units u on u.organization_id=o.organization_id and u.request_id=o.request_id
    join public.transactions t on t.id=o.bag_receipt_id and t.organization_id=r.organization_id
    left join public.special_activity_booking_evidence b on b.transaction_id=o.booking_receipt_id and b.organization_id=r.organization_id
  ), awards as (
    select d.id,d.prize_name,d.created_at,d.redeemed_at,d.expires_at,d.review_required or u.state='review' as review_required,
      d.award_snapshot as policy, (select count(*) from public.special_activity_award_uses x where x.draw_id=d.id) as used,
      oil.unit_limit as "oilPurchaseLimit",oil.units_used as "oilPurchasedQuantity",
      (select coalesce(jsonb_agg(to_jsonb(h)),'[]'::jsonb)
        from public.special_activity_award_receipt_history(p_org,p_activity,p_member) h where h.draw_id=d.id) as redemptions
    from units u join public.special_activity_draw_records d on d.id=u.id and d.activity_id=p_activity and d.member_id=p_member::text
    left join public.special_activity_oil_bag_awards oil on oil.draw_id=d.id
    order by d.created_at desc,d.id limit 100
  )
  select jsonb_build_object(
    'remaining',(select count(*) from units where state='ready'),
    'nextUnitId',(select id from units where state='ready' order by expires_at,id limit 1),
    'records',(select coalesce(jsonb_agg(to_jsonb(a)),'[]'::jsonb) from awards a))
  where exists(select from release) or exists(select from units);
$$;

commit;
