-- ============================================================================
-- LINE 四項自動通知正式發送端（生日／節慶／滿意度／優惠券到期）— Booking 專用
-- 專案：Booking Supabase the-enjoye-beauty-os-production（knccefcxncglgpmvgqlp）
--       ★ 不要跑在 Finance（the-enjoye-beauty-os）★
-- 狀態：尚未執行。程式已 fail-closed：此 SQL 未跑之前，發送端 enqueue 會失敗
--       而不發送；跑完 SQL 也不會自動發送，還需要 env 開關
--       （BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN=1 + _ORG）與後台各項開關開啟，
--       且範本需先填好。優惠券到期日來自 Finance 票券，無到期日不發。
-- 執行方式：一次一支。先跑第 0 段唯讀驗證截圖確認，再跑第 1 段，
--           最後跑第 2 段驗證。Rollback 見檔尾（註解，勿直接整支跑）。
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 第 0 段：唯讀驗證（只 SELECT，不改資料）
-- 預期：rules / bindings / customers / treatments 都存在；兩張新表尚不存在
--       （deliveries_table / holiday_dates_table 為 null 正常）；
--       verified 綁定 > 0 才有客人收得到；四項規則開關如預期。
-- ----------------------------------------------------------------------------
select
  to_regclass('public.line_automation_rules') as rules_table,
  to_regclass('public.line_customer_bindings') as bindings_table,
  to_regclass('public.customers') as customers_table,
  to_regclass('public.treatments') as treatments_table,
  to_regclass('public.line_automation_deliveries') as deliveries_table,
  to_regclass('public.line_holiday_dates') as holiday_dates_table;

select organization_id, automation_type, enabled, timing_config,
       length(message_template) as template_chars
from public.line_automation_rules
where automation_type in (
  'birthday_greeting', 'holiday_greeting',
  'satisfaction_survey', 'coupon_expiry'
)
order by organization_id, automation_type;

select count(*) as verified_active_bindings
from public.line_customer_bindings
where verified is true and status = 'active' and confirmed_at is not null;

-- 顧客／療程欄位確認（發送端依賴 full_name/birthday/status 與
-- treatments.completed_at/status；缺欄位時不要跑第 1 段，先回報）
select table_name, column_name
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'customers' and column_name in
      ('id','app_id','organization_id','full_name','birthday','status'))
    or (table_name = 'treatments' and column_name in
      ('id','organization_id','customer_id','completed_at','status'))
    or (table_name = 'organizations' and column_name in ('id','app_id','name'))
  )
order by table_name, column_name;

-- ----------------------------------------------------------------------------
-- 第 1 段：建立 outbox（防重複發送）+ 節日日期表（含種子日期）
-- ----------------------------------------------------------------------------
begin;

-- 發送紀錄 outbox：一筆 dedupe_key 只發一次（unique 防 cron 重掃/併發重送）。
-- dedupe_key 含事件識別（生日日期/節日日期/療程 id/票券 id+到期日），
-- 跨年生日、不同節日不會互相擋住。
create table if not exists public.line_automation_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null check (organization_id like 'org-%'),
  automation_type text not null check (automation_type in (
    'birthday_greeting', 'holiday_greeting',
    'satisfaction_survey', 'coupon_expiry'
  )),
  timing_id text not null,
  dedupe_key text not null,
  customer_id text not null,
  message_text text not null default '',
  request_id text not null,
  status text not null default 'QUEUED' check (status in (
    'QUEUED', 'SENDING', 'ACCEPTED', 'FAILED', 'SEND_CLOSED', 'UNBOUND'
  )),
  attempts integer not null default 0,
  last_error text,
  http_status integer,
  line_request_id text,
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, automation_type, dedupe_key)
);

create index if not exists line_automation_deliveries_org_idx
  on public.line_automation_deliveries (organization_id, created_at desc);

alter table public.line_automation_deliveries enable row level security;
revoke all on public.line_automation_deliveries from public, anon, authenticated;
grant select, insert, update on public.line_automation_deliveries to service_role;

