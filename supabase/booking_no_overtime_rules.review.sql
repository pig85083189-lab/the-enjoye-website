-- 預約規則反轉：預設加班開放 + 不加班標記（2026-12-14）
--
-- 執行位置：Booking 資料庫（knccefcxncglgpmvgqlp，the-enjoye-beauty-os-production）
--   不是 Finance。先確認 SQL Editor 左上角專案是 Booking，再整支執行，不要只跑一半。
--   一次只跑這一支。失敗時不要改跑其中一段，把錯誤訊息貼回來；
--   若 SQL Editor 顯示 current transaction is aborted，先單獨執行 rollback; 再重跑整支。
--
-- 新規則（後台、會員站、Booking RPC 共用同一真相）：
--   1. 上班日 10:00–20:30 預設開放預約（含正常下班後加班），不用員工另外開放。
--      班表開始晚於 10:00 時仍以班表開始為準；班表早於 10:00 也不提早接客。
--   2. 員工不加班才標記「不加班」：課程 + 30 分鐘緩衝要在正常下班時間（cutoff）
--      前結束，晚間關閉。班表已到 20:30 之後時 cutoff 為 null，標記不縮短正常班
--      （最後接客仍 19:00、課程+緩衝 20:30 前結束），UI 會明說。
--   3. 休假日（排休/核准休假/legacy 休假）與非上班日整天不可預約，也不能加班：
--      舊 staff_overtime_create_v1 改為直接拒絕，舊加班窗 helper 永遠回 false，
--      未來已開放的舊加班窗在本檔一併取消（id 備份，可回滾還原）。
--   4. 最後接客 19:00：預約最晚 19:00 開始；課程 + 30 分鐘緩衝須在 20:30 前結束。
--   5. 每筆預約後 30 分鐘緩衝/諮詢：60 分鐘課程 10:00 開始，下一位最早 11:30；
--      新預約不可侵入既有預約緩衝，自身緩衝也不可撞下一筆或休息時段。
--      既有預約資料不改；已有預約（含緩衝）落在晚間關閉段時不能標記不加班。
--
-- 本檔做什麼（一個 transaction，錨點不符整支 rollback，不會半套）：
--   1. 新表 booking_staff_no_overtime_days + staff_no_overtime_create_v1 /
--      staff_no_overtime_cancel_v1（標記/取消不加班，含休假日拒絕與晚間預約擋下）。
--   2. 共用驗證 booking_rules_assert_v1（10:00 / 19:00 / 20:30 / 緩衝 / 休假 /
--      不加班 / 休息），錯誤代碼：BOOKING_BEFORE_OPEN、BOOKING_AFTER_LAST_START、
--      BOOKING_END_AFTER_CLOSE、BOOKING_NO_OVERTIME、BOOKING_BUFFER_CONFLICT、
--      STAFF_DAY_OFF_OR_LEAVE、STAFF_BREAK_OR_LEAVE、WORKING_HOURS_AMBIGUOUS。
--   3. Patch 四支送出 RPC，在 insert into appointments 前呼叫 assert，
--      並移除舊加班窗對休假/班表的放行：
--        member_booking_submit_addons_v1、member_booking_submit_services_v1、
--        booking_internal.create_member_booking_draft（單課程無加購）、
--        staff_booking_submit_services_v1（後台多課程）。
--      修改前原始定義備份到 booking_rules_backup_20261214（只備份第一次）。
--   4. staff_overtime_create_v1 改為拒絕（OVERTIME_DEPRECATED）；
--      booking_staff_overtime_covers_submit_v1 永遠回 false；
--      未來 active 舊加班窗取消（id 備份到 booking_rules_cancelled_overtime_20261214）。
--
-- 執行順序（重要）：本檔與後台新版、會員站新版要一起上。先跑本檔再部署兩站，
--   或同一個維護時段內完成；只跑 SQL 未部署會員站時，客人端顯示仍是舊加班窗，
--   但送出會依新規則驗證（顯示與送出不一致）。只部署後台未跑 SQL 時，
--   不加班標記會顯示尚未啟用、無法標記，晚間依預設開放（不會假裝已標記）。
-- 可重跑：已 patch 的 RPC 會偵測並跳過；備份只寫第一次；取消舊加班窗重跑無副作用。

begin;

-- ── 前置檢查 ─────────────────────────────────────────────────────────────
do $preflight$
declare
  v_name text;
  v_count integer;
