begin;

-- 課程票購買堂數：抽到單堂價券，結帳時選買幾堂（最多可以買幾堂，預設 20），
-- 付單堂價 × 堂數；抽到的票用完，買到的堂數以「已購買課程堂數」票入帳，
-- 之後上課一堂扣一張、不用再付。只加欄位與函式，不改舊福袋／外觀設計。

alter table public.ticket_definitions
  add column if not exists max_purchase_quantity integer
  check (max_purchase_quantity is null or max_purchase_quantity between 1 and 999);

-- 已購買堂數票的單堂價是 0（已付款），放寬原本 1..100000 的檢查。
alter table public.ticket_definitions
  drop constraint if exists ticket_definitions_session_price_check;
alter table public.ticket_definitions
  add constraint ticket_definitions_session_price_check
  check (session_price is null or session_price between 0 and 100000);

alter table public.ticket_redemptions
  add column if not exists purchase_quantity integer
  check (purchase_quantity is null or purchase_quantity between 1 and 999);
alter table public.ticket_redemptions
  add column if not exists purchase_unit_price integer
  check (purchase_unit_price is null or purchase_unit_price between 1 and 100000);
alter table public.ticket_redemptions
  add column if not exists purchase_payment_method text
  check (purchase_payment_method is null or purchase_payment_method in ('CASH','CARD','TRANSFER','OTHER'));