-- 節日日期表：農曆節日逐年不同，日期在此維護、不寫死在程式。
-- organization_id 為 null = 平台預設日期（所有店共用）；
-- 店家可加自己的列覆寫同日日期。缺日期 = 該年不發（fail-closed）。
-- 之後每年只要在這裡補新一年的列（或跑更新 SQL），不用改程式。
create table if not exists public.line_holiday_dates (
  id uuid primary key default gen_random_uuid(),
  organization_id text check (
    organization_id is null or organization_id like 'org-%'
  ),
  holiday_id text not null check (
    holiday_id in ('cny', 'mid_autumn', 'christmas')
  ),
  occurs_on date not null,
  label text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 同一店（或平台）同一節日同一年只能有一列；null 組織用 coalesce 參與唯一性。
create unique index if not exists line_holiday_dates_unique_idx
  on public.line_holiday_dates (
    coalesce(organization_id, ''),
    holiday_id,
    (extract(year from occurs_on))
  );

create index if not exists line_holiday_dates_occurs_idx
  on public.line_holiday_dates (occurs_on);

alter table public.line_holiday_dates enable row level security;
revoke all on public.line_holiday_dates from public, anon, authenticated;
grant select, insert, update, delete on public.line_holiday_dates to service_role;

-- 種子日期（平台預設）：春節/中秋為農曆換算日期，已查證
-- （春節 2027-02-06、2028-01-26、2029-02-13、2030-02-03；
--   中秋 2027-09-15、2028-10-03、2029-09-22、2030-09-12），
-- 聖誕固定 12-25。2030 之後缺列 = 不發，請逐年補列。
insert into public.line_holiday_dates (organization_id, holiday_id, occurs_on, label)
values
  (null, 'cny', date '2027-02-06', '春節'),
  (null, 'cny', date '2028-01-26', '春節'),
  (null, 'cny', date '2029-02-13', '春節'),
  (null, 'cny', date '2030-02-03', '春節'),
  (null, 'mid_autumn', date '2027-09-15', '中秋節'),
  (null, 'mid_autumn', date '2028-10-03', '中秋節'),
  (null, 'mid_autumn', date '2029-09-22', '中秋節'),
  (null, 'mid_autumn', date '2030-09-12', '中秋節'),
  (null, 'christmas', date '2026-12-25', '聖誕節'),
  (null, 'christmas', date '2027-12-25', '聖誕節'),
  (null, 'christmas', date '2028-12-25', '聖誕節'),
  (null, 'christmas', date '2029-12-25', '聖誕節'),
  (null, 'christmas', date '2030-12-25', '聖誕節')
on conflict do nothing;

commit;

-- ----------------------------------------------------------------------------
-- 第 2 段：驗證（只 SELECT）
-- 預期：兩張新表存在；節日種子 13 列（春節4/中秋4/聖誕5）；
--       outbox 0 筆正常；service_role 有權限、authenticated/anon 沒有。
-- ----------------------------------------------------------------------------
select
  to_regclass('public.line_automation_deliveries') as deliveries_table,
  to_regclass('public.line_holiday_dates') as holiday_dates_table;

select holiday_id, occurs_on, label, organization_id
from public.line_holiday_dates
order by occurs_on, holiday_id;

select automation_type, status, count(*) as rows
from public.line_automation_deliveries
group by automation_type, status
order by automation_type, status;

select
  has_table_privilege('service_role', 'public.line_automation_deliveries', 'insert')
    as service_role_can_insert_deliveries,
  has_table_privilege('authenticated', 'public.line_automation_deliveries', 'select')
    as authenticated_can_read_deliveries,
  has_table_privilege('service_role', 'public.line_holiday_dates', 'select')
    as service_role_can_read_holidays,
  has_table_privilege('anon', 'public.line_holiday_dates', 'select')
    as anon_can_read_holidays;

-- ----------------------------------------------------------------------------
-- Rollback（需要時才手動執行，不要整支檔案一起跑）
-- 先關 env 開關（BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN）停止發送，再執行下列。
-- 注意：刪 outbox 會失去防重複紀錄，重新啟用前同一事件可能重發。
-- ----------------------------------------------------------------------------
-- begin;
-- drop table if exists public.line_automation_deliveries;
-- drop table if exists public.line_holiday_dates;
-- commit;
