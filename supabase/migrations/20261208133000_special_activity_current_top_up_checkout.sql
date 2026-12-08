begin;

-- This version is staged. All entry points and its ledger are private until
-- an approved release can associate the authenticated staff/member UI with it.
create table public.special_activity_current_top_up_orders (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  activity_id uuid not null,
  version integer not null,
  pool_id uuid not null references public.special_activity_designs(id),
  customer_id uuid not null references public.customers(id),
  location_id uuid not null references public.locations(id),
  opened_by text not null,
  planned bigint not null check(planned between 1 and 100000000),
  tier jsonb not null,
  pool jsonb not null,
  expires_at timestamptz not null,
  state text not null default 'pending_bag'
    check(state in ('pending_bag','bag_paid','drawn','settled','cancelled','review')),
  bag_receipt uuid unique references public.transactions(id),
  bag_method text,
  bag_confirmed_by text,
  prize_slot integer,
  percent_paid integer check(percent_paid between 1 and 99),
  principal_due bigint,
  drawn_at timestamptz,
  principal_receipt uuid unique references public.transactions(id),
  principal_method text,
  principal_confirmed_by text,
  settled_at timestamptz,
  unknown_stage text check(unknown_stage in ('bag','principal')),
  unknown_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by text,
  review_reason text,
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version),
  check((prize_slot is null and percent_paid is null and drawn_at is null and principal_due is null)
    or (prize_slot>=1 and percent_paid is not null and drawn_at is not null and principal_due between 1 and planned)),
  check((principal_receipt is null)=(settled_at is null)),
  check((unknown_stage is null)=(unknown_at is null))
);
create unique index special_activity_current_top_up_member_pending
  on public.special_activity_current_top_up_orders(activity_id,customer_id)
  where state in ('pending_bag','bag_paid','drawn');
create index special_activity_current_top_up_pool on public.special_activity_current_top_up_orders(pool_id);
alter table public.special_activity_current_top_up_orders enable row level security;
revoke all on public.special_activity_current_top_up_orders from public,anon,authenticated,service_role;

create function public.special_activity_current_top_up_open(
  p_id uuid,p_org uuid,p_activity uuid,p_version integer,p_customer uuid,p_location uuid,p_actor text,p_planned bigint
) returns uuid language plpgsql set search_path='' as $$
declare
  prior public.special_activity_current_top_up_orders%rowtype;
  config jsonb; tier_value jsonb; choices jsonb; pool_ref uuid; n integer; valid_days integer;
