-- ============================================================================
-- LINE AI 客服（後台設定 + 對話紀錄）
-- 執行專案：Booking（the-enjoye-beauty-os-production）Supabase SQL Editor
-- 不要在 Finance 專案執行。一次一支，執行後看最後的驗證查詢結果。
--
-- 安全設計（fail-closed）：
-- * enabled 預設 false：SQL 跑完 AI 也不會回覆客人，要到後台「LINE AI 客服」
--   開啟開關並儲存才生效；另外還需要 Vercel 環境變數 ANTHROPIC_API_KEY。
-- * 兩張表都開 RLS 且不給 anon / authenticated 任何 policy：
--   只有後端 service_role（繞過 RLS）讀寫，瀏覽器與客人端讀不到。
-- * 對話紀錄只存 LINE user id 的 hash 與 hint，不存原始 user id。
-- * 本 SQL 只新增兩張表，不修改既有資料表、不影響預約／綁定／推播。
-- ============================================================================

begin;

create table if not exists public.line_ai_customer_service_settings (
  organization_id text primary key,
  enabled boolean not null default false,
  service_start_time time not null default '10:00',
  service_end_time time not null default '20:30',
  answer_courses boolean not null default true,
  answer_store_info boolean not null default true,
  answer_availability boolean not null default true,
  handoff_on_booking boolean not null default true,
  store_address text not null default '',
  store_hours_text text not null default '',
  store_phone text not null default '',
  tone_examples text not null default '',
  extra_handoff_keywords text not null default '',
  updated_by_staff_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint line_ai_settings_org_format check (organization_id like 'org-%'),
  constraint line_ai_settings_text_lengths check (
    char_length(store_address) <= 300
    and char_length(store_hours_text) <= 300
    and char_length(store_phone) <= 60
    and char_length(tone_examples) <= 2000
    and char_length(extra_handoff_keywords) <= 1000
  )
);

create table if not exists public.line_ai_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null,
  line_user_id_hash text not null,
  line_user_id_hint text,
  category text not null check (category in (
    'course_price', 'store_info', 'booking', 'complaint', 'refund',
    'body_condition', 'discount', 'non_text', 'unknown'
  )),
  outcome text not null check (outcome in (
    'AI_REPLIED', 'HANDOFF', 'REPLY_FAILED',
    'SKIPPED_DISABLED', 'SKIPPED_STAFF', 'SKIPPED_OUTSIDE_HOURS'
  )),
  customer_text text not null,
  reply_text text,
  handoff_reason text,
  manager_notified boolean not null default false,
  manager_notify_detail text,
  model text,
  created_at timestamptz not null default now(),
  constraint line_ai_conversations_org_format check (organization_id like 'org-%')
);

create index if not exists line_ai_conversations_org_created_idx
  on public.line_ai_conversations (organization_id, created_at desc);
create index if not exists line_ai_conversations_user_created_idx
  on public.line_ai_conversations (organization_id, line_user_id_hash, created_at desc);

alter table public.line_ai_customer_service_settings enable row level security;
alter table public.line_ai_conversations enable row level security;

-- No policies for anon/authenticated on purpose (fail-closed).
-- service_role bypasses RLS; grant explicitly so PostgREST service calls work
-- even if default privileges differ in this project.
grant select, insert, update on public.line_ai_customer_service_settings to service_role;
grant select, insert on public.line_ai_conversations to service_role;
revoke all on public.line_ai_customer_service_settings from anon, authenticated;
revoke all on public.line_ai_conversations from anon, authenticated;

commit;

-- ============================================================================
-- 驗證查詢（執行後把結果截圖回報）：
-- 1) 兩張表存在、RLS 已開啟（rls_enabled 應為 true）
-- 2) settings 目前筆數（尚未到後台儲存前應為 0，這是正常、代表 AI 未開啟）
-- ============================================================================
select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('line_ai_customer_service_settings', 'line_ai_conversations')
order by c.relname;

select count(*) as settings_rows, coalesce(bool_or(enabled), false) as any_org_enabled
from public.line_ai_customer_service_settings;

-- ============================================================================
-- Rollback（如需移除，確認後另外執行，不要跟上面一起跑）：
--   drop table if exists public.line_ai_conversations;
--   drop table if exists public.line_ai_customer_service_settings;
-- 移除後後台「LINE AI 客服」會顯示資料表尚未就緒，webhook 回到原本行為。
-- ============================================================================