begin
  if to_regclass('public.booking_staff_overtime_slots') is null
     or to_regclass('public.booking_staff_working_hours') is null
     or to_regclass('public.booking_staff_breaks') is null
     or to_regclass('public.booking_staff_time_off') is null
     or to_regclass('public.staff_leave_requests') is null
     or to_regclass('public.appointments') is null then
    raise exception 'PREFLIGHT_TABLE_MISSING: Booking 必要資料表不存在，請確認在 Booking 專案執行整支';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'organizations' and column_name = 'app_id')
     or not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'locations' and column_name = 'app_id') then
    raise exception 'APP_ID_MAPPING_MISSING: organizations.app_id / locations.app_id 不存在';
  end if;
  foreach v_name in array array[
    'member_booking_submit_addons_v1',
    'member_booking_submit_services_v1',
    'staff_booking_submit_services_v1',
    'staff_overtime_create_v1',
    'booking_staff_overtime_covers_submit_v1'
  ] loop
    select count(*) into v_count
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = v_name and p.prokind = 'f';
    if v_count <> 1 then
      raise exception 'PATCH_ANCHOR_MISSING: public.% 找到 % 支，預期恰好 1 支，整支中止', v_name, v_count;
    end if;
  end loop;
  select count(*) into v_count
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'booking_internal' and p.proname = 'create_member_booking_draft' and p.prokind = 'f';
  if v_count <> 1 then
    raise exception 'PATCH_ANCHOR_MISSING: booking_internal.create_member_booking_draft 找到 % 支，預期恰好 1 支，整支中止', v_count;
  end if;
end
$preflight$;

-- ── 備份表（回滾用；不開放 anon/authenticated）──────────────────────────
create table if not exists public.booking_rules_backup_20261214 (
  function_name text not null,
  identity_arguments text not null,
  original_definition text not null,
  backed_up_at timestamptz not null default now(),
  primary key (function_name, identity_arguments)
);
alter table public.booking_rules_backup_20261214 enable row level security;
revoke all on table public.booking_rules_backup_20261214 from public, anon, authenticated;

create table if not exists public.booking_rules_cancelled_overtime_20261214 (
  overtime_id uuid primary key,
  backed_up_at timestamptz not null default now()
);
alter table public.booking_rules_cancelled_overtime_20261214 enable row level security;
revoke all on table public.booking_rules_cancelled_overtime_20261214 from public, anon, authenticated;

-- ── 不加班標記表 ─────────────────────────────────────────────────────────
create table if not exists public.booking_staff_no_overtime_days (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null,
  location_id text not null,
  staff_id text not null,
  staff_membership_id text not null,
  work_date date not null,
  -- 課程 + 30 分鐘緩衝必須在此時間前結束；null = 班表已到 20:30 之後，
  -- 標記不縮短正常班（最後接客 19:00、20:30 結束照常）。
  cutoff_time time,
  sticker text not null default 'alarm'
    check (sticker in ('alarm','bear-work','capybara','bear-lie',
                       'overtime-green','overtime-cat','overtime-pink')),
  status text not null default 'active' check (status in ('active', 'cancelled')),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);
create unique index if not exists booking_staff_no_overtime_active_uniq
  on public.booking_staff_no_overtime_days (organization_id, location_id, staff_id, work_date)
  where status = 'active';
create index if not exists booking_staff_no_overtime_location_date_idx
  on public.booking_staff_no_overtime_days (organization_id, location_id, work_date)
  where status = 'active';
alter table public.booking_staff_no_overtime_days enable row level security;
revoke all on public.booking_staff_no_overtime_days from anon, authenticated;
grant select, insert, update on public.booking_staff_no_overtime_days to service_role;

comment on table public.booking_staff_no_overtime_days is
  'Staff no-overtime markers: working days are bookable 10:00-20:30 by default; a marker closes the evening (course + 30m buffer by cutoff_time). Day off / leave days are never bookable and cannot be marked.';

