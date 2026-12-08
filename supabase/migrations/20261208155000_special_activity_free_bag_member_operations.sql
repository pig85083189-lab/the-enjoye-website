begin;

-- Empty on migration. Formal operations require a specific approved
-- organization, activity and immutable qualification version.
create table public.special_activity_free_bag_releases (
  activity_id uuid primary key,
  version integer not null,
  organization_id uuid not null references public.organizations(id),
  kind text not null check(kind in ('oil','course')),
  enabled boolean not null default false,
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version),
  check(activity_id<>'1f394965-143c-4c0d-a24c-74ba09ecd90b')
);
alter table public.special_activity_free_bag_releases enable row level security;
revoke all on public.special_activity_free_bag_releases from public,anon,authenticated,service_role;

create function public.special_activity_free_bag_member_booking_source(p_org uuid,p_activity uuid,p_member uuid,p_unit uuid)
returns uuid language sql stable security definer set search_path='' as $$
  select o.booking_receipt_id from public.special_activity_qualified_course_bag_units u
  join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
  join public.special_activity_free_bag_releases r on r.activity_id=o.activity_id and r.organization_id=o.organization_id
    and r.version=o.version and r.kind='course' and r.enabled
  join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=p_org
    and a.status='published' and a.qualification_activated_at is null
  where u.id=p_unit and u.drawn_at is null and o.expires_at>now()
    and o.organization_id=p_org and o.activity_id=p_activity and o.customer_id=p_member
    and public.customer_line_membership_is_current(p_org,p_member);
$$;
revoke all on function public.special_activity_free_bag_member_booking_source(uuid,uuid,uuid,uuid)
from public,anon,authenticated,service_role;
grant execute on function public.special_activity_free_bag_member_booking_source(uuid,uuid,uuid,uuid) to service_role;

