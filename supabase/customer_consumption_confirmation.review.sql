-- ============================================================================
-- 客人消費確認（2026-12-16）— Booking 專用
-- 專案：Booking Supabase the-enjoye-beauty-os-production（knccefcxncglgpmvgqlp）
--       ★ 不要跑在 Finance（the-enjoye-beauty-os）★
-- 狀態：尚未執行。程式 fail-closed：此 SQL 未跑、或後台 env
--       BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED 未設為 1 之前，結帳照常完成、
--       不產生確認紀錄，後台「客人消費確認」顯示尚未啟用（不顯示假資料）。
-- 執行方式：一次一支。先跑第 0 段唯讀驗證截圖確認，再跑第 1 段，
--           最後跑第 2 段驗證。Rollback 見檔尾（註解，勿直接整支跑）。
--
-- 作用（additive only，只新增，不改既有表/交易/餘額/帳本）：
--   customer_consumption_confirmations：結帳完成後一筆待客人確認紀錄
--     （明細快照 detail jsonb：課程/美容師/金額/付款/扣堂/儲值；
--      狀態 PENDING 未確認 / CONFIRMED 已確認 / ISSUE 有問題；
--      unique source_transaction_id 防重複產生）。
--   customer_consumption_confirmation_history：確認/有問題/主管重開歷史。
--   會員站 RPC（只給 service_role，會員站伺服器先驗客人身分再呼叫）：
--     customer_list_consumption_confirmations(p_customer_app_id, p_limit)
--     customer_respond_consumption_confirmation(p_id, p_customer_app_id,
--                                               p_response, p_note)
-- 權限：anon/authenticated 無表權限；讀寫走後台/會員站伺服器 route
--       （先驗角色/客人）+ service_role。月底績效只算 CONFIRMED 是程式規則。
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 第 0 段：唯讀驗證（只 SELECT，不改資料）
-- 預期：transactions / checkout_drafts / appointments / customers /
--       organizations / locations 都存在；兩張新表尚不存在（null 正常）；
--       transactions 有 checkout_draft_id / appointment_id / package_redemption。
-- 任一不符就先停，不要跑第 1 段。
-- ----------------------------------------------------------------------------
select
  to_regclass('public.transactions') as transactions_table,
  to_regclass('public.checkout_drafts') as checkout_drafts_table,
  to_regclass('public.appointments') as appointments_table,
  to_regclass('public.customers') as customers_table,
  to_regclass('public.organizations') as organizations_table,
  to_regclass('public.locations') as locations_table,
  to_regclass('public.customer_consumption_confirmations') as confirmations_table,
  to_regclass('public.customer_consumption_confirmation_history') as history_table;

select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'transactions'
  and column_name in (
    'id', 'organization_id', 'location_id', 'customer_id',
    'checkout_draft_id', 'appointment_id', 'transaction_number', 'status',
    'total_minor', 'created_by_staff_id', 'completed_at', 'package_redemption'
  )
order by column_name;

select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'appointments' and column_name in
      ('id', 'app_id', 'staff_id', 'staff_name_snapshot'))
    or (table_name = 'customers' and column_name in
      ('id', 'app_id', 'full_name', 'organization_id'))
  )
order by table_name, column_name;


-- ----------------------------------------------------------------------------
-- 第 1 段：建表 + 索引 + RLS + grant + 會員站 RPC（確認第 0 段後整段執行）
-- ----------------------------------------------------------------------------
begin;

do $$
begin
  if to_regclass('public.transactions') is null
     or to_regclass('public.customers') is null then
    raise exception 'transactions/customers 不存在：請確認跑在 Booking 專案，不要跑在 Finance';
  end if;
end $$;

create table if not exists public.customer_consumption_confirmations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  location_id uuid not null,
  customer_id uuid not null,
  customer_app_id text not null default '',
  source_transaction_id uuid not null unique,
  checkout_draft_id uuid,
  appointment_id uuid,
  status text not null default 'PENDING'
    check (status in ('PENDING', 'CONFIRMED', 'ISSUE')),
  detail jsonb not null default '{}'::jsonb,
  issue_note text,
  completed_at timestamptz not null,
  responded_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists customer_consumption_confirmations_scope_idx
  on public.customer_consumption_confirmations
     (organization_id, location_id, completed_at desc);
create index if not exists customer_consumption_confirmations_customer_idx
  on public.customer_consumption_confirmations
     (customer_app_id, status, completed_at desc);

create table if not exists public.customer_consumption_confirmation_history (
  id uuid primary key default gen_random_uuid(),
  confirmation_id uuid not null
    references public.customer_consumption_confirmations (id),
  organization_id uuid not null,
  location_id uuid not null,
  action text not null check (action in ('CONFIRMED', 'ISSUE', 'REOPENED')),
  actor_type text not null check (actor_type in ('CUSTOMER', 'STAFF')),
  actor_id text not null default '',
  note text,
  created_at timestamptz not null default now()
);

create index if not exists customer_consumption_confirmation_history_idx
  on public.customer_consumption_confirmation_history (confirmation_id, created_at);

alter table public.customer_consumption_confirmations enable row level security;
alter table public.customer_consumption_confirmation_history enable row level security;