begin
  if p_id is null or p_planned is null or p_planned not between 1 and 100000000
    or not coalesce(public.is_operational_staff_id(p_actor),false)
    or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    or not coalesce(public.customer_line_membership_is_current(p_org,p_customer),false)
    or not exists(select 1 from public.locations where id=p_location and organization_id=p_org and is_active)
  then raise exception 'top_up_order_invalid' using errcode='23514'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('current-top-up-order:'||p_id,0));
  select * into prior from public.special_activity_current_top_up_orders where id=p_id;
  if found then
    if row(prior.organization_id,prior.activity_id,prior.version,prior.customer_id,prior.location_id,prior.opened_by,prior.planned)
       is distinct from row(p_org,p_activity,p_version,p_customer,p_location,p_actor,p_planned)
    then raise exception 'top_up_order_changed' using errcode='23505'; end if;
    return p_id;
  end if;

  perform 1 from public.special_activity_designs where id=p_activity and organization_id=p_org
   and status in ('draft','published') and qualification_activated_at is null for update;
  if not found then raise exception 'top_up_draft_unavailable'; end if;
  if exists(select 1 from public.special_activity_current_top_up_orders
    where activity_id=p_activity and customer_id=p_customer and state='review')
  then raise exception 'top_up_review_required'; end if;
  select configuration into config from public.special_activity_qualification_versions
    where activity_id=p_activity order by version desc limit 1;
  if not found or p_version is distinct from (
      select max(version) from public.special_activity_qualification_versions where activity_id=p_activity)
    or config->>'checkoutActive' is distinct from 'false'
    or not public.special_activity_valid_top_up_tiers(p_org,p_activity,config->'topUpTiers')
  then raise exception 'top_up_draft_unavailable'; end if;
  valid_days:=(config->>'validDays')::integer;
  if valid_days is null or valid_days not between 1 and 3650 then raise exception 'top_up_draft_unavailable'; end if;
  select count(*),jsonb_agg(tier)->0 into n,tier_value from jsonb_array_elements(config->'topUpTiers') tier
    where public.special_activity_top_up_matches(jsonb_build_object('amountMode','range',
      'value',tier->'minimum','maximum',tier->'maximum'),p_planned);
  if n<>1 or tier_value->>'price' is distinct from '500'
    or tier_value->>'productId'='5f915847-d724-44b9-b07e-06f94b1ef813'
  then raise exception 'top_up_tier_unavailable'; end if;
  pool_ref:=(tier_value->>'poolActivityId')::uuid;
  if pool_ref='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'protected_course_bag'; end if;
  select a.draft->'prizePool' into choices from public.special_activity_designs a
    where a.id=pool_ref and a.organization_id=p_org and a.status='draft' and a.qualification_activated_at is null for update;
  if not found or jsonb_typeof(choices) is distinct from 'array' then raise exception 'top_up_pool_invalid'; end if;
  -- Percent-coupon amounts in the existing prize editor are the percent
  -- deducted. A 20% discount therefore freezes the 80% payment rate.
  if jsonb_array_length(choices) not between 1 and 50 or exists(
    select 1 from jsonb_array_elements(choices) prize
    where coalesce(prize->'policy'->>'type','')<>'percent_coupon'
       or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]?$'
       or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
       or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
       or coalesce(length(btrim(prize->>'name')),0)=0
  ) then raise exception 'top_up_pool_invalid'; end if;
  if exists(select 1 from public.special_activity_current_top_up_orders where pool_id=pool_ref
     and state<>'cancelled' and (pool is distinct from choices or activity_id<>p_activity))
  then raise exception 'top_up_pool_changed'; end if;
  insert into public.special_activity_current_top_up_orders(id,organization_id,activity_id,version,pool_id,
    customer_id,location_id,opened_by,planned,tier,pool,expires_at)
  values(p_id,p_org,p_activity,p_version,pool_ref,p_customer,p_location,p_actor,p_planned,tier_value,choices,clock_timestamp()+make_interval(days=>valid_days));
  return p_id;
end;
$$;

create function public.special_activity_current_top_up_bag_paid(
  p_id uuid,p_org uuid,p_actor text,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; receipt uuid; pool_stock bigint;
begin
  select * into o from public.special_activity_current_top_up_orders where id=p_id and organization_id=p_org for update;
  if not found or not coalesce(public.is_operational_staff_id(p_actor),false) or p_received is distinct from 500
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
  perform 1 from public.special_activity_designs where id=o.pool_id and status='draft' for update;
  if not found then raise exception 'top_up_pool_invalid'; end if;
  select sum((prize->>'stock')::bigint) into pool_stock from jsonb_array_elements(o.pool) prize;
  if (select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and id<>p_id
      and (bag_receipt is not null or unknown_stage='bag'))>=pool_stock
     or (select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and customer_id=o.customer_id and bag_receipt is not null)>=(o.tier->>'perMember')::bigint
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

create function public.special_activity_current_top_up_draw(p_id uuid,p_org uuid,p_member uuid)
returns integer language plpgsql set search_path='' as $$
declare
  o public.special_activity_current_top_up_orders%rowtype;
  selected record; total bigint; ticket bigint; sample bigint; bytes bytea; rate integer;
begin
  select * into o from public.special_activity_current_top_up_orders
    where id=p_id and organization_id=p_org and customer_id=p_member for update;
  if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
  then raise exception 'top_up_draw_unavailable'; end if;
  if o.percent_paid is not null then return o.percent_paid; end if;
  if o.state<>'bag_paid' or o.expires_at<=clock_timestamp() then raise exception 'top_up_draw_unavailable'; end if;
  perform 1 from public.special_activity_designs where id=o.pool_id and status='draft' for update;
  if not found then raise exception 'top_up_draw_unavailable'; end if;
  perform 1 from public.transactions where id=o.bag_receipt and organization_id=p_org
    and customer_id=p_member and status='COMPLETED' and voided_at is null and total_minor=500 for share;
  if not found then raise exception 'top_up_draw_unavailable'; end if;

  select sum((p.prize->>'weight')::bigint) into total from jsonb_array_elements(o.pool) with ordinality p(prize,slot)
    where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and prize_slot=p.slot);
  if coalesce(total,0)<=0 then raise exception 'top_up_pool_sold_out'; end if;
  -- Uniform rejection sampling, identical to existing special-activity draws.
  loop
    bytes:=extensions.gen_random_bytes(4);
    sample:=get_byte(bytes,0)::bigint*16777216+get_byte(bytes,1)::bigint*65536+get_byte(bytes,2)::bigint*256+get_byte(bytes,3);
    exit when sample<4294967296::bigint-(4294967296::bigint%total);
  end loop;
  ticket:=sample%total;
  for selected in select p.prize,p.slot from jsonb_array_elements(o.pool) with ordinality p(prize,slot)
     where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_current_top_up_orders
       where pool_id=o.pool_id and prize_slot=p.slot) order by p.slot
  loop
    if ticket<(selected.prize->>'weight')::bigint then
      rate:=100-(selected.prize->'policy'->>'amount')::integer;
      -- Round to the nearest whole TWD, ties upward. Never issue a zero-price top-up.
      update public.special_activity_current_top_up_orders
        set state='drawn',prize_slot=selected.slot,percent_paid=rate,
            principal_due=greatest(1,(o.planned*rate+50)/100),drawn_at=clock_timestamp()
        where id=p_id;
      return rate;
    end if;
    ticket:=ticket-(selected.prize->>'weight')::bigint;
  end loop;
  raise exception 'top_up_draw_unavailable';