-- ── 休假日判斷（共用）：排休/核准休假/legacy 休假任一覆蓋該日 ──────────
create or replace function public.booking_staff_is_leave_day_v1(
  p_organization_id text,
  p_location_id text,
  p_staff_id text,
  p_date date
) returns boolean
language sql
stable
security definer
set search_path = public
as $func$
  select
    exists (
      select 1 from public.booking_approved_staff_leave_v1 l
      where l.staff_id = p_staff_id
        and l.starts_at < ((p_date + 1)::text || 'T00:00:00+08:00')::timestamptz
        and l.ends_at > (p_date::text || 'T00:00:00+08:00')::timestamptz
    )
    or exists (
      select 1 from public.booking_staff_time_off t
      where t.organization_id = p_organization_id
        and t.location_id = p_location_id
        and t.staff_id = p_staff_id
        and t.status in ('APPROVED', 'PENDING', 'approved', 'pending')
        and t.start_at < ((p_date + 1)::text || 'T00:00:00+08:00')::timestamptz
        and t.end_at > (p_date::text || 'T00:00:00+08:00')::timestamptz
    )
    or exists (
      select 1
      from public.staff_leave_requests r
      join public.staff_auth_memberships m on m.id = r.staff_membership_id
      where r.organization_id = p_organization_id
        and r.location_id = p_location_id
        and m.user_id = p_staff_id
        and r.status in ('approved', 'pending')
        and r.starts_at < ((p_date + 1)::text || 'T00:00:00+08:00')::timestamptz
        and r.ends_at > (p_date::text || 'T00:00:00+08:00')::timestamptz
    );
$func$;
revoke all on function public.booking_staff_is_leave_day_v1(text, text, text, date)
  from public, anon, authenticated;
grant execute on function public.booking_staff_is_leave_day_v1(text, text, text, date)
  to service_role;

-- ── 共用送出驗證 ─────────────────────────────────────────────────────────
-- p_organization_id / p_location_id 可傳 UUID（RPC 現行參數）或 app_id 文字。
create or replace function public.booking_rules_assert_v1(
  p_organization_id text,
  p_location_id text,
  p_staff_id text,
  p_start timestamptz,
  p_end timestamptz
) returns void
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_org text;
  v_loc text;
  v_date date;
  v_start_min integer;
  v_end_min integer;
  v_shift_count integer;
  v_shift record;
  v_cutoff time;
  v_marker_found boolean;
