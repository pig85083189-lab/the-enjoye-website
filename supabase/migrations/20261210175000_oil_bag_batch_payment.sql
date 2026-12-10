begin;
alter table public.special_activity_oil_cart_intents
 add column bag_quantity integer not null default 1 check (bag_quantity between 1 and 999);

create or replace function public.special_activity_oil_cart_bag_payment(p_org uuid,p_activity uuid,p_location uuid,p_member uuid,p_actor text,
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
  if intent.bag_quantity<>1 then raise exception 'oil_cart_request_changed'; end if;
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
  select (select coalesce(sum(i.bag_quantity),0) from public.special_activity_oil_cart_intents i where i.activity_id=p_activity and i.version=snapshot.version and i.receipt_id is null)+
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

create or replace function public.special_activity_oil_cart_guard_legacy_sale()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.special_activity_oil_cart_releases v
    where v.organization_id=new.organization_id and v.activity_id=new.activity_id and v.version=new.version)
    and not exists(select from public.special_activity_oil_cart_intents i
      where i.organization_id=new.organization_id and i.request_id=new.request_id and i.activity_id=new.activity_id
      and i.version=new.version and i.member_id=new.customer_id and new.quantity=i.bag_quantity and new.configuration->'oilCart'='true'::jsonb)
 then raise exception 'oil_cart_requires_staged_payment'; end if;
 return new;
end;
$$;

create or replace function public.special_activity_oil_cart_batch_payment(p_org uuid,p_activity uuid,p_location uuid,p_member uuid,p_actor text,
 p_request uuid,p_quantity integer,p_method text,p_confirm boolean,p_received bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 intent public.special_activity_oil_cart_intents%rowtype;
 snapshot public.special_activity_oil_cart_releases%rowtype;
 receipt uuid;
 units jsonb;
 p_items constant jsonb := '[]'::jsonb;
 bag_product_id uuid;
 capacity bigint;
 reserved bigint;
begin
 if p_quantity is null or p_quantity not between 1 and 999
   or (p_confirm and p_received is distinct from 500::bigint*p_quantity) then raise exception 'oil_cart_amount_changed'; end if;
 if p_request is null or p_confirm is null or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'oil_cart_payment_invalid'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('oil-cart-payment:'||p_org||':'||p_request,0));
 select * into intent from public.special_activity_oil_cart_intents where organization_id=p_org and request_id=p_request for update;
 if found then
  if intent.bag_quantity<>p_quantity then raise exception 'oil_cart_request_changed'; end if;
  if (intent.activity_id,intent.location_id,intent.member_id,intent.cart,intent.method,intent.actor)
    is distinct from (p_activity,p_location,p_member,p_items,p_method,p_actor) then raise exception 'oil_cart_request_changed'; end if;
  if intent.receipt_id is not null then
    select jsonb_agg(id order by ordinal) into units from public.special_activity_oil_bag_units where organization_id=p_org and request_id=p_request;
    return jsonb_build_object('state','paid','receiptId',intent.receipt_id,'unitIds',units,'quantity',p_quantity,'bagPaid',500*p_quantity);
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
  select sum((p->>'stock')::int) into capacity from jsonb_array_elements(snapshot.pool_snapshot) p;
  select (select coalesce(sum(i.bag_quantity),0) from public.special_activity_oil_cart_intents i where i.activity_id=p_activity and i.version=snapshot.version and i.receipt_id is null)+
   (select count(*) from public.special_activity_oil_bag_sales s join public.special_activity_oil_bag_units u using(organization_id,request_id)
     where s.activity_id=p_activity and s.version=snapshot.version and (u.revoked_at is null or u.prize_slot is not null)) into reserved;
  if reserved+p_quantity>capacity then raise exception 'oil_cart_sold_out'; end if;
  insert into public.special_activity_oil_cart_intents(organization_id,request_id,location_id,member_id,activity_id,version,cart,method,actor,bag_quantity)
   values(p_org,p_request,p_location,p_member,p_activity,snapshot.version,p_items,p_method,p_actor,p_quantity);
 end if;
 if not p_confirm then return jsonb_build_object('state','pending','requestId',p_request,'quantity',p_quantity,'due',500*p_quantity); end if;
 select * into strict snapshot from public.special_activity_oil_cart_releases
  where organization_id=p_org and activity_id=p_activity and version=intent.version;
 bag_product_id:=(snapshot.configuration->'oilBag'->>'productId')::uuid;
 insert into public.special_activity_paid_bag_checkout_scopes values(p_org,p_request,bag_product_id);
 receipt:=public.settle_standalone_product_checkout(p_org,p_location,p_member,p_actor,p_request,
   jsonb_build_array(jsonb_build_object('productId',bag_product_id,'quantity',p_quantity)),p_method,500*p_quantity);
 delete from public.special_activity_paid_bag_checkout_scopes where organization_id=p_org and request_id=p_request;
 insert into public.special_activity_oil_bag_sales(organization_id,request_id,activity_id,version,customer_id,
  receipt_id,quantity,configuration,pool_snapshot,checkout_payload)
 values(p_org,p_request,p_activity,intent.version,p_member,receipt,p_quantity,snapshot.configuration,snapshot.pool_snapshot,
   jsonb_build_array('oil-cart',p_items,p_method,500*p_quantity));
 insert into public.special_activity_oil_bag_units(organization_id,request_id,ordinal,expires_at)
 select p_org,p_request,ordinal,clock_timestamp()+make_interval(days=>(snapshot.configuration->>'validDays')::int)
 from generate_series(1,p_quantity) as g(ordinal);
 select jsonb_agg(id order by ordinal) into units from public.special_activity_oil_bag_units
 where organization_id=p_org and request_id=p_request;
 update public.special_activity_oil_cart_intents set receipt_id=receipt where organization_id=p_org and request_id=p_request;
 return jsonb_build_object('state','paid','receiptId',receipt,'unitIds',units,'quantity',p_quantity,'bagPaid',500*p_quantity);
end;
$$;

-- Enable service access only with unit-scoped settlement and refund handling.
revoke all on function public.special_activity_oil_cart_batch_payment(uuid,uuid,uuid,uuid,text,uuid,integer,text,boolean,bigint)
 from public,anon,authenticated,service_role;
commit;
