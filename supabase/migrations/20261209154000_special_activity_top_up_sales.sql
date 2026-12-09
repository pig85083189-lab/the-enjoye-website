begin;

alter table public.special_activity_current_top_up_releases
 add column sale_revision uuid not null default gen_random_uuid(),
 add column sale_changed_at timestamptz,
 add column sale_changed_by text;

create function public.special_activity_top_up_in_period(p_design jsonb,p_now timestamptz)
returns boolean language plpgsql stable set search_path='' as $$
declare starts text:=nullif(p_design->>'startsAt',''); ends text:=nullif(p_design->>'endsAt','');
begin
 if (starts is not null and starts !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$')
    or (ends is not null and ends !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$') then return false; end if;
 return (starts is null or p_now>=starts::timestamp at time zone 'Asia/Taipei')
   and (ends is null or p_now<ends::timestamp at time zone 'Asia/Taipei');
exception when invalid_datetime_format or datetime_field_overflow then return false;
end;
$$;

create function public.special_activity_top_up_stock_available(p_activity uuid,p_pool uuid,p_prizes jsonb)
returns boolean language sql stable set search_path='' as $$
 select coalesce((select sum((p->>'stock')::bigint) from jsonb_array_elements(p_prizes) p),0)>
   (select count(*) from public.special_activity_current_top_up_orders o
    where o.activity_id=p_activity and o.tier_pool_id=p_pool and o.state<>'cancelled'
      and (o.bag_receipt is not null or o.unknown_stage='bag'));
$$;

create function public.special_activity_top_up_sale_status(p_org uuid,p_activity uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r public.special_activity_current_top_up_releases%rowtype;
 a public.special_activity_designs%rowtype; config jsonb; latest integer;
 approval public.special_activity_top_up_approvals%rowtype; pools jsonb; blocker text;
begin
 select * into a from public.special_activity_designs where organization_id=p_org and id=p_activity;
 if not found then return null; end if;
 select version,configuration into latest,config from public.special_activity_qualification_versions
   where activity_id=p_activity order by version desc limit 1;
 if not coalesce(config ? 'topUpTiers',false) then return null; end if;
 select * into r from public.special_activity_current_top_up_releases where activity_id=p_activity and organization_id=p_org;
 select * into approval from public.special_activity_top_up_approvals
   where activity_id=p_activity and organization_id=p_org and version=r.version;
 if a.status<>'published' or a.qualification_activated_at is not null
   or a.published_design->>'topUpDisplayVersion' is distinct from latest::text then blocker:='display';
 elsif r.version is distinct from latest or approval.published_snapshot is distinct from a.published_design then blocker:='approval';
 elsif not public.special_activity_top_up_in_period(a.published_design,statement_timestamp()) then blocker:='period';
 elsif config->>'checkoutActive' is distinct from 'false' or config->>'mode' is distinct from 'automatic'
    or config->>'runtimeVersion' is distinct from '2'
    or coalesce(config->>'validDays','') !~ '^[1-9][0-9]{0,3}$'
    or (config->>'validDays')::integer>3650 then blocker:='payment';
 else
   begin
    pools:=public.special_activity_top_up_approval_pools(p_org,p_activity,config->'topUpTiers');
   exception when check_violation then blocker:='payment';
   end;
   if blocker is null then
    if pools is distinct from approval.pool_snapshots then blocker:='approval';
    elsif not exists(select from jsonb_each(pools) p
       where public.special_activity_top_up_stock_available(p_activity,p.key::uuid,p.value)) then blocker:='inventory';
    end if;
   end if;
 end if;
 return jsonb_build_object('version',latest,'enabled',coalesce(r.enabled,false),'revision',r.sale_revision,'blocker',blocker);
end;
$$;

create function public.special_activity_top_up_set_sale(p_org uuid,p_activity uuid,p_revision uuid,p_open boolean,p_actor text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.special_activity_current_top_up_releases%rowtype; state jsonb;
begin
 if p_open is null or not coalesce(public.is_operational_staff_id(p_actor),false) then
   raise exception 'top_up_sale_scope_required' using errcode='42501';
 end if;
 -- Share the same activity lock order as qualification approval and before reserving a sale.
 perform 1 from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 select * into r from public.special_activity_current_top_up_releases
   where activity_id=p_activity and organization_id=p_org for update;
 if not found or r.sale_revision is distinct from p_revision then
   raise exception 'top_up_sale_changed' using errcode='23514';
 end if;
 state:=public.special_activity_top_up_sale_status(p_org,p_activity);
 if p_open and (state is null or state->>'blocker' is not null) then
   raise exception 'top_up_sale_%',coalesce(state->>'blocker','approval') using errcode='23514';
 end if;
 if r.enabled is distinct from p_open then
   update public.special_activity_current_top_up_releases set enabled=p_open,sale_revision=gen_random_uuid(),
     sale_changed_at=clock_timestamp(),sale_changed_by=p_actor where activity_id=p_activity and organization_id=p_org;
 end if;
 return public.special_activity_top_up_sale_status(p_org,p_activity);
end;
$$;

-- Refunds re-use the original retail reversal and require an explicit
-- attestation. Drawn orders or principal payments stay in financial review.
create table public.special_activity_top_up_bag_refunds (
 order_id uuid primary key references public.special_activity_current_top_up_orders(id),
 receipt_id uuid not null unique references public.transactions(id),
 refunded_by text not null,
 reference text not null check (length(btrim(reference)) between 1 and 200),
 reason text not null check (length(btrim(reason)) between 1 and 500),
 recorded_at timestamptz not null default clock_timestamp()
);
alter table public.special_activity_top_up_bag_refunds enable row level security;
revoke all on public.special_activity_top_up_bag_refunds from public,anon,authenticated,service_role;

create function public.special_activity_top_up_fence_void()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (new.status is distinct from old.status or new.voided_at is distinct from old.voided_at)
   and exists(select from public.special_activity_current_top_up_orders o
     where o.organization_id=old.organization_id and (o.principal_receipt=old.id or o.bag_receipt=old.id)
       and not exists(select from public.special_activity_top_up_bag_refunds f where f.order_id=o.id and f.receipt_id=old.id))
 then raise exception 'top_up_refund_requires_review' using errcode='23514'; end if;
 return new;
end;
$$;
create trigger special_activity_top_up_fence_void
 before update of status,voided_at on public.transactions for each row
 execute function public.special_activity_top_up_fence_void();

create function public.special_activity_top_up_refund_bag(
 p_org uuid,p_order uuid,p_actor text,p_amount bigint,p_reference text,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; original public.special_activity_top_up_bag_refunds%rowtype;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false)
   or coalesce(length(btrim(p_reference)),0) not between 1 and 200
   or coalesce(length(btrim(p_reason)),0) not between 1 and 500
 then raise exception 'top_up_refund_scope' using errcode='42501'; end if;
 select * into o from public.special_activity_current_top_up_orders
   where id=p_order and organization_id=p_org for update;
 if not found or o.bag_receipt is null or p_amount is distinct from (o.tier->>'price')::bigint then
   raise exception 'top_up_refund_invalid' using errcode='23514'; end if;
 select * into original from public.special_activity_top_up_bag_refunds where order_id=o.id;
 if found then
   if original.reference is distinct from btrim(p_reference) then raise exception 'top_up_refund_changed' using errcode='23514'; end if;
   return jsonb_build_object('receipt',o.bag_receipt,'state','refunded');
 end if;
 if o.state<>'review' or o.drawn_at is not null or o.principal_receipt is not null or o.unknown_stage is not null then
   raise exception 'top_up_refund_requires_review' using errcode='23514'; end if;
 insert into public.special_activity_top_up_bag_refunds(order_id,receipt_id,refunded_by,reference,reason)
   values(o.id,o.bag_receipt,p_actor,btrim(p_reference),btrim(p_reason));
 perform public.void_standalone_product_checkout(p_org,o.bag_receipt,p_actor,p_reason,p_amount);
 update public.special_activity_current_top_up_orders set state='cancelled' where id=o.id;
 return jsonb_build_object('receipt',o.bag_receipt,'state','refunded');
end;
$$;

revoke all on function public.special_activity_top_up_in_period(jsonb,timestamptz),
 public.special_activity_top_up_stock_available(uuid,uuid,jsonb),public.special_activity_top_up_fence_void(),
 public.special_activity_top_up_sale_status(uuid,uuid),public.special_activity_top_up_set_sale(uuid,uuid,uuid,boolean,text),
 public.special_activity_top_up_refund_bag(uuid,uuid,text,bigint,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_sale_status(uuid,uuid),
 public.special_activity_top_up_set_sale(uuid,uuid,uuid,boolean,text),
 public.special_activity_top_up_refund_bag(uuid,uuid,text,bigint,text,text) to service_role;

create or replace function public.special_activity_top_up_staff_offer(
 p_org uuid,p_member uuid,p_location uuid,p_planned bigint,p_order uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; offers jsonb;
begin
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return null; end if;
 select c.* into o from public.special_activity_current_top_up_orders c
  join public.special_activity_current_top_up_releases r on r.activity_id=c.activity_id and r.organization_id=c.organization_id
  where c.organization_id=p_org and c.customer_id=p_member and c.location_id=p_location
    and (case when p_order is not null then (c.id=p_order or c.bag_receipt=p_order or c.principal_receipt=p_order) else c.state in ('pending_bag','bag_paid','drawn','review') end)
  order by (c.state='review') desc,c.id limit 1;
 if found then return jsonb_build_object('order',public.special_activity_top_up_order_response(o)); end if;
 if p_order is not null then return null; end if;
 if p_planned is null or p_planned not between 1 and 100000000 then return null; end if;
 select jsonb_agg(jsonb_build_object('activityId',r.activity_id,'version',r.version,'title',a.title,'tier',tier->>'name','bagPrice',(tier->>'price')::bigint))
 into offers from public.special_activity_current_top_up_releases r
 join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=r.organization_id
 left join public.special_activity_top_up_approvals approval on approval.activity_id=r.activity_id and approval.version=r.version and approval.organization_id=r.organization_id
 join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
 cross join lateral jsonb_array_elements(case when jsonb_typeof(v.configuration->'topUpTiers')='array'
   then v.configuration->'topUpTiers' else '[]'::jsonb end) tier
 where r.organization_id=p_org and r.enabled and a.status='published'
  and public.special_activity_top_up_in_period(a.published_design,statement_timestamp())
  and (not (tier ? 'poolId') or public.special_activity_top_up_stock_available(r.activity_id,(tier->>'poolId')::uuid,approval.pool_snapshots->(tier->>'poolId')))
  and a.qualification_activated_at is null and v.configuration->>'checkoutActive'='false'
  and v.version=(select max(x.version) from public.special_activity_qualification_versions x where x.activity_id=a.id)
  and public.special_activity_valid_top_up_tiers(p_org,a.id,v.configuration->'topUpTiers')
  and (tier ? 'poolId' or tier->>'price'='500')
  and public.special_activity_top_up_matches(jsonb_build_object('amountMode','range',
    'value',tier->'minimum','maximum',tier->'maximum'),p_planned);
 if jsonb_array_length(offers)=1 then return jsonb_build_object('offer',offers->0); end if;
 return null;
end;
$$;

create or replace function public.special_activity_top_up_staff_action(
 p_org uuid,p_member uuid,p_location uuid,p_actor text,p_action text,p_order uuid,
 p_activity uuid default null,p_version integer default null,p_planned bigint default null,
 p_method text default null,p_amount bigint default null,p_reason text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; offer jsonb;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false)
   or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'top_up_scope_required' using errcode='42501'; end if;
 if p_action='open' then
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
     'current-top-up-member:'||p_org||':'||p_member,0));
 end if;
 select * into o from public.special_activity_current_top_up_orders where id=p_order
   and organization_id=p_org and customer_id=p_member and location_id=p_location;
 if p_action='open' then
   if not found then
     if exists(select 1 from public.special_activity_current_top_up_orders
       where organization_id=p_org and customer_id=p_member
         and state in ('pending_bag','bag_paid','drawn','review'))
     then raise exception 'top_up_existing_order'; end if;
     perform 1 from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
     perform 1 from public.special_activity_current_top_up_releases where activity_id=p_activity
       and organization_id=p_org and version=p_version and enabled for share;
     if not found then raise exception 'top_up_release_closed'; end if;
     offer:=public.special_activity_top_up_staff_offer(p_org,p_member,p_location,p_planned);
     if offer->'offer'->>'activityId' is distinct from p_activity::text
       or offer->'offer'->>'version' is distinct from p_version::text then raise exception 'top_up_release_closed'; end if;
   end if;
   perform public.special_activity_current_top_up_open(p_order,p_org,p_activity,p_version,p_member,p_location,p_actor,p_planned);
 else
   if not found or not exists(select 1 from public.special_activity_current_top_up_releases r
       where r.activity_id=o.activity_id and r.organization_id=p_org)
   then raise exception 'top_up_scope_required' using errcode='42501'; end if;
   case p_action
    when 'bag' then
      if o.bag_receipt is null and o.unknown_stage is distinct from 'bag'
      then raise exception 'top_up_collection_not_reserved'; end if;
      perform public.special_activity_current_top_up_bag_paid(p_order,p_org,p_actor,p_method,p_amount);
    when 'principal' then
      if o.principal_receipt is null and o.unknown_stage is distinct from 'principal'
      then raise exception 'top_up_collection_not_reserved'; end if;
      perform public.special_activity_current_top_up_settle(p_order,p_org,p_actor,p_method,p_amount);
    when 'unknown-bag','unknown-principal' then
      if p_action='unknown-bag' then
        select * into strict o from public.special_activity_current_top_up_orders where id=p_order for update;
        if o.unknown_stage is null then
          perform 1 from public.special_activity_designs a
            join public.special_activity_current_top_up_releases r on r.activity_id=a.id and r.organization_id=a.organization_id
            where a.id=o.activity_id and a.organization_id=p_org and a.status='published'
              and r.enabled and r.version=o.version and public.special_activity_top_up_in_period(a.published_design,statement_timestamp())
            for update of a;
          if not found then raise exception 'top_up_release_closed'; end if;
          -- Recheck after locking the activity, as a supervisor may have paused it.
          if not exists(select from public.special_activity_current_top_up_releases r
            where r.activity_id=o.activity_id and r.organization_id=p_org and r.version=o.version and r.enabled)
          then raise exception 'top_up_release_closed'; end if;
        end if;
      end if;
      if p_action='unknown-bag' and o.unknown_stage is null and (
        o.expires_at<=clock_timestamp() or not exists(
          select 1 from public.products p where p.id::text=o.tier->>'productId'
            and p.organization_id=p_org and p.is_active and not p.tracks_inventory
            and p.currency='TWD' and p.price_minor=(o.tier->>'price')::bigint
        ) or (select count(*) from public.special_activity_current_top_up_orders c
          where c.pool_id=o.pool_id and c.tier_pool_id=o.tier_pool_id and c.customer_id=o.customer_id and c.state<>'cancelled' and c.bag_receipt is not null
        ) >= (o.tier->>'perMember')::bigint
      ) then raise exception 'top_up_collection_unavailable'; end if;
      if not coalesce(public.special_activity_current_top_up_mark_unknown(p_order,p_org,p_actor,
        case when p_action='unknown-bag' then 'bag' else 'principal' end),false)
      then raise exception 'top_up_collection_unavailable'; end if;
    when 'review' then perform public.special_activity_current_top_up_request_cancel(p_order,p_org,p_actor,p_reason);
    else raise exception 'top_up_action_invalid';
   end case;
 end if;
 select * into strict o from public.special_activity_current_top_up_orders where id=p_order;
 return public.special_activity_top_up_order_response(o);
end;
$$;

create or replace function public.special_activity_current_top_up_bag_paid(
  p_id uuid,p_org uuid,p_actor text,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; receipt uuid; pool_stock bigint;
begin
  select * into o from public.special_activity_current_top_up_orders where id=p_id and organization_id=p_org for update;
  if not found or not coalesce(public.is_operational_staff_id(p_actor),false) or p_received is distinct from (o.tier->>'price')::bigint
    or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
  then raise exception 'top_up_bag_payment_invalid'; end if;
  if o.bag_receipt is not null then
    if row(o.bag_method,o.bag_confirmed_by) is distinct from row(p_method,p_actor)
    then raise exception 'top_up_order_changed' using errcode='23505'; end if;
    return o.bag_receipt;
  end if;
  if o.state<>'pending_bag' or o.expires_at<=clock_timestamp()
    or not coalesce(public.customer_line_membership_is_current(p_org,o.customer_id),false)
  then raise exception 'top_up_bag_payment_invalid'; end if;
  perform 1 from public.special_activity_designs where id=o.pool_id and organization_id=p_org and (status='draft' or (o.tier ? 'poolId' and id=o.activity_id)) for update;
  if not found then raise exception 'top_up_pool_invalid'; end if;
  select sum((prize->>'stock')::bigint) into pool_stock from jsonb_array_elements(o.pool) prize;
  if (select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and state<>'cancelled' and id<>p_id
      and (bag_receipt is not null or unknown_stage='bag'))>=pool_stock
     or (select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and customer_id=o.customer_id and state<>'cancelled' and bag_receipt is not null)>=(o.tier->>'perMember')::bigint
  then raise exception 'top_up_pool_sold_out'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_id,0));
  if exists(select 1 from public.product_checkout_requests where organization_id=p_org and request_id=p_id)
  then raise exception 'top_up_order_changed' using errcode='23505'; end if;
  receipt:=public.settle_standalone_product_checkout(p_org,o.location_id,o.customer_id,p_actor,p_id,
    jsonb_build_array(jsonb_build_object('productId',o.tier->>'productId','quantity',1)),p_method,p_received);
  update public.special_activity_current_top_up_orders set state='bag_paid',bag_receipt=receipt,
    bag_method=p_method,bag_confirmed_by=p_actor,unknown_stage=null,unknown_at=null where id=p_id;
  return receipt;
end;
$$;

create or replace function public.special_activity_current_top_up_mark_unknown(p_id uuid,p_org uuid,p_actor text,p_stage text)
returns boolean language plpgsql set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; pool_stock bigint;
begin
  select * into o from public.special_activity_current_top_up_orders
    where id=p_id and organization_id=p_org for update;
  if not found or not coalesce(public.is_operational_staff_id(p_actor),false)
    or p_stage is null or not ((p_stage='bag' and o.state='pending_bag') or (p_stage='principal' and o.state='drawn'))
  then return false; end if;
  if o.unknown_stage=p_stage then return true; end if;
  if p_stage='bag' then
    perform 1 from public.special_activity_designs where id=o.pool_id and organization_id=p_org and (status='draft' or (o.tier ? 'poolId' and id=o.activity_id)) for update;
    if not found then return false; end if;
    select sum((prize->>'stock')::bigint) into pool_stock from jsonb_array_elements(o.pool) prize;
    if (select count(*) from public.special_activity_current_top_up_orders where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id
         and state<>'cancelled' and id<>p_id and (bag_receipt is not null or unknown_stage='bag'))>=pool_stock
    then return false; end if;
  end if;
  update public.special_activity_current_top_up_orders set unknown_stage=p_stage,unknown_at=clock_timestamp()
    where id=p_id;
  return true;
end;
$$;

create or replace function public.special_activity_top_up_order_response(o public.special_activity_current_top_up_orders)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',o.id,'activityId',o.activity_id,'version',o.version,'tier',o.tier->>'name',
   'state',o.state,'planned',o.planned,'bagPrice',(o.tier->>'price')::bigint,'tierId',o.tier_pool_id,'rate',o.percent_paid,'principal',o.principal_due,
   'bagReceipt',o.bag_receipt,'principalReceipt',o.principal_receipt,
   'expiresAt',o.expires_at,'unknown',o.unknown_stage,'unknownSince',o.unknown_at,
   'prize',o.pool->(o.prize_slot-1)->>'name')
$$;

create table public.special_activity_top_up_unpaid_reviews (
 order_id uuid not null references public.special_activity_current_top_up_orders(id),
 held_at timestamptz not null,
 stage text not null check(stage in ('bag','principal')),
 actor text not null,
 reference text not null check(length(btrim(reference)) between 1 and 200),
 reason text not null check(length(btrim(reason)) between 1 and 500),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(order_id,held_at)
);
alter table public.special_activity_top_up_unpaid_reviews enable row level security;
revoke all on public.special_activity_top_up_unpaid_reviews from public,anon,authenticated,service_role;

create function public.special_activity_top_up_confirm_unpaid(p_org uuid,p_order uuid,p_held_at timestamptz,
 p_actor text,p_reference text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype;
begin
 if p_held_at is null or not coalesce(public.is_operational_staff_id(p_actor),false)
   or coalesce(length(btrim(p_reference)),0) not between 1 and 200
   or coalesce(length(btrim(p_reason)),0) not between 1 and 500
 then raise exception 'top_up_unpaid_review_invalid' using errcode='42501'; end if;
 select * into o from public.special_activity_current_top_up_orders
   where id=p_order and organization_id=p_org for update;
 if not found then raise exception 'top_up_unpaid_review_invalid' using errcode='42501'; end if;
 if exists(select from public.special_activity_top_up_unpaid_reviews where order_id=o.id and held_at=p_held_at and reference=btrim(p_reference)) then
   return public.special_activity_top_up_order_response(o);
 end if;
 if o.unknown_at is distinct from p_held_at or o.unknown_stage is null or o.principal_receipt is not null
   or (o.unknown_stage='bag' and (o.bag_receipt is not null or o.state not in ('pending_bag','review')))
   or (o.unknown_stage='principal' and (o.drawn_at is null or o.state not in ('drawn','review')))
 then raise exception 'top_up_unpaid_review_changed' using errcode='23514'; end if;
 insert into public.special_activity_top_up_unpaid_reviews(order_id,held_at,stage,actor,reference,reason)
   values(o.id,p_held_at,o.unknown_stage,p_actor,btrim(p_reference),btrim(p_reason));
 update public.special_activity_current_top_up_orders
   set state=case when o.unknown_stage='bag' then 'cancelled' else 'drawn' end,unknown_stage=null,unknown_at=null
   where id=o.id returning * into o;
 return public.special_activity_top_up_order_response(o);
end;
$$;
revoke all on function public.special_activity_top_up_confirm_unpaid(uuid,uuid,timestamptz,text,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_confirm_unpaid(uuid,uuid,timestamptz,text,text,text) to service_role;

create function public.special_activity_top_up_retail_receipts(p_org uuid,p_receipts uuid[])
returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(o.bag_receipt),array[]::uuid[])
 from public.special_activity_current_top_up_orders o
 where o.organization_id=p_org and o.bag_receipt=any(p_receipts) and cardinality(p_receipts)<=25;
$$;
revoke all on function public.special_activity_top_up_retail_receipts(uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_retail_receipts(uuid,uuid[]) to service_role;

-- Bring the existing form in line with its already-approved display.
update public.special_activity_designs a
 set draft=jsonb_set(a.draft,'{subtitle}',a.published_design->'subtitle'),updated_at=clock_timestamp()
 where a.id='d2d3351d-116b-4e9c-983e-6d6a9b1684be' and a.status='published'
   and a.draft->>'subtitle'='袋袋有獎・單堂最低 $1,140'
   and a.published_design->>'subtitle'='依儲值級距抽出本次儲值折數'
   and a.published_design->>'topUpDisplayVersion'='4'
   and exists(select from public.special_activity_top_up_approvals p where p.activity_id=a.id
      and p.organization_id=a.organization_id and p.version=4 and p.published_snapshot=a.published_design);

commit;