begin
  if p_organization_id is null or p_location_id is null or p_staff_id is null
     or p_start is null or p_end is null or p_end <= p_start then
    raise exception 'INVALID_BOOKING_INPUT' using errcode = '22023';
  end if;
  v_org := case
    when p_organization_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (select org.app_id from public.organizations org where org.id::text = p_organization_id)
    else p_organization_id end;
  v_loc := case
    when p_location_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (select loc.app_id from public.locations loc
          where loc.id::text = p_location_id
            and loc.organization_id::text = p_organization_id)
    else p_location_id end;
  if v_org is null or v_loc is null then
    raise exception 'STAFF_SCHEDULE_NOT_FOUND' using errcode = '22023';
  end if;

  v_date := (p_start at time zone 'Asia/Taipei')::date;
  v_start_min := round(extract(epoch from
    (p_start - (v_date::text || 'T00:00:00+08:00')::timestamptz)) / 60)::integer;
  v_end_min := round(extract(epoch from
    (p_end - (v_date::text || 'T00:00:00+08:00')::timestamptz)) / 60)::integer;

  -- 同員工同日序列化：緩衝檢查與後續 insert 在同一 transaction 內原子完成。
  perform pg_advisory_xact_lock(hashtext(v_org || ':' || p_staff_id || ':' || v_date::text));

  select count(*) into v_shift_count
  from public.booking_staff_working_hours w
  where w.organization_id = v_org and w.location_id = v_loc
    and w.staff_id = p_staff_id
    and w.day_of_week = extract(dow from v_date)::integer;
  if v_shift_count = 0 then
    raise exception 'STAFF_DAY_OFF_OR_LEAVE' using errcode = '22023';
  end if;
  if v_shift_count > 1 then
    raise exception 'WORKING_HOURS_AMBIGUOUS' using errcode = '22023';
  end if;
  select w.start_time, w.end_time, w.is_working into v_shift
  from public.booking_staff_working_hours w
  where w.organization_id = v_org and w.location_id = v_loc
    and w.staff_id = p_staff_id
    and w.day_of_week = extract(dow from v_date)::integer;

  if not v_shift.is_working
     or public.booking_staff_is_leave_day_v1(v_org, v_loc, p_staff_id, v_date) then
    raise exception 'STAFF_DAY_OFF_OR_LEAVE' using errcode = '22023';
  end if;

  if v_start_min < greatest(600,
       extract(hour from v_shift.start_time)::integer * 60
       + extract(minute from v_shift.start_time)::integer) then
    raise exception 'BOOKING_BEFORE_OPEN' using errcode = '22023';
  end if;
  if v_start_min > 1140 then
    raise exception 'BOOKING_AFTER_LAST_START' using errcode = '22023';
  end if;
  if v_end_min + 30 > 1230 then
    raise exception 'BOOKING_END_AFTER_CLOSE' using errcode = '22023';
  end if;

  select n.cutoff_time, true into v_cutoff, v_marker_found
  from public.booking_staff_no_overtime_days n
  where n.organization_id = v_org and n.location_id = v_loc
    and n.staff_id = p_staff_id and n.work_date = v_date and n.status = 'active';
  if coalesce(v_marker_found, false) and v_cutoff is not null
     and v_end_min + 30 > extract(hour from v_cutoff)::integer * 60
                          + extract(minute from v_cutoff)::integer then
    raise exception 'BOOKING_NO_OVERTIME' using errcode = '22023';
  end if;

  -- 休息（含固定休息）：課程 + 緩衝都不可重疊。
  if exists (
    select 1 from public.booking_staff_breaks b
    where b.organization_id = v_org and b.location_id = v_loc
      and b.staff_id = p_staff_id
      and b.starts_at < p_end + interval '30 minutes'
      and p_start < b.ends_at
  ) or exists (
    select 1 from public.booking_staff_recurring_breaks rb
    where rb.organization_id = v_org and rb.location_id = v_loc
      and rb.staff_id = p_staff_id
      and rb.effective_from <= v_date
      and (rb.effective_to is null or rb.effective_to >= v_date)
      and v_start_min < extract(hour from rb.end_time)::integer * 60
                        + extract(minute from rb.end_time)::integer
      and extract(hour from rb.start_time)::integer * 60
          + extract(minute from rb.start_time)::integer < v_end_min + 30
  ) then
    raise exception 'STAFF_BREAK_OR_LEAVE' using errcode = '22023';
  end if;

  -- 緩衝雙向保護：佔用 = [start, end + 30 分)。完全相同時段排除，
  -- 讓冪等重送回到原 RPC 的冪等/衝突處理，不在這裡誤擋。
  if exists (
    select 1 from public.appointments a
    where a.staff_id = p_staff_id
      and a.status not in ('CANCELLED', 'NO_SHOW')
      and not (a.starts_at = p_start and a.ends_at = p_end)
      and a.starts_at < p_end + interval '30 minutes'
      and p_start < a.ends_at + interval '30 minutes'
  ) then
    raise exception 'BOOKING_BUFFER_CONFLICT' using errcode = '22023';
  end if;
