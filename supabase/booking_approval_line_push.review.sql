-- =====================================================================
-- 【Booking】預約主管審核 + 官方 LINE 推播員工（一次只跑這一支）
-- 專案：Booking（knccefcxncglgpmvgqlp）SQL Editor。不要跑到 Finance。
-- 語意（與會員站共用）：客人預約 PENDING_APPROVAL（保留時段）
--   主管通過 -> CONFIRMED + approval_status=APPROVED -> LINE 推播被預約員工
--   主管拒絕 -> CANCELLED + approval_status=REJECTED（釋放時段）
--   員工確認獨立欄位 staff_ack_status（PENDING / ACKNOWLEDGED）
-- 本檔不含任何 token/secret；LINE 憑證沿用 line_official_account_secrets。
-- =====================================================================
begin;

-- 1) appointments 審核欄位 -------------------------------------------------
alter table public.appointments
  add column if not exists approval_status text
    check (approval_status is null or approval_status in ('PENDING','APPROVED','REJECTED')),
  add column if not exists approval_requested_at timestamptz,
  add column if not exists approval_decided_at timestamptz,
  add column if not exists approval_decided_by_staff_id text,
  add column if not exists approval_reminded_at timestamptz,
  add column if not exists rejection_reason text,
  add column if not exists staff_ack_status text
    check (staff_ack_status is null or staff_ack_status in ('PENDING','ACKNOWLEDGED')),
  add column if not exists staff_ack_at timestamptz,
  add column if not exists staff_ack_by_staff_id text;

