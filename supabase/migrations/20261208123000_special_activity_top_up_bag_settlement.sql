begin;

-- Staged transaction only: keep these functions private to the DB owner until
-- there is an approved release and a verified draw/redemption integration.
create table public.special_activity_top_up_bag_orders (
  organization_id uuid not null references public.organizations(id),
  request_id uuid not null,
  activity_id uuid not null,
  version integer not null,
  pool_activity_id uuid not null references public.special_activity_designs(id),
  customer_id uuid not null references public.customers(id),
  top_up_entry_id uuid not null unique references public.stored_value_ledger_entries(id),
  receipt_id uuid not null unique references public.transactions(id),
  principal bigint not null check(principal > 0),
  bag_unit_price bigint not null check(bag_unit_price > 0),
  quantity integer not null check(quantity between 1 and 999),
  tier_snapshot jsonb not null,
  pool_snapshot jsonb not null,
  payload jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(organization_id,request_id),
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version)
);

create table public.special_activity_top_up_bag_units (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  request_id uuid not null,
  ordinal integer not null check(ordinal between 1 and 999),
  expires_at timestamptz not null,
  state text not null default 'paid' check(state in ('paid','revoked')),
  revoked_at timestamptz,
  unique(organization_id,request_id,ordinal),
  foreign key(organization_id,request_id) references public.special_activity_top_up_bag_orders(organization_id,request_id),
  check((state='revoked')=(revoked_at is not null))
);

alter table public.special_activity_top_up_bag_orders enable row level security;
alter table public.special_activity_top_up_bag_units enable row level security;
revoke all on public.special_activity_top_up_bag_orders,public.special_activity_top_up_bag_units
  from public,anon,authenticated,service_role;
create index special_activity_top_up_bag_order_pool on public.special_activity_top_up_bag_orders(pool_activity_id,customer_id);

create function public.special_activity_stage_top_up_bag_payment(
  p_org uuid, p_activity uuid, p_version integer, p_location uuid, p_customer uuid, p_actor text,
  p_request uuid, p_principal bigint, p_quantity integer, p_received bigint, p_method text
) returns uuid
language plpgsql set search_path='' as $$
declare
  saved public.special_activity_top_up_bag_orders%rowtype;
  rules jsonb; selected_tier jsonb; matching integer; product_id uuid; pool_id uuid;
  retail_method text; bag_price bigint; bag_total bigint;
  pool jsonb; capacity bigint; allocated bigint; member_allocation bigint; valid_days integer;
  top_up record; receipt_id uuid; payload jsonb;