end;
$func$;
revoke all on function public.booking_rules_assert_v1(text, text, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.booking_rules_assert_v1(text, text, text, timestamptz, timestamptz)
  to service_role;

comment on function public.booking_rules_assert_v1(text, text, text, timestamptz, timestamptz) is
  'Shared booking rules: working day 10:00-20:30 by default, last start 19:00, course + 30m buffer by 20:30 / no-overtime cutoff, day off and leave never bookable, buffer protected both ways. Raises BOOKING_* / STAFF_DAY_OFF_OR_LEAVE codes.';

-- ── 標記 / 取消不加班 ────────────────────────────────────────────────────
create or replace function public.staff_no_overtime_create_v1(
  p_membership_id text,
  p_location_id text,
  p_date date,
  p_sticker text default 'alarm'
) returns uuid
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_org text;
  v_staff_id text;
  v_shift_count integer;
  v_shift record;
  v_cutoff time;
  v_id uuid;
begin
  if p_sticker is null or p_sticker not in
     ('alarm','bear-work','capybara','bear-lie','overtime-green','overtime-cat','overtime-pink') then
    raise exception 'INVALID_STICKER' using errcode = '22023';
  end if;
  if p_date < (now() at time zone 'Asia/Taipei')::date
     or p_date > (now() at time zone 'Asia/Taipei')::date + 180 then
    raise exception 'DATE_OUT_OF_RANGE' using errcode = '22023';
  end if;
  select m.organization_id, m.user_id into v_org, v_staff_id
  from public.staff_auth_memberships m
  where m.id = p_membership_id and m.is_active = true and m.user_id is not null;
  if v_org is null or v_staff_id is null then
    raise exception 'STAFF_SCHEDULE_NOT_FOUND' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.staff_auth_membership_locations l
    where l.membership_id = p_membership_id and l.location_id = p_location_id
  ) then
    raise exception 'STAFF_SCHEDULE_NOT_FOUND' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_org || ':' || v_staff_id || ':' || p_date::text));

  select count(*) into v_shift_count
  from public.booking_staff_working_hours w
  where w.organization_id = v_org and w.location_id = p_location_id
    and w.staff_id = v_staff_id
    and w.day_of_week = extract(dow from p_date)::integer;
  if v_shift_count > 1 then
    raise exception 'WORKING_HOURS_AMBIGUOUS' using errcode = '22023';
  end if;
  select w.end_time, w.is_working into v_shift
  from public.booking_staff_working_hours w
  where w.organization_id = v_org and w.location_id = p_location_id
    and w.staff_id = v_staff_id
    and w.day_of_week = extract(dow from p_date)::integer;
  if v_shift_count = 0 or not v_shift.is_working
     or public.booking_staff_is_leave_day_v1(v_org, p_location_id, v_staff_id, p_date) then
    raise exception 'NO_OVERTIME_DAY_OFF' using errcode = '22023';
  end if;

  v_cutoff := case when v_shift.end_time >= time '20:30' then null else v_shift.end_time end;

  if exists (
    select 1 from public.booking_staff_no_overtime_days n
    where n.organization_id = v_org and n.location_id = p_location_id
      and n.staff_id = v_staff_id and n.work_date = p_date and n.status = 'active'
  ) then
    raise exception 'NO_OVERTIME_ALREADY_MARKED' using errcode = '22023';
  end if;

  -- 已有預約（含緩衝）進入晚間關閉段就擋下，請先處理預約。
  if v_cutoff is not null and exists (
    select 1 from public.appointments a
    where a.staff_id = v_staff_id
      and a.status not in ('CANCELLED', 'NO_SHOW')
      and a.starts_at < (p_date::text || 'T20:30:00+08:00')::timestamptz
      and a.ends_at + interval '30 minutes'
          > (p_date::text || 'T' || to_char(v_cutoff, 'HH24:MI') || ':00+08:00')::timestamptz
      and a.ends_at > (p_date::text || 'T00:00:00+08:00')::timestamptz
  ) then
    raise exception 'NO_OVERTIME_HAS_APPOINTMENT' using errcode = '22023';
  end if;

  insert into public.booking_staff_no_overtime_days
    (organization_id, location_id, staff_id, staff_membership_id, work_date, cutoff_time, sticker)
  values
    (v_org, p_location_id, v_staff_id, p_membership_id, p_date, v_cutoff, p_sticker)
  returning id into v_id;

  -- 舊加班窗同日一併取消，避免舊顯示殘留（新規則下本來就無效）。
  update public.booking_staff_overtime_slots
  set status = 'cancelled', cancelled_at = now()
  where organization_id = v_org and location_id = p_location_id
    and staff_id = v_staff_id and work_date = p_date and status = 'active';

  return v_id;
end;
$func$;

create or replace function public.staff_no_overtime_cancel_v1(
  p_membership_id text,
  p_location_id text,
  p_marker_id text
) returns uuid
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_row public.booking_staff_no_overtime_days%rowtype;
begin
  select n.* into v_row
  from public.booking_staff_no_overtime_days n
  where n.id::text = p_marker_id
    and n.staff_membership_id = p_membership_id
    and n.location_id = p_location_id
    and n.status = 'active'
  for update;
  if not found then
    raise exception 'NO_OVERTIME_NOT_FOUND' using errcode = '22023';
  end if;
  update public.booking_staff_no_overtime_days
  set status = 'cancelled', cancelled_at = now()
  where id = v_row.id;
  return v_row.id;
end;
$func$;

revoke all on function public.staff_no_overtime_create_v1(text, text, date, text) from public, anon, authenticated;
revoke all on function public.staff_no_overtime_cancel_v1(text, text, text) from public, anon, authenticated;
grant execute on function public.staff_no_overtime_create_v1(text, text, date, text) to service_role;
grant execute on function public.staff_no_overtime_cancel_v1(text, text, text) to service_role;

-- ── 備份並停用舊加班開放 ─────────────────────────────────────────────────
do $legacy$
declare
  r record;