-- status check constraint（若存在）補 PENDING_APPROVAL；找不到就略過並提示。
do $$
declare c record;
begin
  for c in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'public.appointments'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
      and pg_get_constraintdef(oid) ilike '%BOOKED%'
  loop
    if c.def not ilike '%PENDING_APPROVAL%' then
      execute format('alter table public.appointments drop constraint %I', c.conname);
      execute format(
        'alter table public.appointments add constraint %I check (status in '
        || '(''PENDING_APPROVAL'',''DRAFT'',''BOOKED'',''CONFIRMED'',''ARRIVED'','
        || '''IN_SERVICE'',''COMPLETED'',''CANCELLED'',''NO_SHOW''))', c.conname);
      raise notice 'status check % updated with PENDING_APPROVAL', c.conname;
    end if;
  end loop;
end $$;

-- 既有會員 BOOKED 預約轉待審核（只動 apt-member-*，員工建立的不動）
update public.appointments
set status = 'PENDING_APPROVAL', approval_status = 'PENDING',
    approval_requested_at = coalesce(approval_requested_at, created_at, now()),
    staff_ack_status = coalesce(staff_ack_status, 'PENDING')
where status = 'BOOKED' and app_id like 'apt-member-%';

-- 新會員預約自動待審核：member_booking_submit_services_v1 仍寫 BOOKED，
-- trigger 改 PENDING_APPROVAL，時段由既有 overlap/EXCLUDE 規則保留
-- （PENDING_APPROVAL 不在 CANCELLED/NO_SHOW 排除清單內）。
create or replace function public.booking_approval_mark_pending()
returns trigger language plpgsql set search_path to '' as $$
begin
  if new.status = 'BOOKED' and new.app_id like 'apt-member-%' then
    new.status := 'PENDING_APPROVAL';
    new.approval_status := 'PENDING';
    new.approval_requested_at := coalesce(new.approval_requested_at, now());
    new.staff_ack_status := coalesce(new.staff_ack_status, 'PENDING');
  end if;
  return new;
end $$;
drop trigger if exists booking_approval_mark_pending on public.appointments;
create trigger booking_approval_mark_pending
  before insert on public.appointments
  for each row execute function public.booking_approval_mark_pending();

-- 2) 員工 LINE 綁定 --------------------------------------------------------
create table if not exists public.line_staff_recipients (
  organization_id text not null,
  staff_id text not null,
  line_user_id_cipher text not null,
  line_user_id_hint text,
  line_user_id_hash text,
  key_id text,
  status text not null default 'active' check (status in ('active','unbound')),
  bound_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, staff_id)
);
create table if not exists public.line_staff_bind_challenges (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null,
  staff_id text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists line_staff_bind_challenges_lookup
  on public.line_staff_bind_challenges (organization_id, code_hash)
  where consumed_at is null;

-- 3) 推播 outbox（idempotency：request_id unique） -------------------------
create table if not exists public.booking_line_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null,
  appointment_id uuid not null references public.appointments(id),
  kind text not null check (kind in ('STAFF_APPROVED','MANAGER_OVERDUE')),
  recipient_staff_id text not null,
  request_id text not null unique,
  message_text text not null,
  status text not null default 'QUEUED'
    check (status in ('QUEUED','SENDING','ACCEPTED','FAILED','SEND_CLOSED','UNBOUND')),
  attempts integer not null default 0,
  last_error text,
  http_status integer,
  line_request_id text,
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (appointment_id, kind, recipient_staff_id)
);

alter table public.line_staff_recipients enable row level security;
alter table public.line_staff_bind_challenges enable row level security;
alter table public.booking_line_notifications enable row level security;
revoke all on public.line_staff_recipients, public.line_staff_bind_challenges,
  public.booking_line_notifications from public, anon, authenticated;
grant select, insert, update on public.line_staff_recipients,
  public.line_staff_bind_challenges, public.booking_line_notifications to service_role;

-- 4) RPC：主管審核（atomic，重复審核不重複推播） ---------------------------
create or replace function public.decide_booking_approval(
  p_appointment_id uuid, p_organization_id text, p_actor_staff_id text,
  p_decision text, p_reason text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v public.appointments%rowtype; v_org uuid;
begin
  if p_decision not in ('APPROVED','REJECTED') then
    raise exception 'INVALID_DECISION' using errcode = '22023';
  end if;
  select id into v_org from public.organizations where app_id = p_organization_id;
  if v_org is null then return jsonb_build_object('outcome','NOT_FOUND'); end if;
  select * into v from public.appointments
   where id = p_appointment_id and organization_id = v_org for update;
  if not found then return jsonb_build_object('outcome','NOT_FOUND'); end if;
  if v.approval_status in ('APPROVED','REJECTED') then
    return jsonb_build_object('outcome','ALREADY_DECIDED','approval_status',v.approval_status);
  end if;
  if not (v.status = 'PENDING_APPROVAL'
          or (v.status = 'BOOKED' and v.app_id like 'apt-member-%')) then
    return jsonb_build_object('outcome','NOT_FOUND');
  end if;
  if p_decision = 'APPROVED' then
    update public.appointments set status = 'CONFIRMED', approval_status = 'APPROVED',
      approval_decided_at = now(), approval_decided_by_staff_id = p_actor_staff_id,
      staff_ack_status = coalesce(staff_ack_status, 'PENDING'), updated_at = now()
     where id = v.id;
  else
    update public.appointments set status = 'CANCELLED', approval_status = 'REJECTED',
      approval_decided_at = now(), approval_decided_by_staff_id = p_actor_staff_id,
      rejection_reason = nullif(btrim(coalesce(p_reason,'')), ''),
      cancelled_at = now(), cancelled_by = p_actor_staff_id,
      status_reason = '主管審核拒絕', updated_at = now()
     where id = v.id;
  end if;
  return jsonb_build_object('outcome', p_decision, 'staff_id', v.staff_id,
    'customer_name', v.customer_name_snapshot, 'service_name', v.service_name_snapshot,
    'starts_at', v.starts_at, 'ends_at', v.ends_at);
end $$;

create or replace function public.acknowledge_booking_staff(
  p_appointment_id uuid, p_organization_id text, p_staff_id text, p_is_manager boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v public.appointments%rowtype; v_org uuid;
begin
  select id into v_org from public.organizations where app_id = p_organization_id;
  if v_org is null then return jsonb_build_object('outcome','NOT_FOUND'); end if;
  select * into v from public.appointments
   where id = p_appointment_id and organization_id = v_org for update;
  if not found or v.approval_status is distinct from 'APPROVED' then
    return jsonb_build_object('outcome','NOT_FOUND');
  end if;
  if v.staff_id <> p_staff_id and not coalesce(p_is_manager,false) then
    return jsonb_build_object('outcome','FORBIDDEN');
  end if;
  update public.appointments set staff_ack_status = 'ACKNOWLEDGED',
    staff_ack_at = coalesce(staff_ack_at, now()), staff_ack_by_staff_id = p_staff_id,
    updated_at = now() where id = v.id;
  return jsonb_build_object('outcome','ACKNOWLEDGED');
end $$;

-- 5) RPC：員工綁定碼 --------------------------------------------------------
create or replace function public.start_line_staff_bind_challenge(
  p_organization_id text, p_staff_id text, p_code_hash text, p_expires_at timestamptz)
returns void language plpgsql security definer set search_path to '' as $$
begin
  update public.line_staff_bind_challenges set consumed_at = now()
   where organization_id = p_organization_id and staff_id = p_staff_id
     and consumed_at is null;
  insert into public.line_staff_bind_challenges
    (organization_id, staff_id, code_hash, expires_at)
  values (p_organization_id, p_staff_id, p_code_hash, p_expires_at);
end $$;

-- webhook 已先驗 LINE 簽章才呼叫；碼 10 分鐘、單次使用、嘗試上限 5。
create or replace function public.consume_line_staff_bind_challenge_public(
  p_organization_id text, p_code_hash text, p_line_user_id_cipher text,
  p_line_user_id_hint text, p_line_user_id_hash text, p_key_id text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v public.line_staff_bind_challenges%rowtype;
begin
  if p_line_user_id_cipher not like 'v1.%' then
    return jsonb_build_object('bound', false, 'reason', 'invalid_input');
  end if;
  select * into v from public.line_staff_bind_challenges
   where organization_id = p_organization_id and code_hash = p_code_hash
     and consumed_at is null and expires_at > now() and attempts < 5
   order by created_at desc limit 1 for update;
  if not found then return jsonb_build_object('bound', false, 'reason', 'invalid_input'); end if;
  update public.line_staff_bind_challenges
     set consumed_at = now(), attempts = attempts + 1 where id = v.id;
  insert into public.line_staff_recipients
    (organization_id, staff_id, line_user_id_cipher, line_user_id_hint,
     line_user_id_hash, key_id, status, bound_at, updated_at)
  values (p_organization_id, v.staff_id, p_line_user_id_cipher, p_line_user_id_hint,
          p_line_user_id_hash, p_key_id, 'active', now(), now())
  on conflict (organization_id, staff_id) do update set
    line_user_id_cipher = excluded.line_user_id_cipher,
    line_user_id_hint = excluded.line_user_id_hint,
    line_user_id_hash = excluded.line_user_id_hash, key_id = excluded.key_id,
    status = 'active', bound_at = now(), updated_at = now();
  return jsonb_build_object('bound', true, 'staff_id', v.staff_id);
end $$;

revoke all on function public.decide_booking_approval(uuid,text,text,text,text),
  public.acknowledge_booking_staff(uuid,text,text,boolean),
  public.start_line_staff_bind_challenge(text,text,text,timestamptz)
  from public, anon, authenticated;
grant execute on function public.decide_booking_approval(uuid,text,text,text,text),
  public.acknowledge_booking_staff(uuid,text,text,boolean),
  public.start_line_staff_bind_challenge(text,text,text,timestamptz) to service_role;
revoke all on function
  public.consume_line_staff_bind_challenge_public(text,text,text,text,text,text)
  from public;
grant execute on function
  public.consume_line_staff_bind_challenge_public(text,text,text,text,text,text)
  to anon, authenticated, service_role;

commit;

-- =====================================================================
-- 驗證查詢（跑完上面後，另外跑這段看結果）
-- =====================================================================
-- select status, approval_status, count(*) from public.appointments
--  where app_id like 'apt-member-%' group by 1,2 order by 1,2;
-- select tgname from pg_trigger where tgname = 'booking_approval_mark_pending';
-- select count(*) as staff_bound from public.line_staff_recipients where status='active';
-- select status, count(*) from public.booking_line_notifications group by 1;
-- 確認時段保留：EXCLUDE constraint 定義應只排除 CANCELLED/NO_SHOW
-- select conname, pg_get_constraintdef(oid) from pg_constraint
--  where conrelid='public.appointments'::regclass and contype='x';