end;
$$;

create function public.special_activity_current_top_up_settle(
  p_id uuid,p_org uuid,p_actor text,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare
  o public.special_activity_current_top_up_orders%rowtype; account uuid; receipt uuid;
  saving bigint; received_at timestamptz:=clock_timestamp();
begin
  select * into o from public.special_activity_current_top_up_orders where id=p_id and organization_id=p_org for update;
  if not found or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false) or p_received is distinct from o.principal_due
  then raise exception 'top_up_principal_payment_invalid'; end if;
  if o.principal_receipt is not null then
    if row(o.principal_method,o.principal_confirmed_by) is distinct from row(p_method,p_actor)
    then raise exception 'top_up_order_changed' using errcode='23505'; end if;
    return o.principal_receipt;
  end if;
  if o.state<>'drawn'
    or not coalesce(public.customer_line_membership_is_current(p_org,o.customer_id),false)
  then raise exception 'top_up_principal_payment_invalid'; end if;
  perform 1 from public.transactions where id=o.bag_receipt and organization_id=p_org
    and customer_id=o.customer_id and status='COMPLETED' and voided_at is null and total_minor=500 for share;
  if not found then raise exception 'top_up_principal_payment_invalid'; end if;

  -- Same wallet lock order as the existing manual top-up.
  perform 1 from public.customers where id=o.customer_id and organization_id=p_org and status='ACTIVE' for update;
  if not found then raise exception 'top_up_wallet_unavailable'; end if;
  if exists(select 1 from public.stored_value_accounts where organization_id=p_org and customer_id=o.customer_id
    and (status<>'ACTIVE' or currency<>'TWD')) then raise exception 'top_up_wallet_unavailable'; end if;
  select id into account from public.stored_value_accounts where organization_id=p_org
    and customer_id=o.customer_id and status='ACTIVE' and currency='TWD' for update;
  if account is null then
    insert into public.stored_value_accounts(organization_id,customer_id,currency,status)
      values(p_org,o.customer_id,'TWD','ACTIVE') returning id into account;
  end if;

  saving:=o.planned-p_received;
  insert into public.transactions(organization_id,location_id,customer_id,app_id,transaction_number,
    status,subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at)
  values(p_org,o.location_id,o.customer_id,'current-top-up:'||p_id,public.next_transaction_number(p_org,received_at),
    'COMPLETED',o.planned,saving,p_received,'TWD',p_actor,received_at) returning id into receipt;
  insert into public.transaction_items(organization_id,transaction_id,type,reference_id,name_snapshot,
    unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor)
  values(p_org,receipt,'STORED_VALUE_TOP_UP',p_id::text,'儲值自由福袋｜本次儲值',o.planned,1,o.planned,saving,p_received);
  insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
  values(p_org,receipt,p_method::public.payment_method,p_received,received_at);
  if saving>0 then
    insert into public.transaction_discounts(organization_id,transaction_id,type,value,label,reason,amount_applied_minor)
    values(p_org,receipt,'ORDER_FIXED',saving,'儲值自由福袋優惠',p_id::text,saving);
  end if;
  insert into public.stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,
    transaction_id,location_id,reason,effect_key,created_by_staff_id)
  values(p_org,account,o.customer_id,'TOP_UP',p_received,receipt,o.location_id,
    'CURRENT_TOP_UP_BAG_PRINCIPAL','current-top-up-principal:'||p_id,p_actor);
  if saving>0 then
    insert into public.stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,
      transaction_id,location_id,reason,effect_key,created_by_staff_id)
    values(p_org,account,o.customer_id,'ADJUSTMENT',saving,receipt,o.location_id,
      'CURRENT_TOP_UP_BAG_PROMOTION','current-top-up-promotion:'||p_id,p_actor);
  end if;

  update public.special_activity_current_top_up_orders set state='settled',principal_receipt=receipt,
    principal_method=p_method,principal_confirmed_by=p_actor,settled_at=received_at,
    unknown_stage=null,unknown_at=null where id=p_id;
  return receipt;
