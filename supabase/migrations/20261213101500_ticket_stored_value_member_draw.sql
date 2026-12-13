-- 儲值活動切換遊戲與會員站抽獎（2026-12-13）
-- 執行位置：Finance（the-enjoye-beauty-os）SQL Editor。不要在 Booking 執行。
-- 用途：
--   1) 儲值活動（top_up_amount 有值）也能切換買福袋抽獎／幸運轉盤／刮刮樂：
--      game_type 欄位本來就存在，這支 SQL 不改 game_type，只補儲值購買的待抽流程。
--   2) draw_mode=member：儲值管理一次收款（儲值＋福袋）後先發抽獎資格，
--      客人到會員站用活動目前選定的遊戲抽同一獎品池；抽中才發儲值票，
--      票的 remaining_balance＝購買當下快照的儲值金額（全額本金綁票）。
--   3) draw_mode=store：維持店家結帳自動抽（原 ticket_stored_value_purchase）。
--   4) 直接發送（game_type=direct）維持原玩法，不走會員站抽獎。
-- 安全：購買、抽獎、退回都在單一交易內完成；同一付款編號重送只回原結果，
--       不重複收款入帳、不重複發資格、不重複抽。待抽購買會保留獎品名額，
--       店家自動抽不能把待抽客人保留的名額抽走。
-- 冪等：可重複執行，不刪資料、不改既有已抽購買與票券餘額。

begin;

-- ===== 1) 待抽購買欄位 =====
-- 待抽時還不知道抽中哪張票：wallet_entry_id／ticket_name／pay_rate 先留空，
-- 抽中後由 ticket_stored_value_member_draw 一次寫回。
alter table public.ticket_stored_value_purchases
  alter column wallet_entry_id drop not null,
  alter column ticket_name drop not null,
  alter column pay_rate drop not null;

alter table public.ticket_stored_value_purchases
  add column if not exists qualification_id uuid
    references public.ticket_draw_qualifications(id),
  add column if not exists member_customer_id uuid,
  add column if not exists game_type text,
  add column if not exists draw_mode text,
  add column if not exists drawn_at timestamptz;

do $$
declare
  v_constraint record;
