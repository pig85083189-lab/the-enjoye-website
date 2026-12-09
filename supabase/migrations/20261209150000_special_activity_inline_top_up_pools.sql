begin;

-- Keep the existing activity foreign key and add a separate inventory key for
-- inline tiers. Legacy orders retain their original inventory key.
alter table public.special_activity_current_top_up_orders
  add column tier_pool_id uuid generated always as (coalesce((tier->>'poolId')::uuid,pool_id)) stored;
create index special_activity_current_top_up_tier_pool
  on public.special_activity_current_top_up_orders(pool_id,tier_pool_id,prize_slot);

create function public.special_activity_valid_inline_top_up_pool(p_pool jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
begin
  if jsonb_typeof(p_pool) is distinct from 'array' then return false; end if;
  return jsonb_array_length(p_pool) between 1 and 50 and not exists(
    select from jsonb_array_elements(p_pool) prize
    where coalesce(length(btrim(prize->>'name')),0) not between 1 and 100
       or prize->'policy'->>'topUpOnly' is distinct from 'true'
       or prize->'policy'->>'type' is distinct from 'percent_coupon'
       or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]?$'
       or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
       or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
  );
end;
$$;
revoke all on function public.special_activity_valid_inline_top_up_pool(jsonb) from public,anon,authenticated,service_role;
create or replace function public.special_activity_valid_top_up_tiers(p_org uuid,p_activity uuid,p_tiers jsonb)
returns boolean language plpgsql stable set search_path='' as $$
declare item jsonb; seen int8range[]:=array[]::int8range[]; bounds int8range; prior int8range;
  pool_ids uuid[]:=array[]::uuid[]; pool_id uuid; product_id uuid; low bigint; high bigint;
begin
 if jsonb_typeof(p_tiers) is distinct from 'array' then return false; end if;
 if jsonb_array_length(p_tiers) not between 1 and 20 then return false; end if;
 for item in select * from jsonb_array_elements(p_tiers) loop
   if jsonb_typeof(item) is distinct from 'object'
      or jsonb_typeof(item->'name') is distinct from 'string'
      or coalesce(length(btrim(item->>'name')),0) not between 1 and 60
      or jsonb_typeof(item->'minimum') is distinct from 'string' or item->>'minimum' !~ '^[1-9][0-9]{0,7}$'
      or not (item ? 'maximum' and item ? 'price' and item ? 'perTransaction' and item ? 'perMember')
      or jsonb_typeof(item->'price') is distinct from 'number' or item->>'price' !~ '^[1-9][0-9]{0,8}$'
      or coalesce(item->>'perTransaction','1') !~ '^([1-9][0-9]?|100)$'
      or coalesce(item->>'perMember','1') !~ '^([1-9][0-9]?|100)$'
      or (jsonb_typeof(item->'perTransaction') not in ('number','null'))
      or (jsonb_typeof(item->'perMember') not in ('number','null'))
      or (item->'maximum'<>'null'::jsonb and (jsonb_typeof(item->'maximum')<>'string' or item->>'maximum' !~ '^[1-9][0-9]{0,7}$'))
      then return false; end if;
   low := (item->>'minimum')::bigint;
   high := (item->>'maximum')::bigint;
   if high < low then return false; end if;
   bounds := int8range(low,high,'[]');
   foreach prior in array seen loop
     if bounds && prior then return false; end if;
   end loop;
   seen := array_append(seen,bounds);
   product_id := (item->>'productId')::uuid;
   if item ? 'poolId' then
     pool_id := (item->>'poolId')::uuid;
     if pool_id is null or item ? 'poolActivityId' or not public.special_activity_valid_inline_top_up_pool(item->'prizes')
       or exists(select from public.special_activity_designs where id=pool_id)
     then return false; end if;
   else
     pool_id := (item->>'poolActivityId')::uuid;
     if not exists(select from public.special_activity_designs
       where id=pool_id and organization_id=p_org and status='draft'
         and case when jsonb_typeof(draft->'prizePool')='array' then jsonb_array_length(draft->'prizePool')>0 else false end)
     then return false; end if;
   end if;
   if pool_id = p_activity or pool_id = any(pool_ids) or not exists (
     select 1 from public.products p where p.id=product_id and p.organization_id=p_org and p.is_active
       and p.currency='TWD' and p.price_minor=(item->>'price')::bigint
   ) then return false; end if;
   pool_ids := array_append(pool_ids,pool_id);
 end loop;
 return true;