end;
$$;

create function public.special_activity_current_top_up_mark_unknown(p_id uuid,p_org uuid,p_actor text,p_stage text)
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
    perform 1 from public.special_activity_designs where id=o.pool_id and status='draft' for update;
    if not found then return false; end if;
    select sum((prize->>'stock')::bigint) into pool_stock from jsonb_array_elements(o.pool) prize;
    if (select count(*) from public.special_activity_current_top_up_orders where pool_id=o.pool_id
         and id<>p_id and (bag_receipt is not null or unknown_stage='bag'))>=pool_stock
    then return false; end if;
  end if;
  update public.special_activity_current_top_up_orders set unknown_stage=p_stage,unknown_at=clock_timestamp()
    where id=p_id;
  return true;
end;
$$;

create function public.special_activity_current_top_up_request_cancel(p_id uuid,p_org uuid,p_actor text,p_reason text)
returns text language plpgsql set search_path='' as $$
declare resulting_state text; activity uuid;
begin
  if not coalesce(public.is_operational_staff_id(p_actor),false)
    or coalesce(length(btrim(p_reason)),0) not between 1 and 500
  then raise exception 'top_up_cancel_invalid'; end if;
  select activity_id into activity from public.special_activity_current_top_up_orders
    where id=p_id and organization_id=p_org;
  if not found then return null; end if;
  perform 1 from public.special_activity_designs where id=activity and organization_id=p_org for update;
  update public.special_activity_current_top_up_orders
    set state=case when state='pending_bag' and unknown_stage is null then 'cancelled' else 'review' end,
      reviewed_at=clock_timestamp(),reviewed_by=p_actor,review_reason=btrim(p_reason)
    where id=p_id and organization_id=p_org and state not in ('review','cancelled')
    returning state into resulting_state;
  if found then return resulting_state; end if;
  return (select state from public.special_activity_current_top_up_orders where id=p_id and organization_id=p_org);
end;
$$;

revoke all on function
  public.special_activity_current_top_up_open(uuid,uuid,uuid,integer,uuid,uuid,text,bigint),
  public.special_activity_current_top_up_bag_paid(uuid,uuid,text,text,bigint),
  public.special_activity_current_top_up_draw(uuid,uuid,uuid),
  public.special_activity_current_top_up_settle(uuid,uuid,text,text,bigint),
  public.special_activity_current_top_up_mark_unknown(uuid,uuid,text,text),
  public.special_activity_current_top_up_request_cancel(uuid,uuid,text,text)
from public,anon,authenticated,service_role;

commit;