begin
  for r in
    select p.oid, p.proname,
           pg_get_function_identity_arguments(p.oid) as args,
           pg_get_functiondef(p.oid) as def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('staff_overtime_create_v1', 'booking_staff_overtime_covers_submit_v1')
      and p.prokind = 'f'
  loop
    if position('OVERTIME_DEPRECATED' in r.def) = 0
       and position('booking rules inverted' in r.def) = 0 then
      insert into public.booking_rules_backup_20261214
        (function_name, identity_arguments, original_definition)
      values (r.proname, r.args, r.def)
      on conflict (function_name, identity_arguments) do nothing;
    end if;
  end loop;
end
$legacy$;

create or replace function public.staff_overtime_create_v1(
  p_membership_id text,
  p_location_id text,
  p_date date,
  p_start text,
  p_end text
) returns uuid
language plpgsql
security definer
set search_path = public
as $func$
begin
  -- booking rules inverted 2026-12-14: overtime is open by default on
  -- working days; leave days cannot be opened. Mark no-overtime instead.
  raise exception 'OVERTIME_DEPRECATED' using errcode = '22023';
end;
$func$;
revoke all on function public.staff_overtime_create_v1(text, text, date, text, text)
  from public, anon, authenticated;
grant execute on function public.staff_overtime_create_v1(text, text, date, text, text)
  to service_role;

create or replace function public.booking_staff_overtime_covers_submit_v1(
  p_organization_id text,
  p_location_id text,
  p_staff_id text,
  p_start timestamptz,
  p_end timestamptz
) returns boolean
language sql
stable
security definer
set search_path = public
as $func$
  -- booking rules inverted 2026-12-14: opened windows no longer exist.
  select false;
$func$;
revoke all on function public.booking_staff_overtime_covers_submit_v1(text, text, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.booking_staff_overtime_covers_submit_v1(text, text, text, timestamptz, timestamptz)
  to service_role;

-- 未來已開放的舊加班窗取消（備份 id 供回滾還原）。
insert into public.booking_rules_cancelled_overtime_20261214 (overtime_id)
select id from public.booking_staff_overtime_slots
where status = 'active'
  and work_date >= (now() at time zone 'Asia/Taipei')::date
on conflict (overtime_id) do nothing;

update public.booking_staff_overtime_slots
set status = 'cancelled', cancelled_at = now()
where status = 'active'
  and work_date >= (now() at time zone 'Asia/Taipei')::date;

-- ── Patch 四支送出 RPC ───────────────────────────────────────────────────
-- 1) 移除舊加班窗對休假來源的放行包裝；2) OUTSIDE / AMBIGUOUS raise 移除
--    （改由 assert 統一判斷，含預設開放到 20:30）；3) insert into
--    appointments 前呼叫 booking_rules_assert_v1（v_end 已是最終值）。
-- 任一錨點找不到就 raise，整支 transaction rollback。
do $patch$
declare
  r record;
  v_new text;
  v_count integer;
  c_assert constant text :=
    'perform public.booking_rules_assert_v1(p_organization_id::text, p_location_id::text, p_staff_id::text, p_start, v_end); ';
  v_pat_leave_wrap constant text :=
    '\(\s*select\s+\*\s+from\s+public\.booking_approved_staff_leave_v1\s+where\s+not\s+public\.booking_staff_overtime_covers_submit_v1\([^)]*\)\s*\)\s+as\s+([a-z_][a-z0-9_]*)';
  v_pat_timeoff_wrap constant text :=
    '\(\s*select\s+\*\s+from\s+public\.booking_staff_time_off\s+where\s+not\s+public\.booking_staff_overtime_covers_submit_v1\([^)]*\)\s*\)\s+as\s+([a-z_][a-z0-9_]*)';
  v_pat_wrapped_raise constant text :=
    'if\s+not\s+public\.booking_staff_overtime_covers_submit_v1\([^)]*\)\s+then\s+raise\s+exception\s+''(OUTSIDE_STAFF_WORKING_HOURS|WORKING_HOURS_AMBIGUOUS)''(\s+using\s+[^;]+?)?\s*;\s*end\s+if\s*;';
  v_pat_plain_raise constant text :=
    'raise\s+exception\s+''(OUTSIDE_STAFF_WORKING_HOURS|WORKING_HOURS_AMBIGUOUS)''(\s+using\s+[^;]+?)?\s*;';
  v_pat_insert constant text :=
    '(insert\s+into\s+(public\.)?appointments\M)';