create function public.special_activity_free_bag_member_draw(p_org uuid,p_activity uuid,p_member uuid,p_unit uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.special_activity_free_bag_releases%rowtype; result jsonb;
begin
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
$$;
revoke all on function public.special_activity_free_bag_member_draw(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_free_bag_member_draw(uuid,uuid,uuid,uuid) to service_role;

create or replace function public.special_activity_stage_draw_oil_bag(p_org uuid,p_member uuid,p_unit uuid)
returns jsonb language plpgsql set search_path='' as $$
declare sale public.special_activity_oil_bag_sales%rowtype; unit public.special_activity_oil_bag_units%rowtype;
  weight_total bigint; ticket bigint; sample bigint; entropy bytea; selected record;
begin
 select s.* into sale from public.special_activity_oil_bag_sales s
  join public.special_activity_oil_bag_units u using(organization_id,request_id)
  where s.organization_id=p_org and s.customer_id=p_member and u.id=p_unit;
 if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'oil_bag_draw_unavailable'; end if;
 perform 1 from public.special_activity_designs where id=sale.activity_id and (status='draft' or (status='published' and exists(select 1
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
    where s.activity_id=sale.activity_id and u.prize_slot=p.slot);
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
    where s.activity_id=sale.activity_id and u.prize_slot=p.slot) order by p.slot
 loop
   if ticket<(selected.prize->>'weight')::bigint then
     update public.special_activity_oil_bag_units set prize_slot=selected.slot,drawn_at=clock_timestamp() where id=p_unit;
     return selected.prize;
   end if;
   ticket:=ticket-(selected.prize->>'weight')::bigint;
 end loop;
 raise exception 'oil_bag_draw_unavailable';
end;
$$;

create or replace function public.special_activity_stage_draw_qualified_course_bag(p_org uuid,p_member uuid,p_unit uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  o public.special_activity_qualified_course_bag_orders%rowtype;
  slot int; picked jsonb; policy jsonb; course_ids jsonb; grant_id uuid; prize_id uuid;
  available jsonb; total bigint; sample bigint; entropy bytea; ticket bigint; entry jsonb;
begin
  select orders.* into o from public.special_activity_qualified_course_bag_units units
    join public.special_activity_qualified_course_bag_orders orders using(organization_id,request_id)
    where units.id=p_unit and orders.organization_id=p_org and orders.customer_id=p_member;
  if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
  then raise exception 'course_bag_draw_unavailable' using errcode='23514'; end if;
  perform 1 from public.special_activity_designs a where a.id=o.activity_id and a.organization_id=p_org
    and (a.status='draft' or (a.status='published' and exists(select 1
    from public.special_activity_free_bag_releases r where r.activity_id=o.activity_id
      and r.organization_id=p_org and r.version=o.version and r.kind='course' and r.enabled))) and a.qualification_activated_at is null for update;
  if not found then raise exception 'course_bag_draw_unavailable' using errcode='23514'; end if;
  select prize_slot into strict slot from public.special_activity_qualified_course_bag_units where id=p_unit for update;
  if slot is not null then return jsonb_build_object('id',p_unit,'prize',o.pool_snapshot->(slot-1)->>'name'); end if;
  if o.expires_at<=clock_timestamp() or not public.special_activity_qualified_course_bag_source_valid(p_unit,true)
  then raise exception 'course_bag_draw_pending_receipt' using errcode='23514'; end if;

  select sum((p.prize->>'weight')::bigint),jsonb_agg(jsonb_build_object('slot',p.pos,'prize',p.prize) order by p.pos)
  into total,available
  from jsonb_array_elements(o.pool_snapshot) with ordinality p(prize,pos)
  where (p.prize->>'stock')::int>(select count(*) from public.special_activity_qualified_course_bag_units u
    join public.special_activity_qualified_course_bag_orders b using(organization_id,request_id)
    where b.activity_id=o.activity_id and u.prize_slot=p.pos);
  if coalesce(total,0)=0 then raise exception 'course_bag_pool_sold_out' using errcode='23514'; end if;
  loop
    entropy:=extensions.gen_random_bytes(4);
    sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3);
    exit when sample<4294967296::bigint-(4294967296::bigint%total);
  end loop;
  ticket:=sample%total;
  for entry in select value from jsonb_array_elements(available) loop
    picked:=entry->'prize';
    if ticket<(picked->>'weight')::bigint then slot:=(entry->>'slot')::int; exit; end if;
    ticket:=ticket-(picked->>'weight')::bigint;
  end loop;
  policy:=picked->'policy';

  -- Only catalog IDs or aliases proven by the same immutable qualification
  -- rules AND by the paid Booking receipt can resolve an applicable course.
  select jsonb_agg(distinct to_jsonb(s.app_id)) into course_ids
    from public.services s join jsonb_array_elements(policy->'items') i on i->>'kind'='service'
    and (i->>'id'=s.id::text or exists(select 1 from jsonb_array_elements(o.configuration_snapshot->'conditions') c
      where c->>'kind'='service' and c->>'value'=i->>'id' and c->>'reference'=s.app_id
        and (o.booking_snapshot->'service_keys' ? s.app_id)))
    where s.organization_id=p_org and s.app_id is not null and s.is_active and s.currency='TWD';
  if course_ids is null then raise exception 'course_bag_course_mapping_unavailable' using errcode='23514'; end if;
  if policy ? 'uses' and coalesce(policy->>'uses','') !~ '^[1-9][0-9]?$|^100$'
  then raise exception 'course_bag_policy_unavailable' using errcode='23514'; end if;
  policy:=jsonb_build_object('minimum',0,'uses',1,'stackable',false)||policy||
    jsonb_build_object('qualifiedCourseAppIds',course_ids);
  insert into public.special_activity_entitlements(activity_id,member_id,grant_key,granted,used)
  values(o.activity_id,p_member::text,p_unit,0,0) on conflict (activity_id,member_id) do nothing;
  select id into strict grant_id from public.special_activity_entitlements
    where activity_id=o.activity_id and member_id=p_member::text and granted=0 and used=0;
  insert into public.special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining,award_snapshot)
  values(o.activity_id,picked->>'name',1,0,0,policy) returning id into prize_id;
  insert into public.special_activity_draw_records(id,activity_id,member_id,entitlement_id,prize_id,request_id,prize_name)
  values(p_unit,o.activity_id,p_member::text,grant_id,prize_id,p_unit,picked->>'name');
  update public.special_activity_qualified_course_bag_units set prize_slot=slot,drawn_at=clock_timestamp() where id=p_unit;
  return jsonb_build_object('id',p_unit,'prize',picked->>'name');
end;
$$;

create function public.special_activity_free_bag_member_rights(p_org uuid,p_activity uuid,p_member uuid)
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
    from release r
    join public.special_activity_oil_bag_sales s on r.kind='oil' and s.activity_id=r.activity_id and s.version=r.version
      and s.customer_id=p_member and s.organization_id=r.organization_id
    join public.special_activity_oil_bag_units u on u.organization_id=s.organization_id and u.request_id=s.request_id
    join public.transactions t on t.id=s.receipt_id and t.organization_id=r.organization_id
    union all
    select u.id,o.bag_receipt_id,o.version,o.expires_at,case
      when b.status='VOIDED' or t.status='VOIDED' or t.voided_at is not null then 'review'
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
  from release;
$$;
revoke all on function public.special_activity_free_bag_member_rights(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_free_bag_member_rights(uuid,uuid,uuid) to service_role;

create or replace function public.special_activity_stage_oil_bag_checkout(
 p_org uuid,p_activity uuid,p_version integer,p_location uuid,p_customer uuid,p_actor text,
 p_request uuid,p_items jsonb,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare previous public.special_activity_oil_bag_sales%rowtype; program jsonb; rules jsonb; pool jsonb;
 bag_product text; bag_count integer; capacity bigint; allocated bigint; eligible_products jsonb;
 receipt uuid; expires integer; payload jsonb;
begin
 if p_org is null or p_activity is null or p_version is null or p_location is null or p_customer is null or p_request is null
   or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER') or p_received is null or p_received<=0
   or not coalesce(public.is_operational_staff_id(p_actor),false)
   or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' or jsonb_typeof(p_items) is distinct from 'array'
 then raise exception 'invalid_oil_bag_checkout' using errcode='22023'; end if;

 if jsonb_array_length(p_items) not between 2 and 30 or exists(select 1 from jsonb_array_elements(p_items) line
     where jsonb_typeof(line) is distinct from 'object'
       or not (line ?& array['productId','quantity'])
       or (line-'productId'-'quantity')<>'{}'::jsonb
       or coalesce(line->>'productId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       or jsonb_typeof(line->'quantity') is distinct from 'number'
       or coalesce(line->>'quantity','') !~ '^[1-9][0-9]{0,2}$'
       or line->>'productId'='5f915847-d724-44b9-b07e-06f94b1ef813')
 then raise exception 'invalid_oil_bag_lines' using errcode='22023'; end if;
 if (select count(distinct line->>'productId') from jsonb_array_elements(p_items) line)<>jsonb_array_length(p_items)
 then raise exception 'duplicate_oil_bag_cart_line' using errcode='22023'; end if;

 payload:=jsonb_build_array(p_activity,p_version,p_location,p_customer,p_actor,p_items,p_method,p_received);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('oil-bag-receipt:'||p_org||':'||p_request,0));
 select * into previous from public.special_activity_oil_bag_sales where organization_id=p_org and request_id=p_request;
 if found then
   if previous.checkout_payload is distinct from payload then raise exception 'oil_bag_request_changed' using errcode='23505'; end if;
   return previous.receipt_id;
 end if;
 if not coalesce(public.customer_line_membership_is_current(p_org,p_customer),false)
 then raise exception 'oil_bag_member_required' using errcode='23514'; end if;

 select a.draft->'prizePool' into pool from public.special_activity_designs a
  where a.id=p_activity and a.organization_id=p_org and (a.status='draft' or (a.status='published' and exists(select 1
    from public.special_activity_free_bag_releases rel where rel.activity_id=p_activity and rel.organization_id=p_org
      and rel.version=p_version and rel.kind='oil' and rel.enabled))) and a.qualification_activated_at is null for update;
 if not found or jsonb_typeof(pool) is distinct from 'array' then raise exception 'oil_bag_draft_unavailable'; end if;
 select configuration into program from public.special_activity_qualification_versions
   where activity_id=p_activity and version=p_version
     and version=(select max(v.version) from public.special_activity_qualification_versions v where v.activity_id=p_activity);
 if not found or program->>'checkoutActive' is distinct from 'false' or program ? 'topUpTiers'
 then raise exception 'oil_bag_draft_unavailable'; end if;
 rules:=program->'oilBag';
 bag_product:=rules->>'productId';
 eligible_products:=rules->'eligibleProducts';

 if coalesce(bag_product,'') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   or bag_product='5f915847-d724-44b9-b07e-06f94b1ef813'
   or jsonb_typeof(eligible_products) is distinct from 'array'
   or coalesce(program->>'validDays','') !~ '^[1-9][0-9]{0,3}$'
 then raise exception 'oil_bag_draft_unavailable'; end if;
 expires:=(program->>'validDays')::integer;
 if expires>3650 or jsonb_array_length(eligible_products) not between 1 and 50
   or eligible_products ? bag_product
   or exists(select 1 from jsonb_array_elements_text(eligible_products) p(id)
       where not exists(select 1 from public.products q where q.id::text=p.id and q.organization_id=p_org
          and q.is_active and q.currency='TWD' and q.price_minor>0))
   or not exists(select 1 from public.products p where p.id::text=bag_product and p.organization_id=p_org
      and p.is_active and p.currency='TWD' and p.price_minor=500)
 then raise exception 'oil_bag_draft_unavailable'; end if;

 select (line->>'quantity')::integer into bag_count from jsonb_array_elements(p_items) line where line->>'productId'=bag_product;
 if bag_count is null or not exists(select 1 from jsonb_array_elements(p_items) line where eligible_products ? (line->>'productId'))
 then raise exception 'oil_bag_requires_eligible_product_and_bag' using errcode='23514'; end if;
 if jsonb_array_length(pool) not between 1 and 50 or exists(select 1 from jsonb_array_elements(pool) prize
    where coalesce(prize->'policy'->>'type','')<>'percent_coupon'
      or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]?$'
      or coalesce(prize->'policy'->>'uses','') !~ '^[1-9][0-9]?$|^100$'
      or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
      or nullif(btrim(prize->>'name'),'') is null
      or not exists(select 1 from jsonb_array_elements(prize->'policy'->'items') item
          where item->>'kind'='product' and eligible_products ? (item->>'id')))
 then raise exception 'oil_bag_pool_invalid'; end if;
 if exists(select 1 from public.special_activity_oil_bag_sales
     where activity_id=p_activity and pool_snapshot is distinct from pool)
 then raise exception 'oil_bag_pool_changed'; end if;

 select sum((prize->>'stock')::bigint) into capacity from jsonb_array_elements(pool) prize;
 select count(*) into allocated from public.special_activity_oil_bag_sales s
   join public.special_activity_oil_bag_units u using(organization_id,request_id)
   where s.activity_id=p_activity and u.revoked_at is null;
 if allocated+bag_count>capacity then raise exception 'oil_bag_sold_out' using errcode='23514'; end if;

 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_request,0));
 if exists(select 1 from public.product_checkout_requests where organization_id=p_org and request_id=p_request)
 then raise exception 'oil_bag_request_changed' using errcode='23505'; end if;
 -- Existing settlement verifies the full cart total and applies retail stock.
 receipt:=public.settle_standalone_product_checkout(
    p_org,p_location,p_customer,p_actor,p_request,p_items,p_method,p_received
 );
 if not exists(select 1 from public.transactions t where t.id=receipt and t.organization_id=p_org
      and t.customer_id=p_customer and t.status='COMPLETED' and t.voided_at is null and t.total_minor=p_received)
   or (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
       where p.organization_id=p_org and p.transaction_id=receipt)<>p_received
   or not exists(select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=receipt
       and i.type='PRODUCT' and i.reference_id=bag_product and i.quantity=bag_count
       and i.unit_price_minor=500 and i.line_total_minor=500*bag_count and i.discount_amount_minor=0)
   or not exists(select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=receipt
       and i.type='PRODUCT' and eligible_products ? i.reference_id and i.line_total_minor>0)
 then raise exception 'oil_bag_receipt_unconfirmed'; end if;

 insert into public.special_activity_oil_bag_sales(organization_id,request_id,activity_id,version,customer_id,
   receipt_id,quantity,configuration,pool_snapshot,checkout_payload)
 values(p_org,p_request,p_activity,p_version,p_customer,receipt,bag_count,program,pool,payload);
 insert into public.special_activity_oil_bag_units(organization_id,request_id,ordinal,expires_at)
 select p_org,p_request,i,clock_timestamp()+make_interval(days=>expires) from generate_series(1,bag_count) i;
 return receipt;
end;
$$;

create or replace function public.special_activity_stage_course_bag_checkout(
 p_org uuid,p_activity uuid,p_version integer,p_location uuid,p_member uuid,p_actor text,
 p_request uuid,p_booking_receipt uuid,p_quantity integer,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare prior public.special_activity_qualified_course_bag_orders%rowtype;
 booking public.special_activity_booking_evidence%rowtype;
 config jsonb; pool jsonb; product_id text; receipt uuid; payload jsonb; valid_days integer;
begin
 if p_org is null or p_activity is null or p_version is null or p_location is null or p_member is null
   or p_request is null or p_booking_receipt is null
   or p_quantity is null or p_quantity not between 1 and 999
   or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
   or p_received is distinct from p_quantity::bigint*500
   or not coalesce(public.is_operational_staff_id(p_actor),false)
   or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b'
 then raise exception 'course_bag_checkout_invalid' using errcode='22023'; end if;

 payload:=jsonb_build_array(p_activity,p_version,p_location,p_member,p_actor,p_booking_receipt,p_quantity,p_method,p_received);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('qualified-course-bag:'||p_org||':'||p_request,0));
 select * into prior from public.special_activity_qualified_course_bag_orders where organization_id=p_org and request_id=p_request;
 if found then
   if prior.checkout_payload is distinct from payload then raise exception 'course_bag_request_changed' using errcode='23505'; end if;
   return prior.bag_receipt_id;
 end if;
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'course_bag_member_required' using errcode='23514'; end if;

 select a.draft->'prizePool' into pool from public.special_activity_designs a where a.id=p_activity and a.organization_id=p_org
   and (a.status='draft' or (a.status='published' and exists(select 1
    from public.special_activity_free_bag_releases rel where rel.activity_id=p_activity and rel.organization_id=p_org
      and rel.version=p_version and rel.kind='course' and rel.enabled))) and a.qualification_activated_at is null for update;
 if not found or jsonb_typeof(pool) is distinct from 'array' then raise exception 'course_bag_draft_unavailable'; end if;
 select v.configuration into config from public.special_activity_qualification_versions v
   where v.activity_id=p_activity and v.version=p_version
     and v.version=(select max(w.version) from public.special_activity_qualification_versions w where w.activity_id=p_activity);
 if not found or config->>'runtimeVersion' is distinct from '2' or config->>'checkoutActive' is distinct from 'false'
   or jsonb_typeof(config->'conditions') is distinct from 'array' or config ? 'oilBag' or config ? 'topUpTiers'
 then raise exception 'course_bag_draft_unavailable'; end if;
 product_id:=config->'courseBag'->>'productId';
 if coalesce(product_id,'') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   or product_id='5f915847-d724-44b9-b07e-06f94b1ef813'
   or coalesce(config->>'validDays','') !~ '^[1-9][0-9]{0,3}$'
   or not exists(select 1 from public.products p where p.id::text=product_id and p.organization_id=p_org
         and p.is_active and p.currency='TWD' and p.price_minor=500)
 then raise exception 'course_bag_draft_unavailable'; end if;
 valid_days:=(config->>'validDays')::integer;
 if valid_days>3650 or jsonb_array_length(pool) not between 1 and 50
  or exists(select 1 from jsonb_array_elements(pool) prize
    where coalesce(prize->'policy'->>'type','')<>'fixed_price'
      or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
      or not exists(select 1 from jsonb_array_elements(prize->'policy'->'items') item where item->>'kind'='service'))
 then raise exception 'course_bag_pool_invalid'; end if;
 if exists(select 1 from public.special_activity_qualified_course_bag_orders
     where activity_id=p_activity and pool_snapshot is distinct from pool)
   or (select coalesce(sum(quantity),0) from public.special_activity_qualified_course_bag_orders t
       where t.activity_id=p_activity)+p_quantity>(select sum((x->>'stock')::bigint) from jsonb_array_elements(pool) x)
 then raise exception 'course_bag_pool_unavailable'; end if;

 -- Booking evidence is imported by the existing server-only cross-DB bridge.
 -- Require a fresh observation for this member, and do not use a browser-
 -- supplied course name, amount, payment state, or cross-database ID mapping.
 select * into booking from public.special_activity_booking_evidence
   where organization_id=p_org and transaction_id=p_booking_receipt and customer_id=p_member
     and status='COMPLETED' and total_minor>0
     and observed_at between clock_timestamp()-interval '3 minutes' and clock_timestamp()
   for share;
 if not found or not exists(
    select 1 from jsonb_array_elements(config->'conditions') c
      cross join lateral jsonb_array_elements(jsonb_build_array(c)||coalesce(c->'alternatives','[]'::jsonb)) entry
      where c->>'kind'='service' and
        (entry->>'value'=any(booking.service_keys) or entry->>'reference'=any(booking.service_keys)))
   or not public.special_activity_verified_checkout_evidence(p_org,p_booking_receipt,config)
 then raise exception 'course_bag_treatment_payment_required' using errcode='23514'; end if;
 if exists(select 1 from public.special_activity_qualified_course_bag_orders
   where activity_id=p_activity and booking_receipt_id=p_booking_receipt)
 then raise exception 'course_bag_treatment_already_linked' using errcode='23505'; end if;

 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_request,0));
 if exists(select 1 from public.product_checkout_requests where organization_id=p_org and request_id=p_request)
 then raise exception 'course_bag_request_changed' using errcode='23505'; end if;
 receipt:=public.settle_standalone_product_checkout(p_org,p_location,p_member,p_actor,p_request,
   jsonb_build_array(jsonb_build_object('productId',product_id,'quantity',p_quantity)),p_method,p_received);
 if not exists(select 1 from public.transactions t where t.id=receipt and t.organization_id=p_org
    and t.customer_id=p_member and t.status='COMPLETED' and t.voided_at is null and t.total_minor=p_received)
  or (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
        where p.organization_id=p_org and p.transaction_id=receipt)<>p_received
 then raise exception 'course_bag_receipt_unconfirmed'; end if;

 insert into public.special_activity_qualified_course_bag_orders(organization_id,request_id,activity_id,version,
    customer_id,booking_receipt_id,bag_receipt_id,quantity,booking_snapshot,configuration_snapshot,pool_snapshot,checkout_payload,expires_at)
 values(p_org,p_request,p_activity,p_version,p_member,p_booking_receipt,receipt,p_quantity,
   to_jsonb(booking),config,pool,payload,clock_timestamp()+make_interval(days=>valid_days));
 return receipt;
end;
$$;

commit;
