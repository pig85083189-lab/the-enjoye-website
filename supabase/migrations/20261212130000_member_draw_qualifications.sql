-- 會員站抽獎資格（2026-12-12）
-- 執行位置：Finance（the-enjoye-beauty-os）SQL Editor。不要在 Booking 執行。
-- 用途：店家結帳買福袋，會員站自己抽。
--   1) ticket_game_activities 新增 draw_mode：member=會員站自己抽（預設）/ store=店家結帳自動抽。
--      既有活動套用後預設 member；想維持結帳自動抽的活動，執行後到活動設計改選「店家結帳自動抽」。
--      直接發送與儲值票購買抽獎不受影響。
--   2) 新表 ticket_draw_qualifications：買 N 袋發 N 筆資格，會員站抽獎寫回同一表。
-- 冪等：可重複執行，不會重複建表或清掉資料。

alter table public.ticket_game_activities
  add column if not exists draw_mode text not null default 'member';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'ticket_game_activities_draw_mode_check'
      and conrelid = 'public.ticket_game_activities'::regclass
  ) then
    alter table public.ticket_game_activities
      add constraint ticket_game_activities_draw_mode_check
      check (draw_mode in ('member', 'store'));
  end if;
end $$;

create table if not exists public.ticket_draw_qualifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  activity_id uuid not null,
  member_customer_id uuid,
  member_phone text,
  member_name text,
  source_receipt_number text not null,
  source_transaction_id text,
  qualification_index integer not null default 1,
  status text not null default 'pending' check (status in ('pending', 'drawn', 'cancelled')),
  won_wallet_entry_id uuid,
  won_ticket_definition_id uuid,
  won_ticket_name text,
  created_at timestamptz default now(),
  drawn_at timestamptz,
  cancelled_at timestamptz,
  unique (organization_id, source_receipt_number, activity_id, qualification_index)
);

-- RLS 開啟、不建 policy：只有 service_role（後台 API）能讀寫。
alter table public.ticket_draw_qualifications enable row level security;

create index if not exists ticket_draw_qualifications_org_member_idx
  on public.ticket_draw_qualifications (organization_id, member_customer_id, status);
create index if not exists ticket_draw_qualifications_org_receipt_idx
  on public.ticket_draw_qualifications (organization_id, source_receipt_number);
create index if not exists ticket_draw_qualifications_org_created_idx
  on public.ticket_draw_qualifications (organization_id, created_at desc);

-- ===== 驗證查詢（執行後看結果）=====
-- 預期：draw_mode 欄位存在、預設 'member'；資格表存在、RLS 開啟、policy 數 0。
select column_name, data_type, column_default, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'ticket_game_activities' and column_name = 'draw_mode';

select relname, relrowsecurity as rls_enabled
from pg_class where oid = 'public.ticket_draw_qualifications'::regclass;

select count(*) as policy_count
from pg_policies
where schemaname = 'public' and tablename = 'ticket_draw_qualifications';

-- 預期：每個活動一列，draw_mode 為 member 或 store。
select id, name, status, draw_mode, designated_product_id
from public.ticket_game_activities
order by updated_at desc
limit 20;