begin
  -- 放寬 status：新增 pending_draw（已收款、待會員站抽獎）。
  for v_constraint in
    select conname
      from pg_constraint
     where conrelid = 'public.ticket_stored_value_purchases'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
       and pg_get_constraintdef(oid) ilike '%active%'
       and pg_get_constraintdef(oid) ilike '%returned%'
       and pg_get_constraintdef(oid) not ilike '%pending_draw%'
  loop
    execute format(
      'alter table public.ticket_stored_value_purchases drop constraint %I',
      v_constraint.conname
    );
  end loop;

  if not exists (
    select 1 from pg_constraint
     where conname = 'ticket_sv_purchases_status_check'
       and conrelid = 'public.ticket_stored_value_purchases'::regclass
  ) then
    alter table public.ticket_stored_value_purchases
      add constraint ticket_sv_purchases_status_check
      check (status in ('pending_draw', 'active', 'returned'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'ticket_sv_purchases_game_type_check'
       and conrelid = 'public.ticket_stored_value_purchases'::regclass
  ) then
    alter table public.ticket_stored_value_purchases
      add constraint ticket_sv_purchases_game_type_check
      check (game_type is null
        or game_type in ('buy_bag_draw', 'wheel', 'scratch', 'direct'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'ticket_sv_purchases_draw_mode_check'
       and conrelid = 'public.ticket_stored_value_purchases'::regclass
  ) then
    alter table public.ticket_stored_value_purchases
      add constraint ticket_sv_purchases_draw_mode_check
      check (draw_mode is null or draw_mode in ('member', 'store'));
  end if;

  -- 待抽購買必須連到一筆抽獎資格，且還沒有票；已抽（active）必須有票。
  if not exists (
    select 1 from pg_constraint
     where conname = 'ticket_sv_purchases_pending_shape_check'
       and conrelid = 'public.ticket_stored_value_purchases'::regclass
  ) then
    alter table public.ticket_stored_value_purchases
      add constraint ticket_sv_purchases_pending_shape_check
      check (
        (status = 'pending_draw'
          and qualification_id is not null
          and wallet_entry_id is null)
        or (status = 'active' and wallet_entry_id is not null)
        or status = 'returned'
      );
  end if;
end $$;

create unique index if not exists ticket_sv_purchases_qualification_idx
  on public.ticket_stored_value_purchases (qualification_id)
  where qualification_id is not null;

create index if not exists ticket_sv_purchases_pending_idx
  on public.ticket_stored_value_purchases (organization_id, activity_id, status);

-- ===== 2) 會員站抽：購買先發資格（不抽獎、不發票）=====
create or replace function public.ticket_stored_value_purchase_member(
  p_org uuid,
  p_activity uuid,
  p_member_key text,
  p_member_customer_id uuid,
  p_member_name text,
  p_member_phone text,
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
  v_purchase public.ticket_stored_value_purchases%rowtype;
  v_qualification_id uuid;
  v_prize jsonb;
  v_issued integer;
  v_available_slots integer := 0;
  v_pending_count integer := 0;
begin
  if p_member_key is null or char_length(trim(p_member_key)) < 1
     or char_length(p_member_key) > 120 then
    raise exception 'ticket_sv_member_invalid';
  end if;
  if p_member_customer_id is null then
    raise exception 'ticket_sv_member_not_found';
  end if;
  if p_payment_reference is null or char_length(trim(p_payment_reference)) < 1
     or char_length(p_payment_reference) > 120 then
    raise exception 'ticket_sv_reference_invalid';
  end if;
  if p_payment_method not in ('CASH','CREDIT_CARD','BANK_TRANSFER','OTHER') then
    raise exception 'ticket_sv_method_invalid';
  end if;

  -- 鎖活動列：購買、店家自動抽、會員抽獎都先鎖同一列，名額計算不互相搶。
  select * into v_activity from public.ticket_game_activities
   where id = p_activity and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_activity_not_found'; end if;

  select * into v_existing from public.ticket_stored_value_purchases
   where organization_id = p_org and payment_reference = p_payment_reference
   for update;
  if found then
    if v_existing.activity_id = p_activity
       and v_existing.member_key = p_member_key
       and v_existing.status in ('pending_draw', 'active') then
      return jsonb_build_object(
        'alreadyPurchased', true,
        'purchaseId', v_existing.id,
        'qualificationId', v_existing.qualification_id,
        'walletEntryId', v_existing.wallet_entry_id,
        'ticketName', v_existing.ticket_name,
        'payRate', v_existing.pay_rate,
        'topUpAmount', v_existing.top_up_amount,
        'bagPrice', v_existing.bag_price,
        'totalAmount', v_existing.total_amount,
        'remainingBalance', (select remaining_balance
                               from public.ticket_wallet_entries
                              where id = v_existing.wallet_entry_id),
        'gameType', coalesce(v_existing.game_type, v_activity.game_type),
        'drawMode', coalesce(v_existing.draw_mode, 'member'),
        'status', v_existing.status
      );
    end if;
    raise exception 'ticket_sv_reference_used';
  end if;

  if v_activity.status <> 'active' then
    raise exception 'ticket_sv_activity_not_active';
  end if;
  if (v_activity.starts_on is not null and current_date < v_activity.starts_on)
     or (v_activity.ends_on is not null and current_date > v_activity.ends_on) then
    raise exception 'ticket_sv_activity_out_of_date';
  end if;
  if v_activity.top_up_amount is null or v_activity.top_up_amount <= 0
     or v_activity.bag_price is null or v_activity.bag_price < 0 then
    raise exception 'ticket_sv_activity_not_stored_value';
  end if;
  if v_activity.game_type not in ('buy_bag_draw', 'wheel', 'scratch') then
    raise exception 'ticket_sv_game_not_switchable';
  end if;
  if coalesce(v_activity.draw_mode, 'member') <> 'member' then
    raise exception 'ticket_sv_draw_mode_store';
  end if;
  if jsonb_typeof(v_activity.prizes) <> 'array'
     or jsonb_array_length(v_activity.prizes) = 0 then
    raise exception 'ticket_sv_no_prizes';
  end if;

  -- 可發名額：儲值獎品庫存扣已發票；待抽購買各保留一個名額。
  for v_prize in select * from jsonb_array_elements(v_activity.prizes) loop
    if coalesce((v_prize->>'weight')::numeric, 0) > 0
       and exists (select 1 from public.ticket_definitions d
                    where d.id = (v_prize->>'ticketId')::uuid
                      and d.organization_id = p_org
                      and d.kind = 'stored_value' and d.pay_rate is not null) then
      select count(*) into v_issued from public.ticket_wallet_entries
       where organization_id = p_org and activity_id = p_activity
         and ticket_definition_id = (v_prize->>'ticketId')::uuid;
      v_available_slots := v_available_slots
        + greatest(coalesce((v_prize->>'stock')::integer, 0) - v_issued, 0);
    end if;
  end loop;
  select count(*) into v_pending_count
    from public.ticket_stored_value_purchases
   where organization_id = p_org and activity_id = p_activity
     and status = 'pending_draw';
  if v_available_slots <= v_pending_count then
    raise exception 'ticket_sv_prizes_sold_out';
  end if;

  insert into public.ticket_draw_qualifications (
    organization_id, activity_id, member_customer_id, member_phone, member_name,
    source_receipt_number, source_transaction_id, qualification_index, status
  ) values (
    p_org, p_activity, p_member_customer_id, p_member_phone, p_member_name,
    p_payment_reference, null, 1, 'pending'
  ) returning id into v_qualification_id;

  insert into public.ticket_stored_value_purchases (
    organization_id, activity_id, wallet_entry_id, qualification_id,
    member_key, member_customer_id, payment_reference,
    top_up_amount, bag_price, total_amount, payment_method,
    ticket_name, pay_rate, game_type, draw_mode, status, created_by
  ) values (
    p_org, p_activity, null, v_qualification_id,
    p_member_key, p_member_customer_id, p_payment_reference,
    v_activity.top_up_amount, v_activity.bag_price,
    v_activity.top_up_amount + v_activity.bag_price, p_payment_method,
    null, null, v_activity.game_type, 'member', 'pending_draw', p_actor
  ) returning * into v_purchase;

  return jsonb_build_object(
    'alreadyPurchased', false,
    'purchaseId', v_purchase.id,
    'qualificationId', v_qualification_id,
    'walletEntryId', null,
    'ticketName', null,
    'payRate', null,
    'topUpAmount', v_purchase.top_up_amount,
    'bagPrice', v_purchase.bag_price,
    'totalAmount', v_purchase.total_amount,
    'remainingBalance', null,
    'gameType', v_activity.game_type,
    'drawMode', 'member',
    'status', 'pending_draw'
  );
end;
$$;

-- ===== 3) 會員站抽獎：原子 claim＋選獎＋發票綁本金＋寫回購買與資格 =====
create or replace function public.ticket_stored_value_member_draw(
  p_org uuid,
  p_qualification uuid,
  p_member_customer_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_activity_id uuid;
  v_activity public.ticket_game_activities%rowtype;
  v_qualification public.ticket_draw_qualifications%rowtype;
  v_purchase public.ticket_stored_value_purchases%rowtype;
  v_prize jsonb;
  v_ticket public.ticket_definitions%rowtype;
  v_wallet_id uuid;
  v_total_weight numeric := 0;
  v_roll numeric;
  v_cursor numeric := 0;
  v_issued integer;
  v_prize_index integer;
  v_index integer;
begin
  select activity_id into v_activity_id
    from public.ticket_draw_qualifications
   where id = p_qualification and organization_id = p_org
     and member_customer_id = p_member_customer_id;
  if not found then raise exception 'ticket_sv_qualification_not_found'; end if;

  select * into v_activity from public.ticket_game_activities
   where id = v_activity_id and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_activity_not_found'; end if;

  select * into v_qualification from public.ticket_draw_qualifications
   where id = p_qualification and organization_id = p_org
     and member_customer_id = p_member_customer_id
   for update;
  if not found then raise exception 'ticket_sv_qualification_not_found'; end if;

  select * into v_purchase from public.ticket_stored_value_purchases
   where organization_id = p_org and qualification_id = p_qualification
   for update;

  -- 已抽過：只揭曉原結果（含轉盤停格位置），不重抽、不重複發票。
  if v_qualification.status = 'drawn'
     and v_qualification.won_wallet_entry_id is not null then
    v_prize_index := null;
    v_index := 0;
    for v_prize in select * from jsonb_array_elements(
      case when jsonb_typeof(v_activity.prizes) = 'array'
           then v_activity.prizes else '[]'::jsonb end
    ) loop
      if (v_prize->>'ticketId')::uuid
           = v_qualification.won_ticket_definition_id then
        v_prize_index := v_index;
      end if;
      v_index := v_index + 1;
    end loop;
    return jsonb_build_object(
      'alreadyDrawn', true,
      'wonTicketName', v_qualification.won_ticket_name,
      'wonPrizeIndex', v_prize_index,
      'wonKind', 'stored_value',
      'activityName', v_activity.name,
      'gameType', v_activity.game_type,
      'payRate', v_purchase.pay_rate,
      'topUpAmount', v_purchase.top_up_amount,
      'remainingBalance', (select remaining_balance
                             from public.ticket_wallet_entries
                            where id = v_qualification.won_wallet_entry_id)
    );
  end if;

  if v_qualification.status = 'cancelled' then
    raise exception 'ticket_sv_qualification_cancelled';
  end if;
  if v_qualification.status <> 'pending' then
    raise exception 'ticket_sv_qualification_not_pending';
  end if;
  if v_purchase.id is null or v_purchase.status <> 'pending_draw' then
    raise exception 'ticket_sv_purchase_not_found';
  end if;
  if v_activity.status <> 'active'
     or coalesce(v_activity.draw_mode, 'member') <> 'member'
     or v_activity.game_type not in ('buy_bag_draw', 'wheel', 'scratch')
     or v_activity.top_up_amount is null or v_activity.top_up_amount <= 0
     or (v_activity.starts_on is not null and current_date < v_activity.starts_on)
     or (v_activity.ends_on is not null and current_date > v_activity.ends_on) then
    raise exception 'ticket_sv_activity_not_open';
  end if;
  if jsonb_typeof(v_activity.prizes) <> 'array'
     or jsonb_array_length(v_activity.prizes) = 0 then
    raise exception 'ticket_sv_no_prizes';
  end if;

  for v_prize in select * from jsonb_array_elements(v_activity.prizes) loop
    select count(*) into v_issued from public.ticket_wallet_entries
     where organization_id = p_org and activity_id = v_activity_id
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
  v_index := 0;
  for v_prize in select * from jsonb_array_elements(v_activity.prizes) loop
    select count(*) into v_issued from public.ticket_wallet_entries
     where organization_id = p_org and activity_id = v_activity_id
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
        v_prize_index := v_index;
        exit;
      end if;
    end if;
    v_index := v_index + 1;
  end loop;
  if v_ticket.id is null then raise exception 'ticket_sv_prizes_sold_out'; end if;

  -- 本金用購買當下快照（v_purchase.top_up_amount），活動之後改級距不影響已付款客人。
  insert into public.ticket_wallet_entries (
    organization_id, member_key, ticket_definition_id, activity_id,
    status, remaining_uses, remaining_balance, payment_reference, issued_by
  ) values (
    p_org, v_purchase.member_key, v_ticket.id, v_activity_id,
    'available', v_ticket.usage_limit, v_purchase.top_up_amount,
    v_purchase.payment_reference, 'member-draw'
  ) returning id into v_wallet_id;

  update public.ticket_stored_value_purchases
     set status = 'active',
         wallet_entry_id = v_wallet_id,
         ticket_name = v_ticket.name,
         pay_rate = v_ticket.pay_rate,
         game_type = v_activity.game_type,
         drawn_at = now()
   where id = v_purchase.id and organization_id = p_org;

  update public.ticket_draw_qualifications
     set status = 'drawn',
         won_wallet_entry_id = v_wallet_id,
         won_ticket_definition_id = v_ticket.id,
         won_ticket_name = v_ticket.name,
         drawn_at = now()
   where id = p_qualification and organization_id = p_org;

  return jsonb_build_object(
    'alreadyDrawn', false,
    'wonTicketName', v_ticket.name,
    'wonPrizeIndex', v_prize_index,
    'wonKind', 'stored_value',
    'activityName', v_activity.name,
    'gameType', v_activity.game_type,
    'payRate', v_ticket.pay_rate,
    'topUpAmount', v_purchase.top_up_amount,
    'remainingBalance', v_purchase.top_up_amount
  );
end;
$$;

-- ===== 4) 店家自動抽：維持原流程，補 draw_mode 檢查與待抽名額保留 =====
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
  v_available_slots integer := 0;
  v_pending_count integer := 0;
begin
  if p_member_key is null or char_length(trim(p_member_key)) < 1
     or char_length(p_member_key) > 120 then
    raise exception 'ticket_sv_member_invalid';
  end if;
  if p_payment_reference is null or char_length(trim(p_payment_reference)) < 1
     or char_length(p_payment_reference) > 120 then
    raise exception 'ticket_sv_reference_invalid';
  end if;
  if p_payment_method not in ('CASH','CREDIT_CARD','BANK_TRANSFER','OTHER') then
    raise exception 'ticket_sv_method_invalid';
  end if;

  select * into v_activity from public.ticket_game_activities
   where id = p_activity and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_activity_not_found'; end if;

  select * into v_existing from public.ticket_stored_value_purchases
   where organization_id = p_org and payment_reference = p_payment_reference
   for update;
  if found then
    if v_existing.activity_id = p_activity
       and v_existing.member_key = p_member_key
       and v_existing.status in ('pending_draw', 'active') then
      return jsonb_build_object(
        'alreadyPurchased', true,
        'purchaseId', v_existing.id,
        'qualificationId', v_existing.qualification_id,
        'walletEntryId', v_existing.wallet_entry_id,
        'ticketName', v_existing.ticket_name,
        'payRate', v_existing.pay_rate,
        'topUpAmount', v_existing.top_up_amount,
        'bagPrice', v_existing.bag_price,
        'totalAmount', v_existing.total_amount,
        'remainingBalance', (select remaining_balance
                               from public.ticket_wallet_entries
                              where id = v_existing.wallet_entry_id),
        'gameType', coalesce(v_existing.game_type, v_activity.game_type),
        'drawMode', coalesce(v_existing.draw_mode, 'store'),
        'status', v_existing.status
      );
    end if;
    raise exception 'ticket_sv_reference_used';
  end if;

  if v_activity.status <> 'active' then
    raise exception 'ticket_sv_activity_not_active';
  end if;
  if (v_activity.starts_on is not null and current_date < v_activity.starts_on)
     or (v_activity.ends_on is not null and current_date > v_activity.ends_on) then
    raise exception 'ticket_sv_activity_out_of_date';
  end if;
  if v_activity.top_up_amount is null or v_activity.top_up_amount <= 0
     or v_activity.bag_price is null or v_activity.bag_price < 0 then
    raise exception 'ticket_sv_activity_not_stored_value';
  end if;
  -- 直接發送維持店家處理；其餘玩法依 draw_mode，member 的不能在店家先抽掉。
  if v_activity.game_type <> 'direct'
     and coalesce(v_activity.draw_mode, 'member') = 'member' then
    raise exception 'ticket_sv_draw_mode_member';
  end if;
  if jsonb_typeof(v_activity.prizes) <> 'array'
     or jsonb_array_length(v_activity.prizes) = 0 then
    raise exception 'ticket_sv_no_prizes';
  end if;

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
      v_available_slots := v_available_slots
        + (coalesce((v_prize->>'stock')::integer, 0) - v_issued);
    end if;
  end loop;
  select count(*) into v_pending_count
    from public.ticket_stored_value_purchases
   where organization_id = p_org and activity_id = p_activity
     and status = 'pending_draw';
  if v_total_weight <= 0 or v_available_slots <= v_pending_count then
    raise exception 'ticket_sv_prizes_sold_out';
  end if;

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
    top_up_amount, bag_price, total_amount, payment_method, ticket_name, pay_rate,
    game_type, draw_mode, status, created_by, drawn_at
  ) values (
    p_org, p_activity, v_wallet_id, p_member_key, p_payment_reference,
    v_activity.top_up_amount, v_activity.bag_price,
    v_activity.top_up_amount + v_activity.bag_price,
    p_payment_method, v_ticket.name, v_ticket.pay_rate,
    v_activity.game_type, 'store', 'active', p_actor, now()
  ) returning * into v_purchase;

  return jsonb_build_object(
    'alreadyPurchased', false,
    'purchaseId', v_purchase.id,
    'qualificationId', null,
    'walletEntryId', v_wallet_id,
    'ticketName', v_ticket.name,
    'payRate', v_ticket.pay_rate,
    'topUpAmount', v_activity.top_up_amount,
    'bagPrice', v_activity.bag_price,
    'totalAmount', v_activity.top_up_amount + v_activity.bag_price,
    'remainingBalance', v_activity.top_up_amount,
    'gameType', v_activity.game_type,
    'drawMode', 'store',
    'status', 'active'
  );
