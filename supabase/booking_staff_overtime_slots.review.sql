-- 員工加班開放時段（staff overtime open slots）
--
-- 執行位置：Booking 資料庫（knccefcxncglgpmvgqlp，the-enjoye-beauty-os-production）
--   不是 Finance。班表 booking_staff_working_hours、休息 booking_staff_breaks、
--   休假 staff_leave_requests、預約 appointments 都在 Booking，客人可預約時段
--   （the-enjoye-member 的 booking-production-available-slots）也讀 Booking。
--   加班表放 Finance 的話，客人端與員工端都讀不到。
--
-- 這支 SQL 只做加法：新表 + 兩支 RPC，不改既有表、不改既有資料。
-- 執行前，後台 /api/staff/my-overtime 會回 OVERTIME_NOT_READY 並擋下儲存，
-- 不會假裝已開放。執行後員工可在「我的排休 → ④ 加班開放」設定。
--
-- 注意：這支 SQL 本身不會讓客人端自動看到加班時段。客人可預約時段在
-- the-enjoye-member repo 計算（booking-production-schedule-day /
-- booking-production-available-slots / booking submit），需要另外改會員站：
-- 把當天 active 的加班窗併入可預約窗、休假日只開放加班窗、送出預約時
-- 重新檢查加班窗與衝突。在那之前，加班時段只有後台看得到、員工新增
-- 預約可用，客人線上預約仍看不到下班後時段。

create table if not exists public.booking_staff_overtime_slots (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null,
  location_id text not null,
  -- 與 booking_staff_working_hours / booking_staff_breaks 相同：staff_id 是
  -- staff_auth_memberships.user_id（文字），不是 membership id。
  staff_id text not null,
  staff_membership_id text not null,
  work_date date not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'cancelled')),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  constraint booking_staff_overtime_valid_range check (starts_at < ends_at),
  constraint booking_staff_overtime_max_8h check (ends_at - starts_at <= interval '8 hours')
);

create index if not exists booking_staff_overtime_location_date_idx
  on public.booking_staff_overtime_slots (organization_id, location_id, work_date)
  where status = 'active';
create index if not exists booking_staff_overtime_staff_date_idx
  on public.booking_staff_overtime_slots (organization_id, staff_id, work_date)
  where status = 'active';

alter table public.booking_staff_overtime_slots enable row level security;
revoke all on public.booking_staff_overtime_slots from anon, authenticated;
grant select, insert, update on public.booking_staff_overtime_slots to service_role;

comment on table public.booking_staff_overtime_slots is
  'Staff-opened overtime windows: only these after-hours / day-off windows become bookable. Read/written via authenticated tenant-checked server endpoints (service role) and staff_overtime_* RPCs.';

-- 建立加班窗。呼叫端（後台 API）已用登入身分確認 membership 與門市；
-- 這裡再以 membership 反查組織與 staff_id，不信任前端傳入的員工編號。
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
as $$
declare
  v_org text;
  v_staff_id text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_id uuid;
begin
  if p_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or p_end !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or p_start >= p_end then
    raise exception 'INVALID_OVERTIME_DETAILS';
  end if;
  if p_date < (now() at time zone 'Asia/Taipei')::date
     or p_date > (now() at time zone 'Asia/Taipei')::date + 180 then
    raise exception 'DATE_OUT_OF_RANGE';
  end if;

  select m.organization_id, m.user_id into v_org, v_staff_id
  from public.staff_auth_memberships m
  where m.id = p_membership_id and m.is_active = true and m.user_id is not null;
  if v_org is null or v_staff_id is null then
    raise exception 'STAFF_SCHEDULE_NOT_FOUND';
  end if;
  if not exists (
    select 1 from public.staff_auth_membership_locations l
    where l.membership_id = p_membership_id and l.location_id = p_location_id
  ) then
    raise exception 'STAFF_SCHEDULE_NOT_FOUND';
  end if;

  v_starts := (p_date::text || 'T' || p_start || ':00+08:00')::timestamptz;
  v_ends := (p_date::text || 'T' || p_end || ':00+08:00')::timestamptz;
  if v_ends <= now() then
    raise exception 'INVALID_OVERTIME_DETAILS';
  end if;

  -- 同一位員工同一天序列化，避免兩次同時儲存互相重疊。
  perform pg_advisory_xact_lock(hashtext(v_org || ':' || v_staff_id || ':' || p_date::text));

  if exists (
    select 1 from public.booking_staff_overtime_slots o
    where o.organization_id = v_org and o.location_id = p_location_id
      and o.staff_id = v_staff_id and o.status = 'active'
      and o.starts_at < v_ends and v_starts < o.ends_at
  ) then
    raise exception 'OVERTIME_OVERLAP';
  end if;

  -- 休息時段是封鎖；加班窗跟休息重疊會讓客人看到又約不到，直接擋下請員工調整。
  if exists (
    select 1 from public.booking_staff_breaks b
    where b.organization_id = v_org and b.location_id = p_location_id
      and b.staff_id = v_staff_id
      and b.starts_at < v_ends and v_starts < b.ends_at
  ) then
    raise exception 'OVERTIME_BREAK_CONFLICT';
  end if;

  insert into public.booking_staff_overtime_slots
    (organization_id, location_id, staff_id, staff_membership_id, work_date, starts_at, ends_at)
  values
    (v_org, p_location_id, v_staff_id, p_membership_id, p_date, v_starts, v_ends)
  returning id into v_id;
  return v_id;
end;
$$;

-- 取消加班窗。已有未取消預約落在窗內就擋下，請先處理預約。
-- appointments 的 organization_id / location_id 是 UUID，與加班表的文字 app id
-- 不同套，所以以 staff_id + 時間重疊判斷（同一位員工同時只能做一位客人，
-- 跨店重疊一樣要擋）。
create or replace function public.staff_overtime_cancel_v1(
  p_membership_id text,
  p_location_id text,
  p_overtime_id text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.booking_staff_overtime_slots%rowtype;
begin
  select o.* into v_row
  from public.booking_staff_overtime_slots o
  where o.id::text = p_overtime_id
    and o.staff_membership_id = p_membership_id
    and o.location_id = p_location_id
    and o.status = 'active'
  for update;
  if not found then
    raise exception 'OVERTIME_NOT_FOUND';
  end if;

  perform pg_advisory_xact_lock(
    hashtext(v_row.organization_id || ':' || v_row.staff_id || ':' || v_row.work_date::text)
  );

  if exists (
    select 1 from public.appointments a
    where a.staff_id = v_row.staff_id
      and a.status not in ('CANCELLED', 'NO_SHOW')
      and a.starts_at < v_row.ends_at and v_row.starts_at < a.ends_at
  ) then
    raise exception 'OVERTIME_HAS_APPOINTMENT';
  end if;

  update public.booking_staff_overtime_slots
  set status = 'cancelled', cancelled_at = now()
  where id = v_row.id;
  return v_row.id;
end;
$$;

revoke all on function public.staff_overtime_create_v1(text, text, date, text, text) from anon, authenticated;
revoke all on function public.staff_overtime_cancel_v1(text, text, text) from anon, authenticated;
grant execute on function public.staff_overtime_create_v1(text, text, date, text, text) to service_role;
grant execute on function public.staff_overtime_cancel_v1(text, text, text) to service_role;

-- 執行後驗證（唯讀，可另外跑）：
-- select count(*) from public.booking_staff_overtime_slots;
-- select proname from pg_proc where proname like 'staff_overtime_%';
