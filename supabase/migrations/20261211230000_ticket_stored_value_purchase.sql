begin;

-- 儲值票購買＋抽獎（一次付款：儲值金額＋福袋費用，付款後抽折扣）。
-- 本金全額綁在抽中的儲值票餘額（ticket_wallet_entries.remaining_balance），
-- 不進一般儲值金；日後課程打折，扣折後金額，餘額扣完票失效、無期限。
-- 只加新表、欄位與函式，不改舊特殊活動／福袋／外觀設計，不刪資料。
-- 存取一律經店員伺服器（service_role），API 依登入店家組織隔離。

alter table public.ticket_wallet_entries
  add column if not exists remaining_balance integer
  check (remaining_balance is null or remaining_balance >= 0);

create table if not exists public.ticket_redemptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  wallet_entry_id uuid not null references public.ticket_wallet_entries(id),
  member_key text not null,
  checkout_reference text not null,
  kind text not null check (kind in ('stored_value', 'product', 'course')),
  lines jsonb not null default '[]'::jsonb,
  original_total integer not null default 0,
  discount_total integer not null default 0,
  payable_total integer not null default 0,
  uses_consumed integer not null default 0,
  balance_consumed integer not null default 0,
  status text not null default 'redeemed' check (status in ('redeemed', 'returned')),
  created_by text,
  created_at timestamptz not null default now(),
  returned_by text,
  returned_at timestamptz,
  unique (organization_id, checkout_reference)
);
alter table public.ticket_redemptions enable row level security;
revoke all on public.ticket_redemptions from public, anon, authenticated;
grant select, insert, update, delete on public.ticket_redemptions to service_role;

alter table public.ticket_redemptions
  add column if not exists balance_after integer
  check (balance_after is null or balance_after >= 0);

create table if not exists public.ticket_stored_value_purchases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  activity_id uuid not null references public.ticket_game_activities(id),
  wallet_entry_id uuid not null references public.ticket_wallet_entries(id),
  member_key text not null check (char_length(member_key) between 1 and 120),
  payment_reference text not null check (char_length(payment_reference) between 1 and 120),
  top_up_amount integer not null check (top_up_amount > 0),
  bag_price integer not null check (bag_price >= 0),
  total_amount integer not null check (total_amount > 0),
  payment_method text not null check (payment_method in ('CASH','CREDIT_CARD','BANK_TRANSFER','OTHER')),
  ticket_name text not null,
  pay_rate integer not null check (pay_rate between 1 and 99),
  status text not null default 'active' check (status in ('active','returned')),
  created_by text,
  created_at timestamptz not null default now(),
  returned_by text,
  returned_at timestamptz,
  unique (organization_id, payment_reference),
  check (total_amount = top_up_amount + bag_price)
);
create index if not exists ticket_sv_purchases_org_idx
  on public.ticket_stored_value_purchases (organization_id, created_at desc);
create index if not exists ticket_sv_purchases_wallet_idx
  on public.ticket_stored_value_purchases (wallet_entry_id);

alter table public.ticket_stored_value_purchases enable row level security;
revoke all on public.ticket_stored_value_purchases from public, anon, authenticated;
grant select, insert, update, delete on public.ticket_stored_value_purchases to service_role;