end;
$$;

-- ===== 5) 退回購買：待抽取消資格；已抽未用維持原規則 =====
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
  v_activity_id uuid;
  v_purchase public.ticket_stored_value_purchases%rowtype;
  v_qualification public.ticket_draw_qualifications%rowtype;
  v_wallet public.ticket_wallet_entries%rowtype;
begin
  select activity_id into v_activity_id
    from public.ticket_stored_value_purchases
   where id = p_purchase and organization_id = p_org;
  if not found then raise exception 'ticket_sv_purchase_not_found'; end if;

  perform 1 from public.ticket_game_activities
   where id = v_activity_id and organization_id = p_org
   for update;

  select * into v_purchase from public.ticket_stored_value_purchases
   where id = p_purchase and organization_id = p_org
   for update;
  if not found then raise exception 'ticket_sv_purchase_not_found'; end if;
  if v_purchase.status = 'returned' then
    return jsonb_build_object('alreadyReturned', true);
  end if;

  if v_purchase.status = 'pending_draw' then
    select * into v_qualification from public.ticket_draw_qualifications
     where id = v_purchase.qualification_id and organization_id = p_org
     for update;
    if not found or v_qualification.status <> 'pending' then
      raise exception 'ticket_sv_already_used';
    end if;
    update public.ticket_draw_qualifications
       set status = 'cancelled', cancelled_at = now()
     where id = v_qualification.id and organization_id = p_org;
    update public.ticket_stored_value_purchases
       set status = 'returned', returned_by = p_actor, returned_at = now()
     where id = v_purchase.id and organization_id = p_org;
    return jsonb_build_object(
      'alreadyReturned', false, 'totalAmount', v_purchase.total_amount
    );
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
   where id = v_purchase.id and organization_id = p_org;
  return jsonb_build_object(
    'alreadyReturned', false, 'totalAmount', v_purchase.total_amount
  );
