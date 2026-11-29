begin;
CREATE OR REPLACE FUNCTION public.settle_checkout_with_addon_redemption(p_checkout_app_id text, p_expected_updated_at timestamp with time zone, p_customer_package_id uuid, p_service_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_draft public.checkout_drafts;
  v_package public.customer_packages;
  v_service public.services;
  v_tx public.transactions;
  v_bundle jsonb;
  v_entry uuid;
  v_service_items integer;
begin
  if auth.uid() is null then raise exception '沒有權限結帳'; end if;
  select * into v_draft from public.checkout_drafts
    where app_id=p_checkout_app_id for update;
  if v_draft.id is null then raise exception '找不到結帳資料'; end if;
  perform public.assert_commerce_checkout_actor(v_draft.organization_id,v_draft.location_id);
  if v_draft.status not in ('OPEN','READY') or
     v_draft.updated_at is distinct from p_expected_updated_at then
    raise exception '結帳資料已更新或無法扣堂，請重新整理';
  end if;
  if v_draft.customer_id is null then raise exception '扣堂必須指定顧客'; end if;

  -- Keep lock order aligned with atomic_redeem_customer_package:
  -- transaction first, package second. Prevents cross-checkout deadlocks.
  -- No transaction exists yet for a new draft, so avoid pre-locking the
  -- package here; the atomic ledger helper will lock it after settlement.
  select * into v_package from public.customer_packages
    where id=p_customer_package_id and organization_id=v_draft.organization_id;
  if v_package.id is null or v_package.customer_id is distinct from v_draft.customer_id
  then raise exception '套票與結帳顧客不符'; end if;
  select * into v_service from public.services
    where id=p_service_id and organization_id=v_draft.organization_id;
  if v_service.id is null or not ((v_service.app_id = any(v_package.included_service_ids_snapshot) or v_service.id::text = any(v_package.included_service_ids_snapshot)))
  then raise exception '套票不適用此療程'; end if;

  if v_draft.package_redemption is null or
     v_draft.package_redemption->>'customerPackageId' is distinct from v_package.app_id or
     v_draft.package_redemption->>'serviceId' is distinct from v_service.app_id or
     (v_draft.package_redemption->>'sessions')::integer is distinct from 1 then
    raise exception '套票扣堂選擇與資料庫不一致';
  end if;

  -- Paid add-ons only; the original zero-value redemption remains unchanged.
  select count(*) into v_service_items from public.checkout_items i
    where i.checkout_draft_id=v_draft.id and i.type='SERVICE'
      and i.reference_id=v_service.app_id and i.quantity=1
      and i.line_total_minor=0 and i.line_subtotal_minor=0
      and i.unit_price_minor=0 and i.discount_amount_minor=0;
  if v_service_items<>1 or not exists(select 1 from public.checkout_items where checkout_draft_id=v_draft.id and type='CUSTOM')
    or exists(select 1 from public.checkout_items where checkout_draft_id=v_draft.id and not (type='SERVICE' and reference_id=v_service.app_id and quantity=1 and line_total_minor=0 and line_subtotal_minor=0 and unit_price_minor=0 and discount_amount_minor=0 or type='CUSTOM' and reference_id ~ '^booking-addon:[0-9a-f-]{36}$' and quantity=1 and unit_price_minor>=0 and line_total_minor=unit_price_minor and line_subtotal_minor=unit_price_minor and discount_amount_minor=0))
    or exists(select 1 from public.checkout_discounts where checkout_draft_id=v_draft.id)
    or exists(select 1 from public.checkout_payments where checkout_draft_id=v_draft.id and (method not in ('CASH','CARD','TRANSFER','STORED_VALUE') or amount_minor<=0))
    or v_draft.total_minor<=0 or v_draft.discount_total_minor<>0
    or v_draft.total_minor is distinct from (select sum(line_total_minor) from public.checkout_items where checkout_draft_id=v_draft.id)
    or v_draft.total_minor is distinct from (select sum(amount_minor) from public.checkout_payments where checkout_draft_id=v_draft.id)
  then raise exception 'INVALID_ADDON_REDEMPTION_CART'; end if;

  -- PostgreSQL function calls share the outer statement transaction.
  -- Any redemption error rolls back the settlement insert/update.
  perform set_config('beauty_os.atomic_package_redemption',v_draft.id::text,true);
  perform set_config('beauty_os.atomic_customer_package',v_package.id::text,true);
  perform set_config('beauty_os.atomic_service',v_service.id::text,true);
  v_bundle := public.settle_checkout_draft(p_checkout_app_id,p_expected_updated_at);
  select * into v_tx from public.transactions
    where checkout_draft_id=v_draft.id and organization_id=v_draft.organization_id
      and status='COMPLETED' for update;
  if v_tx.id is null or v_tx.package_redemption is distinct from v_draft.package_redemption
  then raise exception '套票扣堂交易快照未正確建立'; end if;
  v_entry := public.atomic_redeem_customer_package(
    v_package.id,v_tx.id,v_service.id,'checkout-redemption:'||v_draft.id::text
  );
  return v_bundle || jsonb_build_object('packageRedemptionLedgerId',v_entry::text);
end; $function$;
CREATE OR REPLACE FUNCTION public.finance_package_addon_redemption_bridge(p_actor_auth_user_id uuid, p_checkout_app_id text, p_expected_updated_at timestamp with time zone, p_customer_package_id uuid, p_service_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_draft public.checkout_drafts;
  v_membership public.staff_auth_memberships;
  v_result jsonb;
begin
  if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
     and (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') is distinct from 'service_role'
  then raise exception 'finance bridge requires service role'; end if;
  if p_actor_auth_user_id is null or p_checkout_app_id is null
     or length(trim(p_checkout_app_id)) < 8 or length(p_checkout_app_id)>128
     or p_expected_updated_at is null or p_customer_package_id is null or p_service_id is null
  then raise exception 'invalid redemption request'; end if;
  -- App ID is organization scoped. Reject ambiguous IDs before selecting a draft.
  if (select count(*) from public.checkout_drafts where app_id=p_checkout_app_id)<>1
  then raise exception 'ambiguous or missing checkout'; end if;
  select * into v_draft from public.checkout_drafts
    where app_id=p_checkout_app_id for update;
  if v_draft.status not in ('OPEN','READY')
     or v_draft.updated_at is distinct from p_expected_updated_at
  then raise exception 'checkout has changed'; end if;
  select m.* into v_membership from public.staff_auth_memberships m
    join public.organizations o on o.app_id=m.organization_id
    left join public.finance_booking_actor_links l on l.finance_membership_id=m.id
    where o.id=v_draft.organization_id
      and (m.auth_user_id=p_actor_auth_user_id or l.booking_auth_user_id=p_actor_auth_user_id)
      and m.is_active=true and m.role in ('OWNER','MANAGER','STAFF')
      and public.is_operational_staff_id(m.user_id)
    order by case m.role when 'OWNER' then 0 when 'MANAGER' then 1 else 2 end
    limit 1;
  if v_membership.id is null or v_membership.auth_user_id is null
  then raise exception 'finance actor not authorized'; end if;
  if exists (select 1 from public.staff_auth_membership_locations x
             where x.membership_id=v_membership.id)
     and not exists (
       select 1 from public.staff_auth_membership_locations x
       join public.locations loc on loc.app_id=x.location_id
          and loc.organization_id=v_draft.organization_id
       where x.membership_id=v_membership.id and loc.id=v_draft.location_id
     ) then raise exception 'finance branch not authorized'; end if;
  if not exists (select 1 from public.customer_packages cp
      where cp.id=p_customer_package_id
        and cp.organization_id=v_draft.organization_id
        and cp.customer_id=v_draft.customer_id)
     or not exists (select 1 from public.services s
      where s.id=p_service_id and s.organization_id=v_draft.organization_id and s.is_active=true)
  then raise exception 'package, customer or service scope mismatch'; end if;
  -- Only the existing atomic settlement function may create the ledger debit.
  -- It verifies a single zero-value service item, no payments, matching
  -- package selection and service, then settles and redeems in one transaction.
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',v_membership.auth_user_id::text,true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub',v_membership.auth_user_id::text,'role','authenticated')::text,true);
  v_result := public.settle_checkout_with_addon_redemption(
    p_checkout_app_id,p_expected_updated_at,p_customer_package_id,p_service_id);
  return v_result;
end $function$;
CREATE OR REPLACE FUNCTION public.finance_redeem_booking_addons_atomic(p_actor_auth_user_id uuid, p_checkout_app_id text, p_expected_updated_at timestamp with time zone, p_customer_package_id uuid, p_service_id uuid, p_organization_id uuid, p_appointment_app_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare d public.checkout_drafts; t public.transactions; result jsonb;
begin
if coalesce(nullif(current_setting('request.jwt.claim.role',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') is distinct from 'service_role' then raise exception 'service role required'; end if;
if p_organization_id is null or p_appointment_app_id is null or p_appointment_app_id !~ '^apt-[A-Za-z0-9_-]{5,100}$' then raise exception 'invalid booking'; end if;
perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text||':'||p_appointment_app_id,0));
if exists(select 1 from public.package_redemption_booking_links where organization_id=p_organization_id and booking_appointment_app_id=p_appointment_app_id) then raise exception 'booking already redeemed'; end if;
select * into strict d from public.checkout_drafts where organization_id=p_organization_id and app_id=p_checkout_app_id for update;
result:=public.finance_package_addon_redemption_bridge(p_actor_auth_user_id,p_checkout_app_id,p_expected_updated_at,p_customer_package_id,p_service_id);
select * into strict t from public.transactions where checkout_draft_id=d.id and organization_id=p_organization_id and status='COMPLETED';
insert into public.package_redemption_booking_links(transaction_id,organization_id,booking_appointment_app_id) values(t.id,p_organization_id,p_appointment_app_id);
return result;
end $function$;
revoke all on function public.settle_checkout_with_addon_redemption(text,timestamptz,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.finance_package_addon_redemption_bridge(uuid,text,timestamptz,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.finance_redeem_booking_addons_atomic(uuid,text,timestamptz,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.finance_redeem_booking_addons_atomic(uuid,text,timestamptz,uuid,uuid,uuid,text) to service_role;
commit;