begin
  perform pg_advisory_xact_lock(hashtext('booking_rules_inversion_patch_20261214'));

  for r in
    select p.oid, n.nspname as schema_name, p.proname,
           pg_get_function_identity_arguments(p.oid) as args,
           pg_get_functiondef(p.oid) as def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f'
      and ((n.nspname = 'public' and p.proname in (
              'member_booking_submit_addons_v1',
              'member_booking_submit_services_v1',
              'staff_booking_submit_services_v1'))
        or (n.nspname = 'booking_internal' and p.proname = 'create_member_booking_draft'))
    order by n.nspname, p.proname
  loop
    if position('booking_rules_assert_v1' in r.def) > 0 then
      raise notice '%.% already patched, skip', r.schema_name, r.proname;
      continue;
    end if;

    if position('p_organization_id' in r.def) = 0
       or position('p_location_id' in r.def) = 0
       or position('p_staff_id' in r.def) = 0
       or position('p_start' in r.def) = 0
       or r.def !~ '\mv_end\M' then
      raise exception 'PATCH_ANCHOR_MISSING: %.% 缺少 p_organization_id/p_location_id/p_staff_id/p_start/v_end，整支中止',
        r.schema_name, r.proname;
    end if;
    select count(*) into v_count from regexp_matches(r.def, v_pat_insert, 'gi');
    if v_count < 1 then
      raise exception 'PATCH_ANCHOR_MISSING: %.% 找不到 insert into appointments，整支中止',
        r.schema_name, r.proname;
    end if;
    if position('booking_staff_breaks' in r.def) = 0 then
      raise exception 'PATCH_ANCHOR_MISSING: %.% 找不到 booking_staff_breaks 檢查，整支中止',
        r.schema_name, r.proname;
    end if;

    insert into public.booking_rules_backup_20261214
      (function_name, identity_arguments, original_definition)
    values (r.schema_name || '.' || r.proname, r.args, r.def)
    on conflict (function_name, identity_arguments) do nothing;

    v_new := r.def;
    v_new := regexp_replace(v_new, v_pat_leave_wrap,
      'public.booking_approved_staff_leave_v1 as \1', 'gi');
    v_new := regexp_replace(v_new, v_pat_timeoff_wrap,
      'public.booking_staff_time_off as \1', 'gi');
    v_new := regexp_replace(v_new, v_pat_wrapped_raise, 'null;', 'gi');
    v_new := regexp_replace(v_new, v_pat_plain_raise, 'null;', 'gi');
    -- 只在第一個 insert into appointments 前插入 assert。
    v_new := regexp_replace(v_new, v_pat_insert, c_assert || '\1', 'i');

    if position('booking_rules_assert_v1' in v_new) = 0 then
      raise exception 'PATCH_VERIFY_FAILED: %.% 替換後未含 booking_rules_assert_v1，整支中止',
        r.schema_name, r.proname;
    end if;
    if position('booking_staff_overtime_covers_submit_v1' in v_new) > 0 then
      raise exception 'PATCH_VERIFY_FAILED: %.% 仍殘留舊加班窗放行，整支中止',
        r.schema_name, r.proname;
    end if;
    if position('booking_staff_breaks' in v_new) = 0 then
      raise exception 'PATCH_VERIFY_FAILED: %.% 替換後 booking_staff_breaks 檢查消失，整支中止',
        r.schema_name, r.proname;
    end if;

    execute v_new;

    if position('booking_rules_assert_v1' in pg_get_functiondef(r.oid)) = 0 then
      raise exception 'PATCH_VERIFY_FAILED: %.% execute 後定義未含 assert，整支中止',
        r.schema_name, r.proname;
    end if;
    raise notice '%.% patched', r.schema_name, r.proname;
  end loop;

  -- 四支都必須已 patch（缺一支代表錨點/清單不符，整支 rollback）。
  select count(*) into v_count
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f'
    and ((n.nspname = 'public' and p.proname in (
            'member_booking_submit_addons_v1',
            'member_booking_submit_services_v1',
            'staff_booking_submit_services_v1'))
      or (n.nspname = 'booking_internal' and p.proname = 'create_member_booking_draft'))
    and position('booking_rules_assert_v1' in pg_get_functiondef(p.oid)) > 0;
  if v_count <> 4 then
    raise exception 'PATCH_VERIFY_FAILED: 已 patch % 支，預期 4 支，整支中止', v_count;
  end if;