end;
$$;

revoke all on function public.ticket_stored_value_purchase_member(
  uuid, uuid, text, uuid, text, text, text, text, text
) from public, anon, authenticated;
revoke all on function public.ticket_stored_value_member_draw(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.ticket_stored_value_purchase(
  uuid, uuid, text, text, text, text
) from public, anon, authenticated;
revoke all on function public.ticket_stored_value_purchase_return(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.ticket_stored_value_purchase_member(
  uuid, uuid, text, uuid, text, text, text, text, text
) to service_role;
grant execute on function public.ticket_stored_value_member_draw(uuid, uuid, uuid)
  to service_role;
grant execute on function public.ticket_stored_value_purchase(
  uuid, uuid, text, text, text, text
) to service_role;
grant execute on function public.ticket_stored_value_purchase_return(uuid, uuid, text)
  to service_role;

commit;

-- ===== 驗證查詢（執行後看結果）=====
-- 預期：qualification_id／member_customer_id／game_type／draw_mode／drawn_at 存在，
-- wallet_entry_id／ticket_name／pay_rate 可為空（待抽）。
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'ticket_stored_value_purchases'
  and column_name in (
    'wallet_entry_id', 'ticket_name', 'pay_rate', 'qualification_id',
    'member_customer_id', 'game_type', 'draw_mode', 'drawn_at', 'status'
  )
order by column_name;

-- 預期：四個函式都存在。
select proname
from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in (
    'ticket_stored_value_purchase',
    'ticket_stored_value_purchase_member',
    'ticket_stored_value_member_draw',
    'ticket_stored_value_purchase_return'
  )
order by proname;

-- 預期：儲值活動列出目前 game_type 與 draw_mode（member=會員站抽、store=店家自動抽）。
select id, name, status, game_type, draw_mode, top_up_amount, bag_price
from public.ticket_game_activities
where top_up_amount is not null
order by top_up_amount;
