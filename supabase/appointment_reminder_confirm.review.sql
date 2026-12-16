-- ============================================================================
-- 預約提醒「方便前來嗎？是／否」— Booking 專案專用 review SQL
-- 專案：Booking Supabase（knccefcxncglgpmvgqlp）★ 不要跑在 Finance ★
-- 狀態：尚未執行。程式已 fail-closed：此 SQL 未跑之前，提醒推播 enqueue
--       會因 kind check 失敗而不發送，客人點按鈕也會回「無法記錄」，
--       不會假裝成功。預覽模式與既有開關不變，跑完 SQL 也不會自動開啟
--       正式發送（還需要 env 開關 + 後台啟用預約提醒，見 PR 說明）。
-- 執行方式：一次一支。先跑第 0 段唯讀驗證截圖確認，再跑第 1 段，
--           最後跑第 2 段驗證。Rollback 見檔尾（註解，勿直接整支跑）。
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 第 0 段：唯讀驗證（只 SELECT，不改資料）
-- 預期：appointments / booking_line_notifications / line_customer_bindings
--       都存在；kind check 目前只有四種；回覆表尚不存在（responses_table
--       為 null 正常）；verified 綁定筆數 > 0 才有客人收得到提醒。
-- ----------------------------------------------------------------------------
select
  to_regclass('public.appointments') as appointments_table,
  to_regclass('public.booking_line_notifications') as notifications_table,
  to_regclass('public.line_customer_bindings') as bindings_table,
  to_regclass('public.appointment_reminder_responses') as responses_table;

select pg_get_constraintdef(oid) as kind_check
from pg_constraint
where conrelid = 'public.booking_line_notifications'::regclass
  and conname = 'booking_line_notifications_kind_check';

select count(*) as verified_active_bindings
from public.line_customer_bindings
where verified is true and status = 'active' and confirmed_at is not null;

select kind, status, count(*) as rows
from public.booking_line_notifications
group by kind, status
order by kind, status;

-- ----------------------------------------------------------------------------
-- 第 1 段：建立回覆紀錄表 + 原子記錄 RPC + outbox kind 擴充
-- ----------------------------------------------------------------------------
begin;

-- 客人是／否回覆：一筆預約只記第一次（unique appointment_id 防重複點）。
create table if not exists public.appointment_reminder_responses (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null check (organization_id like 'org-%'),
  appointment_id uuid not null references public.appointments (id),
  customer_id text not null,
  response text not null check (response in ('CONFIRMED', 'RESCHEDULE_REQUESTED')),
  line_user_id_hash text not null check (line_user_id_hash ~ '^[0-9a-f]{64}$'),
  responded_at timestamptz not null default now(),
  unique (appointment_id)
);

create index if not exists appointment_reminder_responses_org_idx
  on public.appointment_reminder_responses (organization_id, responded_at desc);

alter table public.appointment_reminder_responses enable row level security;
revoke all on public.appointment_reminder_responses from public, anon, authenticated;
grant select, insert on public.appointment_reminder_responses to service_role;

-- 原子記錄：insert on conflict do nothing，衝突時回傳第一次的答案，
-- 客人重複點／先點是再點否都不會覆寫，也不會重複通知主管。
create or replace function public.record_appointment_reminder_response(
  p_organization_id text,
  p_appointment_id uuid,
  p_customer_id text,
  p_response text,
  p_line_user_id_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted public.appointment_reminder_responses%rowtype;
  v_existing public.appointment_reminder_responses%rowtype;
begin
  if p_response not in ('CONFIRMED', 'RESCHEDULE_REQUESTED') then
    return jsonb_build_object('outcome', 'INVALID_RESPONSE');
  end if;
  insert into public.appointment_reminder_responses
    (organization_id, appointment_id, customer_id, response, line_user_id_hash)
  values
    (p_organization_id, p_appointment_id, p_customer_id, p_response, p_line_user_id_hash)
  on conflict (appointment_id) do nothing
  returning * into v_inserted;
  if v_inserted.id is not null then
    return jsonb_build_object(
      'outcome', 'RECORDED',
      'response', v_inserted.response,
      'responded_at', v_inserted.responded_at
    );
  end if;
  select * into v_existing
  from public.appointment_reminder_responses
  where appointment_id = p_appointment_id;
  return jsonb_build_object(
    'outcome', 'ALREADY_RESPONDED',
    'response', v_existing.response,
    'responded_at', v_existing.responded_at
  );
end;
$$;

revoke all on function public.record_appointment_reminder_response(text, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_appointment_reminder_response(text, uuid, text, text, text)
  to service_role;

-- outbox kind 擴充：顧客提醒（前1天上午／前3小時各一筆，unique 防重送）
-- + 主管需改期通知。recipient_staff_id 對顧客 kind 放 customers.id。
alter table public.booking_line_notifications
  drop constraint if exists booking_line_notifications_kind_check;
alter table public.booking_line_notifications
  add constraint booking_line_notifications_kind_check
  check (kind in (
    'STAFF_APPROVED', 'MANAGER_OVERDUE', 'MANAGER_NEW', 'CUSTOMER_REJECTED',
    'CUSTOMER_REMINDER_DAY_BEFORE', 'CUSTOMER_REMINDER_HOURS_BEFORE_3',
    'MANAGER_RESCHEDULE'
  ));

commit;

-- ----------------------------------------------------------------------------
-- 第 2 段：驗證（只 SELECT）
-- 預期：responses_table 有值；kind check 含七種；RPC 存在且只有
--       service_role 可執行；回覆表 0 筆正常。
-- ----------------------------------------------------------------------------
select to_regclass('public.appointment_reminder_responses') as responses_table;

select pg_get_constraintdef(oid) as kind_check
from pg_constraint
where conrelid = 'public.booking_line_notifications'::regclass
  and conname = 'booking_line_notifications_kind_check';

select
  p.proname,
  has_function_privilege('service_role', p.oid, 'execute') as service_role_can_execute,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'record_appointment_reminder_response';

select response, count(*) as rows
from public.appointment_reminder_responses
group by response;

-- ----------------------------------------------------------------------------
-- Rollback（需要時才手動執行，不要整支檔案一起跑）
-- 先關 env 開關（BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN）停止發送，
-- 再執行下列；kind check 還原前必須先刪除新 kind 的 outbox 紀錄。
-- ----------------------------------------------------------------------------
-- begin;
-- drop function if exists public.record_appointment_reminder_response(text, uuid, text, text, text);
-- drop table if exists public.appointment_reminder_responses;
-- delete from public.booking_line_notifications
-- where kind in ('CUSTOMER_REMINDER_DAY_BEFORE',
--                'CUSTOMER_REMINDER_HOURS_BEFORE_3', 'MANAGER_RESCHEDULE');
-- alter table public.booking_line_notifications
--   drop constraint if exists booking_line_notifications_kind_check;
-- alter table public.booking_line_notifications
--   add constraint booking_line_notifications_kind_check
--   check (kind in ('STAFF_APPROVED', 'MANAGER_OVERDUE',
--                   'MANAGER_NEW', 'CUSTOMER_REJECTED'));
-- commit;