begin
  if p_org is null or p_activity is null or p_version is null or p_location is null or p_customer is null
    or p_request is null or p_principal is null or p_principal not between 1 and 100000000
    or p_quantity is null or p_quantity not between 1 and 999 or p_received is null or p_received<=0
    or p_method is null or p_method not in ('CASH','CREDIT_CARD','BANK_TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false)
  then raise exception 'invalid_top_up_bag_payment' using errcode='22023'; end if;
  if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then
    raise exception 'protected_course_bag' using errcode='23514';
  end if;

  payload:=jsonb_build_array(p_activity,p_version,p_location,p_customer,p_actor,p_principal,p_quantity,p_received,p_method);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('top-up-bag-order:'||p_org||':'||p_request,0));
  select * into saved from public.special_activity_top_up_bag_orders o
    where o.organization_id=p_org and o.request_id=p_request;
  if found then
    if saved.payload is distinct from payload then raise exception 'top_up_bag_request_changed' using errcode='23505'; end if;
    return saved.receipt_id;
  end if;

  -- This version may be used only by the isolated staging path, never by a
  -- currently activated activity or the existing course free bag release.
  perform 1 from public.special_activity_designs
    where id=p_activity and organization_id=p_org and status in ('draft','published')
      and qualification_activated_at is null for update;
  if not found then raise exception 'top_up_bag_draft_unavailable' using errcode='23514'; end if;
  select configuration into rules from public.special_activity_qualification_versions
    where activity_id=p_activity and version=p_version and version=(
      select max(v.version) from public.special_activity_qualification_versions v where v.activity_id=p_activity
    );
  if not found or rules->>'checkoutActive' is distinct from 'false'
    or not public.special_activity_valid_top_up_tiers(p_org,p_activity,rules->'topUpTiers')
  then raise exception 'top_up_bag_draft_unavailable' using errcode='23514'; end if;

  select count(*) into matching from jsonb_array_elements(rules->'topUpTiers') tier
    where public.special_activity_top_up_matches(jsonb_build_object('amountMode','range',
      'value',tier->'minimum','maximum',tier->'maximum'),p_principal);
  if matching<>1 then raise exception 'top_up_bag_tier_mismatch' using errcode='23514'; end if;
  select tier into selected_tier from jsonb_array_elements(rules->'topUpTiers') tier
    where public.special_activity_top_up_matches(jsonb_build_object('amountMode','range',
      'value',tier->'minimum','maximum',tier->'maximum'),p_principal);

  product_id:=(selected_tier->>'productId')::uuid;
  pool_id:=(selected_tier->>'poolActivityId')::uuid;
  bag_price:=(selected_tier->>'price')::bigint;
  valid_days:=(rules->>'validDays')::integer;
  bag_total:=bag_price*p_quantity;
  if product_id='5f915847-d724-44b9-b07e-06f94b1ef813' or pool_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    or valid_days is null or valid_days not between 1 and 3650 or p_received<>p_principal+bag_total
    or (selected_tier->>'perTransaction')::integer<p_quantity
  then raise exception 'top_up_bag_invalid_total_or_quantity' using errcode='23514'; end if;

  -- Lock the pool before counting units so that competing transactions cannot
  -- allocate its final slot twice. An updated draft cannot replenish an
  -- already allocated pool or change the snapshot for existing orders.
  select a.draft->'prizePool' into pool from public.special_activity_designs a
    where a.id=pool_id and a.organization_id=p_org and a.status='draft'
      and a.qualification_activated_at is null for update;
  if not found or jsonb_typeof(pool) is distinct from 'array' or jsonb_array_length(pool)=0
    or exists (select 1 from jsonb_array_elements(pool) x
      where coalesce(x->>'stock','') !~ '^[1-9][0-9]{0,5}$' or coalesce(x->>'weight','') !~ '^[1-9][0-9]{0,5}$')
    or exists (select 1 from public.special_activity_top_up_bag_orders o
      where o.pool_activity_id=pool_id and (o.pool_snapshot is distinct from pool or o.activity_id<>p_activity))
  then raise exception 'top_up_bag_pool_unavailable' using errcode='23514'; end if;
  select sum((x->>'stock')::bigint) into capacity from jsonb_array_elements(pool) x;
  select count(*) filter(where u.state='paid'),count(*) filter(where o.customer_id=p_customer)
    into allocated,member_allocation from public.special_activity_top_up_bag_orders o
    join public.special_activity_top_up_bag_units u using(organization_id,request_id)
    where o.pool_activity_id=pool_id;
  if allocated+p_quantity>capacity or member_allocation+p_quantity>(selected_tier->>'perMember')::bigint
  then raise exception 'top_up_bag_allocation_limit' using errcode='23514'; end if;

  -- Keep the ordinary retail lock order. Do not attach a standalone receipt
  -- retroactively or count an unrelated wallet credit as this order's payment.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_request,0));
  if exists(select 1 from public.product_checkout_requests where organization_id=p_org and request_id=p_request)
  then raise exception 'top_up_bag_request_changed' using errcode='23505'; end if;
  perform 1 from public.products p where p.id=product_id and p.organization_id=p_org for update;
  retail_method:=case p_method when 'CREDIT_CARD' then 'CARD' when 'BANK_TRANSFER' then 'TRANSFER' else p_method end;

  -- Both writes run inside the same Finance transaction. A failure in either
  -- settlement rolls back the other write and creates no paid units.
  select * into strict top_up from public.post_stored_value_top_up_v1(
    p_org,p_customer,p_location,p_actor,p_principal,'stage-top-up-bags:'||p_request,p_method
  );
  if top_up.was_duplicate then raise exception 'top_up_bag_request_changed' using errcode='23505'; end if;
  receipt_id:=public.settle_standalone_product_checkout(p_org,p_location,p_customer,p_actor,p_request,
    jsonb_build_array(jsonb_build_object('productId',product_id,'quantity',p_quantity)),retail_method,bag_total);
  if not exists (select 1 from public.transactions t where t.id=receipt_id and t.organization_id=p_org
       and t.customer_id=p_customer and t.status='COMPLETED' and t.voided_at is null and t.total_minor=bag_total)
    or (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
        where p.organization_id=p_org and p.transaction_id=receipt_id)<>bag_total
  then raise exception 'top_up_bag_receipt_unconfirmed' using errcode='23514'; end if;

  insert into public.special_activity_top_up_bag_orders(organization_id,request_id,activity_id,version,
    pool_activity_id,customer_id,top_up_entry_id,receipt_id,principal,bag_unit_price,quantity,tier_snapshot,pool_snapshot,payload)
  values(p_org,p_request,p_activity,p_version,pool_id,p_customer,top_up.entry_id,receipt_id,
    p_principal,bag_price,p_quantity,selected_tier,pool,payload);
  insert into public.special_activity_top_up_bag_units(organization_id,request_id,ordinal,expires_at)
  select p_org,p_request,i,clock_timestamp()+make_interval(days=>valid_days) from generate_series(1,p_quantity) i;
  return receipt_id;
end;
$$;

create function public.special_activity_stage_reconcile_top_up_bag(p_org uuid,p_request uuid)
returns integer language plpgsql set search_path='' as $$
declare order_row public.special_activity_top_up_bag_orders%rowtype; count_revoked integer;
begin
  select * into order_row from public.special_activity_top_up_bag_orders
    where organization_id=p_org and request_id=p_request;
  if not found then return 0; end if;
  perform 1 from public.special_activity_designs where id=order_row.pool_activity_id for update;
  if exists (select 1 from public.special_activity_qualification_receipts r
       where r.id=order_row.top_up_entry_id and r.organization_id=p_org and r.is_top_up
         and r.status='COMPLETED' and r.voided_at is null)
    and exists (select 1 from public.transactions t where t.id=order_row.receipt_id and t.organization_id=p_org
       and t.status='COMPLETED' and t.voided_at is null)
  then return 0; end if;
  update public.special_activity_top_up_bag_units
    set state='revoked',revoked_at=clock_timestamp()
    where organization_id=p_org and request_id=p_request and state='paid';
  get diagnostics count_revoked = row_count;
  return count_revoked;
end;
$$;

revoke all on function public.special_activity_stage_top_up_bag_payment(uuid,uuid,integer,uuid,uuid,text,uuid,bigint,integer,bigint,text)
  from public,anon,authenticated,service_role;
revoke all on function public.special_activity_stage_reconcile_top_up_bag(uuid,uuid)
  from public,anon,authenticated,service_role;

commit;