exception when invalid_text_representation or numeric_value_out_of_range then return false;
end;
$$;

create or replace function public.special_activity_top_up_approval_pools(p_org uuid,p_activity uuid,p_tiers jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare item jsonb; approved_pool jsonb; result jsonb:='{}'; source uuid;
begin
  if not coalesce(public.special_activity_valid_top_up_tiers(p_org,p_activity,p_tiers),false) then
    raise exception 'top_up_approval_invalid_tiers' using errcode='23514';
  end if;
  for item in select value from jsonb_array_elements(p_tiers) loop
    if (not (item ? 'poolId') and item->>'price' is distinct from '500') or item->>'perTransaction' is distinct from '1'
      or not exists(select from public.products p where p.id::text=item->>'productId'
        and p.id<>'5f915847-d724-44b9-b07e-06f94b1ef813' and p.organization_id=p_org
        and p.is_active and not p.tracks_inventory and p.currency='TWD' and p.price_minor=(item->>'price')::bigint)
    then raise exception 'top_up_approval_invalid_product' using errcode='23514'; end if;

    source:=coalesce(item->>'poolId',item->>'poolActivityId')::uuid;
    if item ? 'poolId' then
      approved_pool:=item->'prizes';
      if exists(select from public.special_activity_current_top_up_orders o
           where o.activity_id=p_activity and o.tier_pool_id=source
             and o.state<>'cancelled' and o.pool is distinct from approved_pool)
      then raise exception 'top_up_pool_changed' using errcode='23514'; end if;
    else
      select a.draft->'prizePool' into approved_pool from public.special_activity_designs a
        where a.id=source and a.organization_id=p_org and a.status='draft' and a.qualification_activated_at is null;
    end if;
    if jsonb_typeof(approved_pool) is distinct from 'array' or jsonb_array_length(approved_pool) not between 1 and 50
      or exists(select from jsonb_array_elements(approved_pool) prize
        where prize->'policy'->>'topUpOnly' is distinct from 'true'
          or prize->'policy'->>'type' is distinct from 'percent_coupon'
          or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]?$'
          or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
          or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$')
    then raise exception 'top_up_approval_invalid_pool' using errcode='23514'; end if;
    result:=result||jsonb_build_object(source::text,approved_pool);
  end loop;
  return result;
end;
$$;

create or replace function public.special_activity_top_up_review_release(p_org uuid,p_activity uuid,p_version integer,p_updated_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; config jsonb; pools jsonb; tiers jsonb;
begin
  select * into a from public.special_activity_designs
    where id=p_activity and organization_id=p_org and status='published' and qualification_activated_at is null
      and p_activity<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and updated_at=p_updated_at;
  if not found then raise exception 'top_up_approval_version_conflict' using errcode='23514'; end if;
  select configuration into config from public.special_activity_qualification_versions where activity_id=p_activity
    and version=p_version and version=(select max(version) from public.special_activity_qualification_versions where activity_id=p_activity);
  if not found or config->>'checkoutActive' is distinct from 'false' or not (config ? 'topUpTiers') then
    raise exception 'top_up_approval_version_conflict' using errcode='23514';
  end if;
  if coalesce(a.published_design->>'title','')='' or length(btrim(coalesce(a.published_design->>'rules','')))=0 then
    raise exception 'top_up_approval_missing_terms' using errcode='23514';
  end if;
  pools:=public.special_activity_top_up_approval_pools(p_org,p_activity,config->'topUpTiers');
  select jsonb_agg(t.item||jsonb_build_object('productName',p.name,'pool',pools->coalesce(t.item->>'poolId',t.item->>'poolActivityId')) order by t.position)
    into tiers from jsonb_array_elements(config->'topUpTiers') with ordinality t(item,position)
    join public.products p on p.id::text=t.item->>'productId' and p.organization_id=p_org;
  return jsonb_build_object('version',p_version,'updated_at',a.updated_at,'rules',a.published_design->>'rules','tiers',tiers,
    'statistics',(
      select jsonb_object_agg(t->>'poolId',jsonb_build_object(
       'paid',(select count(*) from public.special_activity_current_top_up_orders o
         where o.activity_id=p_activity and o.tier_pool_id::text=t->>'poolId' and o.bag_receipt is not null),
       'drawn',(select count(*) from public.special_activity_current_top_up_orders o
         where o.activity_id=p_activity and o.tier_pool_id::text=t->>'poolId' and o.prize_slot is not null),
       'settled',(select count(*) from public.special_activity_current_top_up_orders o
         where o.activity_id=p_activity and o.tier_pool_id::text=t->>'poolId' and o.state='settled'),
       'prizes',(select jsonb_agg(jsonb_build_object('name',p.prize->>'name','remaining',
           (p.prize->>'stock')::integer-(select count(*) from public.special_activity_current_top_up_orders o
             where o.activity_id=p_activity and o.tier_pool_id::text=t->>'poolId' and o.prize_slot=p.slot)) order by p.slot)
         from jsonb_array_elements(t->'prizes') with ordinality p(prize,slot)
       ))) from jsonb_array_elements(tiers) t where t ? 'poolId'),
    'fingerprint',encode(extensions.digest(jsonb_build_array(a.published_design,config,pools)::text,'sha256'),'hex'));
end;
$$;

create or replace function public.special_activity_current_top_up_open(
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
  if n<>1 or (not (tier_value ? 'poolId') and tier_value->>'price' is distinct from '500')
    or tier_value->>'productId'='5f915847-d724-44b9-b07e-06f94b1ef813'
  then raise exception 'top_up_tier_unavailable'; end if;
  if tier_value ? 'poolId' then
    pool_ref:=p_activity;
    select a.pool_snapshots->(tier_value->>'poolId') into choices
      from public.special_activity_top_up_approvals a
      where a.activity_id=p_activity and a.organization_id=p_org and a.version=p_version;
    if not found or choices is distinct from tier_value->'prizes'
    then raise exception 'top_up_release_closed'; end if;
  else
    pool_ref:=(tier_value->>'poolActivityId')::uuid;
  if pool_ref='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'protected_course_bag'; end if;
  select a.draft->'prizePool' into choices from public.special_activity_designs a
    where a.id=pool_ref and a.organization_id=p_org and a.status='draft' and a.qualification_activated_at is null for update;
  if not found or jsonb_typeof(choices) is distinct from 'array' then raise exception 'top_up_pool_invalid'; end if;
  end if;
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
     and tier_pool_id=coalesce((tier_value->>'poolId')::uuid,pool_ref)
     and state<>'cancelled' and (pool is distinct from choices or activity_id<>p_activity))
  then raise exception 'top_up_pool_changed'; end if;
  insert into public.special_activity_current_top_up_orders(id,organization_id,activity_id,version,pool_id,
    customer_id,location_id,opened_by,planned,tier,pool,expires_at)
  values(p_id,p_org,p_activity,p_version,pool_ref,p_customer,p_location,p_actor,p_planned,tier_value,choices,clock_timestamp()+make_interval(days=>valid_days));
  return p_id;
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
      where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and id<>p_id
      and (bag_receipt is not null or unknown_stage='bag'))>=pool_stock
     or (select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and customer_id=o.customer_id and bag_receipt is not null)>=(o.tier->>'perMember')::bigint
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

create or replace function public.special_activity_current_top_up_draw(p_id uuid,p_org uuid,p_member uuid)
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
  perform 1 from public.special_activity_designs where id=o.pool_id and organization_id=p_org and (status='draft' or (o.tier ? 'poolId' and id=o.activity_id)) for update;
  if not found then raise exception 'top_up_draw_unavailable'; end if;
  perform 1 from public.transactions where id=o.bag_receipt and organization_id=p_org
    and customer_id=p_member and status='COMPLETED' and voided_at is null and total_minor=(o.tier->>'price')::bigint for share;
  if not found then raise exception 'top_up_draw_unavailable'; end if;

  select sum((p.prize->>'weight')::bigint) into total from jsonb_array_elements(o.pool) with ordinality p(prize,slot)
    where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and prize_slot=p.slot);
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
       where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and prize_slot=p.slot) order by p.slot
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

