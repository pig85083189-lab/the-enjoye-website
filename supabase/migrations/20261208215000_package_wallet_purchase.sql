begin;
-- Dedicated service-role entry point for an atomic stored-value package sale.
create or replace function public.finance_package_wallet_purchase_bridge(
  p_action text,
  p_actor_auth_user_id uuid,
  p_checkout_app_id text,
  p_customer_app_id text default null,
  p_location_app_id text default null,
  p_package_definition_app_id text default null,
  p_expected_updated_at timestamptz default null,
  p_payments jsonb default null,
  p_package_definition_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
  v_location uuid;
  v_checkout public.checkout_drafts;
  v_membership public.staff_auth_memberships;
  v_result jsonb;
  v_payment jsonb;
  v_payment_sum numeric := 0;
  v_payment_methods text[] := array[]::text[];
  v_checkout_matches integer;
  v_package uuid;
  v_received jsonb;
  v_requested jsonb;
begin
  if p_action is distinct from 'WALLET_SETTLE' then raise exception 'invalid wallet purchase action'; end if;
  -- Defense in depth: PostgREST must have authenticated the server key.
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
     and (nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'role') is distinct from 'service_role'
  then raise exception 'finance bridge requires service role'; end if;
  if p_actor_auth_user_id is null or nullif(trim(coalesce(p_checkout_app_id,'')),'') is null
     or length(p_checkout_app_id)>128 then raise exception 'invalid checkout identity'; end if;
  if p_customer_app_id is not null or p_location_app_id is not null
     or p_package_definition_app_id is not null or p_expected_updated_at is null
     or p_package_definition_id is null or jsonb_typeof(p_payments) is distinct from 'array'
  then raise exception 'invalid wallet purchase arguments'; end if;
  select count(*) into v_checkout_matches from public.checkout_drafts where app_id=p_checkout_app_id;
  if v_checkout_matches<>1 then raise exception 'ambiguous or missing checkout identity'; end if;
  select * into strict v_checkout from public.checkout_drafts where app_id=p_checkout_app_id for update;
  v_org:=v_checkout.organization_id;
  v_location:=v_checkout.location_id;
  if v_org is null or v_location is null then raise exception 'unknown checkout location'; end if;
  select m.* into v_membership from public.staff_auth_memberships m
    join public.organizations o on o.app_id=m.organization_id
    left join public.finance_booking_actor_links actor_link on actor_link.finance_membership_id=m.id
    where o.id=v_org and (m.auth_user_id=p_actor_auth_user_id or actor_link.booking_auth_user_id=p_actor_auth_user_id)
      and m.is_active=true and m.role in ('OWNER','MANAGER','STAFF','RECEPTIONIST')
      and public.is_operational_staff_id(m.user_id)
    order by case m.role when 'OWNER' then 0 when 'MANAGER' then 1 else 2 end
    limit 1;
  if v_membership.id is null or v_membership.auth_user_id is null then raise exception 'finance actor not authorized'; end if;
  if exists (select 1 from public.staff_auth_membership_locations x
             where x.membership_id=v_membership.id)
     and not exists (
       select 1 from public.staff_auth_membership_locations x
       join public.locations l on l.app_id=x.location_id and l.organization_id=v_org
       where x.membership_id=v_membership.id and l.id=v_location)
  then raise exception 'finance branch not authorized'; end if;

  if v_checkout.status<>'COMPLETED' then
    -- A package purchase is exactly one package line, with no discounts.
    -- Prevent arbitrary checkout drafts from being modified through this bridge.
    if v_checkout.status not in ('OPEN','READY')
       or v_checkout.updated_at is distinct from p_expected_updated_at
       or (select count(*) from public.checkout_items i
           where i.checkout_draft_id=v_checkout.id) <> 1
       or not exists (select 1 from public.checkout_items i
           where i.checkout_draft_id=v_checkout.id
             and i.type='PACKAGE_PURCHASE' and i.quantity=1)
       or exists (select 1 from public.checkout_discounts d
           where d.checkout_draft_id=v_checkout.id)
    then raise exception 'invalid package checkout state'; end if;
  end if;
  if jsonb_array_length(p_payments) < 1 or jsonb_array_length(p_payments) > 4
  then raise exception 'invalid tender count'; end if;
  for v_payment in select value from jsonb_array_elements(p_payments) loop
    if jsonb_typeof(v_payment) <> 'object' then
      raise exception 'invalid package payment object';
    end if;
    if exists (select 1 from jsonb_object_keys(v_payment) k
                  where k not in ('method','amount','reference','id'))
       or (v_payment ? 'reference' and (
             jsonb_typeof(v_payment->'reference') <> 'string'
             or length(v_payment->>'reference') > 128))
       or (v_payment ? 'id' and (
             jsonb_typeof(v_payment->'id') <> 'string'
             or length(v_payment->>'id') > 128))
       or coalesce(v_payment->>'method','') not in ('CASH','CARD','TRANSFER','OTHER','STORED_VALUE')
       or jsonb_typeof(v_payment->'amount') is distinct from 'number'
       or (v_payment->>'amount') !~ '^[0-9]+$'
       or (v_payment->>'amount')::numeric <= 0
       or (v_payment->>'amount')::numeric > 9223372036854775807
       or (v_payment->>'method') = any(v_payment_methods)
    then raise exception 'invalid package payment'; end if;
    v_payment_methods := array_append(v_payment_methods,v_payment->>'method');
    v_payment_sum := v_payment_sum + (v_payment->>'amount')::numeric;
    if v_payment_sum > v_checkout.total_minor
    then raise exception 'package payment exceeds total'; end if;
  end loop;
  if not ('STORED_VALUE'=any(v_payment_methods)) or v_payment_sum is distinct from v_checkout.total_minor
  then raise exception 'package payment does not match total'; end if;
  if v_checkout.status='COMPLETED' then
    select c.id into strict v_package from public.customer_packages c join public.transactions t
      on t.id=c.purchase_transaction_id and t.checkout_draft_id=v_checkout.id
      where t.organization_id=v_org and t.status='COMPLETED' and t.customer_id=v_checkout.customer_id
        and c.organization_id=v_org and c.customer_id=t.customer_id and c.package_definition_id=p_package_definition_id;
    select jsonb_agg(jsonb_build_array(p.method::text,p.amount_minor,p.reference) order by p.method::text)
      into v_received from public.transaction_payments p join public.customer_packages c on c.purchase_transaction_id=p.transaction_id
      where c.id=v_package and p.organization_id=v_org;
    select jsonb_agg(jsonb_build_array(t->>'method',(t->>'amount')::bigint,t->>'reference') order by t->>'method')
      into v_requested from jsonb_array_elements(p_payments) t;
    if v_received is distinct from v_requested then raise exception 'package_wallet_replay_conflict'; end if;
    return public.commerce_checkout_bundle(v_checkout)||jsonb_build_object('customerPackageDbId',v_package::text);
  end if;
  if not exists (
    select 1 from public.package_definitions d join public.checkout_items i on i.checkout_draft_id=v_checkout.id and i.reference_id=d.app_id
    where d.id=p_package_definition_id and d.organization_id=v_org and d.is_active
  ) then raise exception 'invalid package definition scope'; end if;
  if not public.customer_line_membership_is_current(v_org,v_checkout.customer_id) then
    raise exception 'package_wallet_line_required';
  end if;

  -- Transaction-local identity is used ONLY inside this privileged bridge.
  -- Existing finance RPCs re-check the actual finance membership and branch.
  perform set_config('request.jwt.claim.sub',v_membership.auth_user_id::text,true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub',v_membership.auth_user_id::text,'role','authenticated')::text,true);
  perform public.save_checkout_draft(p_checkout_app_id,p_expected_updated_at,p_payments,'[]'::jsonb);
  select * into strict v_checkout from public.checkout_drafts where id=v_checkout.id;
  v_result:=public.settle_checkout_with_package_purchase(
    p_checkout_app_id,v_checkout.updated_at,p_package_definition_id);
  return v_result;
end;
$$;
revoke all on function public.finance_package_wallet_purchase_bridge(
  text,uuid,text,text,text,text,timestamptz,jsonb,uuid
) from public, anon, authenticated;
grant execute on function public.finance_package_wallet_purchase_bridge(
  text,uuid,text,text,text,text,timestamptz,jsonb,uuid
) to service_role;
-- A legacy receipt void can change status without returning the wallet debit.
-- Require a linked append-only reversal and a revoked package first. Existing
-- receipt and component guards still apply to used or pending entitlements.
create function public.package_wallet_purchase_void_fence()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.customer_packages p
    join public.stored_value_ledger_entries debit on debit.transaction_id = old.id
      and debit.organization_id = old.organization_id and debit.type = 'PAYMENT'
      and debit.amount_delta_minor < 0
    where p.purchase_transaction_id = old.id and p.organization_id = old.organization_id
      and (p.status <> 'VOIDED' or not exists (
        select 1 from public.stored_value_ledger_entries reversal
        where reversal.reverses_entry_id = debit.id and reversal.type = 'REVERSAL'
          and reversal.organization_id = debit.organization_id and reversal.account_id = debit.account_id
          and reversal.customer_id = debit.customer_id
          and reversal.amount_delta_minor = -debit.amount_delta_minor
      ))
  ) then raise exception 'package_wallet_purchase_requires_finance_refund'; end if;
  return new;
end;
$$;
revoke all on function public.package_wallet_purchase_void_fence() from public, anon, authenticated, service_role;
create trigger package_wallet_purchase_void_fence before update of status on public.transactions
  for each row when(old.status='COMPLETED' and new.status='VOIDED')
  execute function public.package_wallet_purchase_void_fence();
commit;