revoke all on public.customer_consumption_confirmations from public, anon, authenticated;
revoke all on public.customer_consumption_confirmation_history from public, anon, authenticated;
revoke all on public.customer_consumption_confirmations from service_role;
revoke all on public.customer_consumption_confirmation_history from service_role;
grant select, insert, update on public.customer_consumption_confirmations to service_role;
grant select, insert on public.customer_consumption_confirmation_history to service_role;

-- 會員站：列出客人自己的確認紀錄（待確認優先，新的在前）。
create or replace function public.customer_list_consumption_confirmations(
  p_customer_app_id text,
  p_limit integer default 50
)
returns table (
  id uuid,
  status text,
  detail jsonb,
  issue_note text,
  completed_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select c.id, c.status, c.detail, c.issue_note,
         c.completed_at, c.confirmed_at, c.created_at
  from public.customer_consumption_confirmations c
  join public.transactions t on t.id = c.source_transaction_id
  where c.customer_app_id = p_customer_app_id
    and p_customer_app_id <> ''
    and t.status = 'COMPLETED'
  order by (c.status = 'PENDING') desc, c.completed_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- 會員站：客人回覆。PENDING -> CONFIRMED / ISSUE；同答案重送冪等；
-- 已確認後不能改成有問題（要主管在後台重開），別人紀錄一律拒絕。
create or replace function public.customer_respond_consumption_confirmation(
  p_id uuid,
  p_customer_app_id text,
  p_response text,
  p_note text default null
)
returns table (id uuid, status text, confirmed_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.customer_consumption_confirmations%rowtype;
begin
  if p_response not in ('CONFIRMED', 'ISSUE') then
    raise exception 'CONFIRMATION_RESPONSE_INVALID';
  end if;
  select * into v_row
  from public.customer_consumption_confirmations c
  where c.id = p_id and c.customer_app_id = p_customer_app_id
    and p_customer_app_id <> ''
  for update;
  if not found then
    raise exception 'CONFIRMATION_NOT_FOUND';
  end if;
  if v_row.status = p_response then
    return query select v_row.id, v_row.status, v_row.confirmed_at;
    return;
  end if;
  if v_row.status <> 'PENDING' then
    raise exception 'CONFIRMATION_ALREADY_ANSWERED';
  end if;
  update public.customer_consumption_confirmations c
  set status = p_response,
      issue_note = case when p_response = 'ISSUE'
                        then nullif(left(coalesce(p_note, ''), 500), '')
                        else null end,
      responded_at = now(),
      confirmed_at = case when p_response = 'CONFIRMED' then now() else null end,
      updated_at = now()
  where c.id = v_row.id
  returning c.id, c.status, c.confirmed_at
  into v_row.id, v_row.status, v_row.confirmed_at;
  insert into public.customer_consumption_confirmation_history
    (confirmation_id, organization_id, location_id, action, actor_type, actor_id, note)
  values
    (v_row.id, v_row.organization_id, v_row.location_id, p_response,
     'CUSTOMER', p_customer_app_id,
     case when p_response = 'ISSUE'
          then nullif(left(coalesce(p_note, ''), 500), '') else null end);
  return query select v_row.id, v_row.status, v_row.confirmed_at;
end $$;

revoke all on function public.customer_list_consumption_confirmations(text, integer)
  from public, anon, authenticated;
revoke all on function public.customer_respond_consumption_confirmation(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.customer_list_consumption_confirmations(text, integer)
  to service_role;
grant execute on function public.customer_respond_consumption_confirmation(uuid, text, text, text)
  to service_role;

commit;


-- ----------------------------------------------------------------------------
-- 第 2 段：驗證（只 SELECT）
-- 預期：兩張表存在、RLS 開啟、service_role 只有 select/insert/update（歷史表
-- select/insert）、anon/authenticated 無權限、兩個 RPC 只給 service_role、
-- 目前 0 筆（還沒開啟產生前正常）。
-- ----------------------------------------------------------------------------
select
  to_regclass('public.customer_consumption_confirmations') as confirmations_table,
  to_regclass('public.customer_consumption_confirmation_history') as history_table,
  (select count(*) from public.customer_consumption_confirmations) as confirmation_rows;

select relname, relrowsecurity
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in (
    'customer_consumption_confirmations',
    'customer_consumption_confirmation_history'
  );

select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in (
    'customer_consumption_confirmations',
    'customer_consumption_confirmation_history'
  )
  and grantee in ('anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;

select proname, pg_get_function_identity_arguments(oid) as args,
       has_function_privilege('service_role', oid, 'execute') as service_role_execute,
       has_function_privilege('authenticated', oid, 'execute') as authenticated_execute
from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in (
    'customer_list_consumption_confirmations',
    'customer_respond_consumption_confirmation'
  )
order by proname;

-- ----------------------------------------------------------------------------
-- Rollback（需要還原時才跑，不要跟上面一起跑；會刪確認紀錄與歷史，
-- 不影響交易/餘額/帳本。先關 env BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED。）
-- begin;
-- drop function if exists public.customer_respond_consumption_confirmation(uuid, text, text, text);
-- drop function if exists public.customer_list_consumption_confirmations(text, integer);
-- drop table if exists public.customer_consumption_confirmation_history;
-- drop table if exists public.customer_consumption_confirmations;
-- commit;
-- ----------------------------------------------------------------------------