-- 原子購買：同一交易內驗活動、依權重＋庫存抽獎、發票綁本金、寫購買紀錄。
-- 同一付款編號重送只回原結果，不重複抽、不重複入帳。
create or replace function public.ticket_stored_value_purchase(
  p_org uuid,
  p_activity uuid,
  p_member_key text,
  p_payment_reference text,
  p_payment_method text,
  p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_activity public.ticket_game_activities%rowtype;
  v_existing public.ticket_stored_value_purchases%rowtype;
  v_prize jsonb;
  v_ticket public.ticket_definitions%rowtype;
  v_wallet_id uuid;
  v_purchase public.ticket_stored_value_purchases%rowtype;
  v_total_weight numeric := 0;
  v_roll numeric;
  v_cursor numeric := 0;
  v_issued integer;
begin
  if p_member_key is null or char_length(trim(p_member_key)) < 1 or char_length(p_member_key) > 120 then
    raise exception 'ticket_sv_member_invalid';
  end if;
  if p_payment_reference is null or char_length(trim(p_payment_reference)) < 1
     or char_length(p_payment_reference) > 120 then
    raise exception 'ticket_sv_reference_invalid';
  end if;
  if p_payment_method not in ('CASH','CREDIT_CARD','BANK_TRANSFER','OTHER') then
    raise exception 'ticket_sv_method_invalid';
  end if;

  select * into v_existing from public.ticket_stored_value_purchases
   where organization_id = p_org and payment_reference = p_payment_reference
   for update;
  if found then
    if v_existing.activity_id = p_activity and v_existing.member_key = p_member_key
       and v_existing.status = 'active' then
      return jsonb_build_object(
        'alreadyPurchased', true,
        'purchaseId', v_existing.id,
        'walletEntryId', v_existing.wallet_entry_id,
        'ticketName', v_existing.ticket_name,
        'payRate', v_existing.pay_rate,
        'topUpAmount', v_existing.top_up_amount,
        'bagPrice', v_existing.bag_price,
        'totalAmount', v_existing.total_amount,
        'remainingBalance', (select remaining_balance from public.ticket_wallet_entries
                              where id = v_existing.wallet_entry_id)
      );
    end if;
    raise exception 'ticket_sv_reference_used';
  end if;

  select * into v_activity from public.ticket_game_activities
   where id = p_activity and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_activity_not_found'; end if;
  if v_activity.status <> 'active' then raise exception 'ticket_sv_activity_not_active'; end if;
  if (v_activity.starts_on is not null and current_date < v_activity.starts_on)
     or (v_activity.ends_on is not null and current_date > v_activity.ends_on) then
    raise exception 'ticket_sv_activity_out_of_date';
  end if;
  if v_activity.top_up_amount is null or v_activity.top_up_amount <= 0
     or v_activity.bag_price is null or v_activity.bag_price < 0 then
    raise exception 'ticket_sv_activity_not_stored_value';
  end if;
  if jsonb_typeof(v_activity.prizes) <> 'array' or jsonb_array_length(v_activity.prizes) = 0 then
    raise exception 'ticket_sv_no_prizes';
  end if;

  -- 先算可用獎品總權重（庫存未發完、儲值票、權重 > 0）。
  for v_prize in select * from jsonb_array_elements(v_activity.prizes) loop
    select count(*) into v_issued from public.ticket_wallet_entries
     where organization_id = p_org and activity_id = p_activity
       and ticket_definition_id = (v_prize->>'ticketId')::uuid;
    if coalesce((v_prize->>'weight')::numeric, 0) > 0
       and v_issued < coalesce((v_prize->>'stock')::integer, 0)
       and exists (select 1 from public.ticket_definitions d
                    where d.id = (v_prize->>'ticketId')::uuid
                      and d.organization_id = p_org
                      and d.kind = 'stored_value' and d.pay_rate is not null) then
      v_total_weight := v_total_weight + (v_prize->>'weight')::numeric;
    end if;
  end loop;
  if v_total_weight <= 0 then raise exception 'ticket_sv_prizes_sold_out'; end if;

  v_roll := random() * v_total_weight;
  for v_prize in select * from jsonb_array_elements(v_activity.prizes) loop
    select count(*) into v_issued from public.ticket_wallet_entries
     where organization_id = p_org and activity_id = p_activity
       and ticket_definition_id = (v_prize->>'ticketId')::uuid;
    if coalesce((v_prize->>'weight')::numeric, 0) > 0
       and v_issued < coalesce((v_prize->>'stock')::integer, 0)
       and exists (select 1 from public.ticket_definitions d
                    where d.id = (v_prize->>'ticketId')::uuid
                      and d.organization_id = p_org
                      and d.kind = 'stored_value' and d.pay_rate is not null) then
      v_cursor := v_cursor + (v_prize->>'weight')::numeric;
      if v_roll < v_cursor then
        select * into v_ticket from public.ticket_definitions
         where id = (v_prize->>'ticketId')::uuid and organization_id = p_org;
        exit;
      end if;
    end if;
  end loop;
  if v_ticket.id is null then raise exception 'ticket_sv_prizes_sold_out'; end if;

  insert into public.ticket_wallet_entries (
    organization_id, member_key, ticket_definition_id, activity_id,
    status, remaining_uses, remaining_balance, payment_reference, issued_by
  ) values (
    p_org, p_member_key, v_ticket.id, p_activity,
    'available', v_ticket.usage_limit, v_activity.top_up_amount,
    p_payment_reference, p_actor
  ) returning id into v_wallet_id;

  insert into public.ticket_stored_value_purchases (
    organization_id, activity_id, wallet_entry_id, member_key, payment_reference,
    top_up_amount, bag_price, total_amount, payment_method, ticket_name, pay_rate, created_by
  ) values (
    p_org, p_activity, v_wallet_id, p_member_key, p_payment_reference,
    v_activity.top_up_amount, v_activity.bag_price,
    v_activity.top_up_amount + v_activity.bag_price,
    p_payment_method, v_ticket.name, v_ticket.pay_rate, p_actor
  ) returning * into v_purchase;

  return jsonb_build_object(
    'alreadyPurchased', false,
    'purchaseId', v_purchase.id,
    'walletEntryId', v_wallet_id,
    'ticketName', v_ticket.name,
    'payRate', v_ticket.pay_rate,
    'topUpAmount', v_activity.top_up_amount,
    'bagPrice', v_activity.bag_price,
    'totalAmount', v_activity.top_up_amount + v_activity.bag_price,
    'remainingBalance', v_activity.top_up_amount
  );
end;
$$;

-- 退回購買：只有完全沒用過（餘額 = 本金、無核銷紀錄）才可退。
-- 已用過任何金額就整筆拒絕，請人工處理退款，不做部分退回。
create or replace function public.ticket_stored_value_purchase_return(
  p_org uuid,
  p_purchase uuid,
  p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_purchase public.ticket_stored_value_purchases%rowtype;
  v_wallet public.ticket_wallet_entries%rowtype;
begin
  select * into v_purchase from public.ticket_stored_value_purchases
   where id = p_purchase and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_purchase_not_found'; end if;
  if v_purchase.status = 'returned' then
    return jsonb_build_object('alreadyReturned', true);
  end if;
  select * into v_wallet from public.ticket_wallet_entries
   where id = v_purchase.wallet_entry_id and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_wallet_not_found'; end if;
  if v_wallet.status <> 'available'
     or coalesce(v_wallet.remaining_balance, -1) <> v_purchase.top_up_amount
     or exists (select 1 from public.ticket_redemptions r
                 where r.organization_id = p_org
                   and r.wallet_entry_id = v_purchase.wallet_entry_id
                   and r.status = 'redeemed') then
    raise exception 'ticket_sv_already_used';
  end if;
  update public.ticket_wallet_entries
     set status = 'returned', remaining_balance = 0, used_at = now()
   where id = v_wallet.id and organization_id = p_org;
  update public.ticket_stored_value_purchases
     set status = 'returned', returned_by = p_actor, returned_at = now()
   where id = p_purchase and organization_id = p_org;
  return jsonb_build_object('alreadyReturned', false, 'totalAmount', v_purchase.total_amount);
end;
$$;

revoke all on function public.ticket_stored_value_purchase(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.ticket_stored_value_purchase_return(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.ticket_stored_value_purchase(uuid, uuid, text, text, text, text)
  to service_role;
grant execute on function public.ticket_stored_value_purchase_return(uuid, uuid, text)
  to service_role;

commit;