create or replace function public.special_activity_current_top_up_settle(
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
    and customer_id=o.customer_id and status='COMPLETED' and voided_at is null and total_minor=(o.tier->>'price')::bigint for share;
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
         and id<>p_id and (bag_receipt is not null or unknown_stage='bag'))>=pool_stock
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
   'expiresAt',o.expires_at,'unknown',o.unknown_stage,
   'prize',o.pool->(o.prize_slot-1)->>'name')
$$;

create or replace function public.special_activity_top_up_staff_offer(
 p_org uuid,p_member uuid,p_location uuid,p_planned bigint,p_order uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; offers jsonb;
begin
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return null; end if;
 select c.* into o from public.special_activity_current_top_up_orders c
  join public.special_activity_current_top_up_releases r on r.activity_id=c.activity_id and r.organization_id=c.organization_id
  where c.organization_id=p_org and c.customer_id=p_member and c.location_id=p_location
    and (case when p_order is not null then c.id=p_order else c.state in ('pending_bag','bag_paid','drawn','review') end)
  order by (c.state='review') desc,c.id limit 1;
 if found then return jsonb_build_object('order',public.special_activity_top_up_order_response(o)); end if;
 if p_order is not null then return null; end if;
 if p_planned is null or p_planned not between 1 and 100000000 then return null; end if;
 select jsonb_agg(jsonb_build_object('activityId',r.activity_id,'version',r.version,'title',a.title,'tier',tier->>'name','bagPrice',(tier->>'price')::bigint))
 into offers from public.special_activity_current_top_up_releases r
 join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=r.organization_id
 join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
 cross join lateral jsonb_array_elements(case when jsonb_typeof(v.configuration->'topUpTiers')='array'
   then v.configuration->'topUpTiers' else '[]'::jsonb end) tier
 where r.organization_id=p_org and r.enabled and a.status='published'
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
      if p_action='unknown-bag' and o.unknown_stage is null and (
        o.expires_at<=clock_timestamp() or not exists(
          select 1 from public.products p where p.id::text=o.tier->>'productId'
            and p.organization_id=p_org and p.is_active and not p.tracks_inventory
            and p.currency='TWD' and p.price_minor=(o.tier->>'price')::bigint
        ) or (select count(*) from public.special_activity_current_top_up_orders c
          where c.pool_id=o.pool_id and c.tier_pool_id=o.tier_pool_id and c.customer_id=o.customer_id and c.bag_receipt is not null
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

create or replace function public.special_activity_current_top_up_request_cancel(p_id uuid,p_org uuid,p_actor text,p_reason text)
returns text language plpgsql set search_path='' as $$
declare resulting_state text; activity uuid;
begin
  if not coalesce(public.is_operational_staff_id(p_actor),false)
    or coalesce(length(btrim(p_reason)),0) not between 1 and 500
  then raise exception 'top_up_cancel_invalid'; end if;
  select activity_id into activity from public.special_activity_current_top_up_orders
    where id=p_id and organization_id=p_org for update;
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
-- Present current approved tiers and this member's own most relevant paid
-- order in each tier. Pending drafts and other members' orders stay private.
create function public.special_activity_top_up_member_tiers(p_org uuid,p_member uuid,p_activity uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return '[]'::jsonb; end if;
  select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'order',(
    select public.special_activity_top_up_order_response(o)
    from public.special_activity_current_top_up_orders o
    where o.organization_id=p_org and o.activity_id=p_activity and o.customer_id=p_member
      and o.tier_pool_id::text=t.id and o.bag_receipt is not null and o.state<>'cancelled'
    order by (o.state in ('bag_paid','drawn','review')) desc, o.drawn_at desc nulls last, o.expires_at desc,o.id
    limit 1
  )) order by t.position,t.name) into result from (
    select distinct on (x.id) x.id,x.name,x.position from (
      select coalesce(tier->>'poolId',tier->>'poolActivityId') as id,tier->>'name' as name,position
      from public.special_activity_current_top_up_releases r
      join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
      cross join lateral jsonb_array_elements(v.configuration->'topUpTiers') with ordinality items(tier,position)
      where r.organization_id=p_org and r.activity_id=p_activity and r.enabled
      union all
      select o.tier_pool_id::text,o.tier->>'name',2147483647
      from public.special_activity_current_top_up_orders o
      where o.organization_id=p_org and o.activity_id=p_activity and o.customer_id=p_member
        and o.bag_receipt is not null and o.state<>'cancelled'
    ) x order by x.id,x.position,x.name
  ) t;
  return coalesce(result,'[]'::jsonb);
end;
$$;
revoke all on function public.special_activity_top_up_member_tiers(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_member_tiers(uuid,uuid,uuid) to service_role;

commit;