-- 原子購買：同一交易內扣掉抽到的票、寫購買紀錄、發買到的堂數。
-- 同一收據編號重送不會重複扣票或重複入帳。
create or replace function public.ticket_course_purchase(
  p_org uuid,
  p_wallet_entry uuid,
  p_member_key text,
  p_quantity integer,
  p_checkout_reference text,
  p_payment_method text,
  p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.ticket_wallet_entries%rowtype;
  v_ticket public.ticket_definitions%rowtype;
  v_existing public.ticket_redemptions%rowtype;
  v_redemption public.ticket_redemptions%rowtype;
  v_max integer;
  v_total integer;
  v_credited_definition uuid;
  v_credited_name text;
  v_credited_ids uuid[] := '{}';
  v_new_id uuid;
  i integer;
begin
  if p_quantity is null or p_quantity < 1 or p_quantity > 999 then
    raise exception 'ticket_purchase_quantity_invalid';
  end if;
  if p_checkout_reference is null or char_length(trim(p_checkout_reference)) < 1
     or char_length(p_checkout_reference) > 120 then
    raise exception 'ticket_purchase_reference_invalid';
  end if;
  if p_payment_method not in ('CASH','CARD','TRANSFER','OTHER') then
    raise exception 'ticket_purchase_method_invalid';
  end if;

  select * into v_existing from public.ticket_redemptions
   where organization_id = p_org and checkout_reference = p_checkout_reference
   for update;
  if found then
    if v_existing.wallet_entry_id = p_wallet_entry
       and v_existing.purchase_quantity = p_quantity
       and v_existing.status = 'redeemed' then
      return jsonb_build_object(
        'alreadyPurchased', true,
        'redemptionId', v_existing.id,
        'quantity', v_existing.purchase_quantity,
        'unitPrice', v_existing.purchase_unit_price,
        'total', v_existing.payable_total,
        'checkoutReference', v_existing.checkout_reference
      );
    end if;
    raise exception 'ticket_purchase_reference_used';
  end if;

  select * into v_wallet from public.ticket_wallet_entries
   where id = p_wallet_entry and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_purchase_wallet_not_found'; end if;
  if v_wallet.member_key <> p_member_key then
    raise exception 'ticket_purchase_member_mismatch';
  end if;
  if v_wallet.status <> 'available' then
    raise exception 'ticket_purchase_ticket_unavailable';
  end if;
  if v_wallet.remaining_uses is not null and v_wallet.remaining_uses < 1 then
    raise exception 'ticket_purchase_ticket_unavailable';
  end if;

  select * into v_ticket from public.ticket_definitions
   where id = v_wallet.ticket_definition_id and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_purchase_ticket_not_found'; end if;
  if v_ticket.kind <> 'course' or v_ticket.session_price is null or v_ticket.session_price <= 0 then
    raise exception 'ticket_purchase_not_course_price_ticket';
  end if;
  if v_ticket.expires_on is not null and current_date > v_ticket.expires_on then
    raise exception 'ticket_purchase_ticket_expired';
  end if;
  v_max := coalesce(v_ticket.max_purchase_quantity, 20);
  if p_quantity > v_max then
    raise exception 'ticket_purchase_quantity_over_max';
  end if;
  v_total := v_ticket.session_price * p_quantity;

  insert into public.ticket_redemptions (
    organization_id, wallet_entry_id, member_key, checkout_reference, kind,
    lines, original_total, discount_total, payable_total,
    uses_consumed, balance_consumed, status, created_by,
    purchase_quantity, purchase_unit_price, purchase_payment_method
  ) values (
    p_org, p_wallet_entry, p_member_key, p_checkout_reference, 'course',
    jsonb_build_array(jsonb_build_object(
      'name', '購買課程堂數（' || v_ticket.name || '）',
      'unitPrice', v_ticket.session_price,
      'quantity', p_quantity,
      'applicable', true,
      'payable', v_total
    )),
    v_total, 0, v_total, 1, 0, 'redeemed', p_actor,
    p_quantity, v_ticket.session_price, p_payment_method
  ) returning * into v_redemption;

  update public.ticket_wallet_entries
     set remaining_uses = 0, status = 'used', used_at = now()
   where id = p_wallet_entry and organization_id = p_org;

  -- 買到的堂數：一堂一張「已購買課程堂數」票（單堂價 0 = 已付款），
  -- 適用課程與到期日跟抽到的票相同，之後上課選一張扣一堂。
  v_credited_name := '已購買課程堂數（每堂 $' || to_char(v_ticket.session_price, 'FM999,999') || '）';
  select id into v_credited_definition from public.ticket_definitions
   where organization_id = p_org
     and kind = 'course'
     and name = v_credited_name
     and session_price = 0
     and applies_to = v_ticket.applies_to
     and expires_on is not distinct from v_ticket.expires_on
   order by created_at asc
   limit 1;
  if v_credited_definition is null then
    insert into public.ticket_definitions (
      organization_id, kind, name, pay_rate, session_price, applies_to,
      usage_limit, max_purchase_quantity, expires_on, stock, created_by, updated_at
    ) values (
      p_org, 'course', v_credited_name, null, 0, v_ticket.applies_to,
      1, null, v_ticket.expires_on, 0, p_actor, now()
    ) returning id into v_credited_definition;
  end if;

  for i in 1..p_quantity loop
    insert into public.ticket_wallet_entries (
      organization_id, member_key, ticket_definition_id, activity_id,
      status, remaining_uses, payment_reference, issued_by
    ) values (
      p_org, p_member_key, v_credited_definition, null,
      'available', 1, p_checkout_reference, p_actor
    ) returning id into v_new_id;
    v_credited_ids := array_append(v_credited_ids, v_new_id);
  end loop;

  return jsonb_build_object(
    'alreadyPurchased', false,
    'redemptionId', v_redemption.id,
    'quantity', p_quantity,
    'unitPrice', v_ticket.session_price,
    'total', v_total,
    'checkoutReference', p_checkout_reference,
    'creditedCount', p_quantity
  );
end;
$$;

-- 退回購買：抽到的票退回、買到的堂數收回。
-- 買到的堂數只要有一堂已使用，就整筆拒絕（不做部分退回），請人工處理退款。
create or replace function public.ticket_course_purchase_return(
  p_org uuid,
  p_redemption uuid,
  p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_redemption public.ticket_redemptions%rowtype;
  v_credited_count integer;
  v_unused_count integer;
begin
  select * into v_redemption from public.ticket_redemptions
   where id = p_redemption and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_purchase_redemption_not_found'; end if;
  if v_redemption.status = 'returned' then
    return jsonb_build_object('alreadyReturned', true);
  end if;
  if v_redemption.purchase_quantity is null then
    raise exception 'ticket_purchase_not_a_purchase';
  end if;

  select count(*) into v_credited_count
    from public.ticket_wallet_entries w
    join public.ticket_definitions d on d.id = w.ticket_definition_id
   where w.organization_id = p_org
     and w.member_key = v_redemption.member_key
     and w.payment_reference = v_redemption.checkout_reference
     and d.kind = 'course' and d.session_price = 0;
  select count(*) into v_unused_count
    from public.ticket_wallet_entries w
    join public.ticket_definitions d on d.id = w.ticket_definition_id
   where w.organization_id = p_org
     and w.member_key = v_redemption.member_key
     and w.payment_reference = v_redemption.checkout_reference
     and d.kind = 'course' and d.session_price = 0
     and w.status = 'available' and w.remaining_uses = 1;
  if v_credited_count <> v_redemption.purchase_quantity
     or v_unused_count <> v_redemption.purchase_quantity then
    raise exception 'ticket_purchase_credited_sessions_used';
  end if;

  update public.ticket_wallet_entries w
     set status = 'returned', remaining_uses = 0, used_at = now()
    from public.ticket_definitions d
   where d.id = w.ticket_definition_id
     and w.organization_id = p_org
     and w.member_key = v_redemption.member_key
     and w.payment_reference = v_redemption.checkout_reference
     and d.kind = 'course' and d.session_price = 0
     and w.status = 'available';

  update public.ticket_wallet_entries
     set status = 'available', remaining_uses = 1, used_at = null
   where id = v_redemption.wallet_entry_id and organization_id = p_org;

  update public.ticket_redemptions
     set status = 'returned', returned_by = p_actor, returned_at = now()
   where id = p_redemption and organization_id = p_org;

  return jsonb_build_object('alreadyReturned', false, 'quantity', v_redemption.purchase_quantity);
end;
$$;

revoke all on function public.ticket_course_purchase(uuid, uuid, text, integer, text, text, text)
  from public, anon, authenticated;
revoke all on function public.ticket_course_purchase_return(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.ticket_course_purchase(uuid, uuid, text, integer, text, text, text)
  to service_role;
grant execute on function public.ticket_course_purchase_return(uuid, uuid, text)
  to service_role;

commit;