end
$patch$;

commit;

-- ── 執行後驗證（唯讀）────────────────────────────────────────────────────
-- 預期：四支 patched = true、old_overtime_refs = 0、breaks_check_kept = true。
select n.nspname as schema_name, p.proname,
       position('booking_rules_assert_v1' in pg_get_functiondef(p.oid)) > 0 as patched,
       (select count(*) from regexp_matches(pg_get_functiondef(p.oid),
              'booking_staff_overtime_covers_submit_v1', 'g')) as old_overtime_refs,
       position('booking_staff_breaks' in pg_get_functiondef(p.oid)) > 0 as breaks_check_kept
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.prokind = 'f'
  and ((n.nspname = 'public' and p.proname in (
          'member_booking_submit_addons_v1',
          'member_booking_submit_services_v1',
          'staff_booking_submit_services_v1'))
    or (n.nspname = 'booking_internal' and p.proname = 'create_member_booking_draft'))
order by n.nspname, p.proname;

-- 預期：備份至少 6 列（四支送出 RPC + 舊 overtime create + covers helper），
-- 重跑本檔時 backed_up_at 不變。
select function_name, backed_up_at, length(original_definition) as original_length
from public.booking_rules_backup_20261214
order by function_name;

-- 預期：未來 active 舊加班窗 = 0；不加班標記表可讀（筆數依實際標記）。
select count(*) as future_active_legacy_overtime
from public.booking_staff_overtime_slots
where status = 'active' and work_date >= (now() at time zone 'Asia/Taipei')::date;
select count(*) as active_no_overtime_markers
from public.booking_staff_no_overtime_days where status = 'active';

-- Helper 空輸入必須拒絕（不改任何資料；預期 raise INVALID_BOOKING_INPUT，
-- 在 SQL Editor 會顯示錯誤，這是預期結果，單獨跑這一句確認即可）：
-- select public.booking_rules_assert_v1(null, null, null, null, null);

-- ── 驗收步驟（部署後台 + 會員站新版後實際操作，不要只看 SQL 成功）──────
-- 1. 上班日未標記：客人/後台可約 18:00、19:00（60 分課程）；19:30 開始被拒；
--    09:30 開始被拒；18:30 開始 120 分課程（+緩衝超過 20:30）被拒。
-- 2. 緩衝：已有 10:00–11:00 預約，11:00 開始被拒、11:30 可約；
--    已有 12:00 預約，11:00–12:00 新預約（緩衝撞下一筆）被拒。
-- 3. 員工標記不加班（下班 18:00）：16:30 開始 60 分可約（+緩衝 18:00），
--    17:00 開始被拒；取消標記後晚間恢復可約。
-- 4. 晚間已有預約時標記不加班被擋，提示先處理預約。
-- 5. 休假日：客人端整天不可約、後台新增被拒、員工我的排休無加班選項；
--    舊加班開放入口/API 不能再開放休假日。
-- 6. 單課程、多課程、單課程+加購、後台多課程四條送出路徑各驗一次晚間成功
--    與違規被拒；同 idempotency key 重送不重複建立。
-- 7. 一般白天預約回歸成功；休息時段（含緩衝侵入）仍被拒。
--
-- ── 回滾（需要時才執行；先把後台與會員站退回舊版，再跑回滾）────────────
-- 注意：備份後 RPC 若又被其他修改過，回滾會覆蓋那些修改，先比對定義。
-- do $rollback$
-- declare r record;
-- begin
--   for r in select original_definition from public.booking_rules_backup_20261214
--            order by function_name loop
--     execute r.original_definition;
--   end loop;
--   update public.booking_staff_overtime_slots o
--   set status = 'active', cancelled_at = null
--   from public.booking_rules_cancelled_overtime_20261214 b
--   where o.id = b.overtime_id;
-- end
-- $rollback$;
-- 確認四支 RPC 已無 booking_rules_assert_v1 後，才可手動清理：
-- drop function if exists public.booking_rules_assert_v1(text, text, text, timestamptz, timestamptz);
-- drop function if exists public.staff_no_overtime_create_v1(text, text, date, text);
-- drop function if exists public.staff_no_overtime_cancel_v1(text, text, text);
-- drop function if exists public.booking_staff_is_leave_day_v1(text, text, text, date);
-- drop table if exists public.booking_staff_no_overtime_days;
-- 備份表先保留，驗收完成後再手動 drop。
