-- =====================================================================
-- 主管 LINE 內審核（一次只跑這一支，不要跑到 Finance）
-- 專案：Booking（knccefcxncglgpmvgqlp）SQL Editor。
-- 前置：2026-12-14-Booking-預約審核LINE推播.sql 已執行成功（Jun 已跑）。
-- 內容（全部 rerunnable，重跑安全）：
-- 1) booking_line_notifications.kind 新增 MANAGER_NEW（主管新預約按鈕通知）
-- 與 CUSTOMER_REJECTED（拒絕通知客人）。recipient_staff_id 欄位在
-- CUSTOMER_REJECTED 時存 customers.id，其餘存 staff user_id。
-- 2) service_role 讀取既有綁定表（owner 綁定 fallback、客人已驗證綁定），
-- 只 grant select，不動 RLS policy、不開放 anon/authenticated。
-- 3) line_staff_recipients 以 LINE user hash 查主管身分的索引。
-- 4) decide_booking_approval 回傳補 customer_id / staff_name
-- （審核語意不變：BOOKED+PENDING -> APPROVED，或 CANCELLED+REJECTED；
-- 已審核回 ALREADY_DECIDED，不重複推播）。
-- 本檔不含任何 token/secret，不寄任何 LINE 訊息。
-- Rollback：見檔尾說明（先關推播 env 開關，再視需要還原 kind check；
-- grant/index/RPC 回傳欄位保留無害，不建議移除）。
-- =====================================================================
begin;

-- 1) outbox kind 擴充 -------------------------------------------------------
alter table public.booking_line_notifications
drop constraint if exists booking_line_notifications_kind_check;
alter table public.booking_line_notifications
add constraint booking_line_notifications_kind_check
check (kind in ('STAFF_APPROVED','MANAGER_OVERDUE','MANAGER_NEW','CUSTOMER_REJECTED'));

comment on column public.booking_line_notifications.recipient_staff_id is
'STAFF_APPROVED/MANAGER_*: staff user_id. CUSTOMER_REJECTED: customers.id.';

-- 2) service_role 唯讀既有綁定表（表不存在就跳過，不整支失敗）--------------
do $$
declare t text;
begin
foreach t in array array[
'line_owner_recipients',
'line_owner_recipient_secrets',
'line_customer_bindings',
'line_customer_binding_secrets',
'customers'
] loop
if to_regclass('public.' || t) is not null then
execute format('grant select on public.%I to service_role', t);
end if;
end loop;
end $$;

-- 3) 主管身分 hash 查詢索引 --------------------------------------------------
create index if not exists line_staff_recipients_org_hash_idx
on public.line_staff_recipients (organization_id, line_user_id_hash)
where status = 'active' and line_user_id_hash is not null;

-- 4) 審核 RPC 回傳補欄位（其餘邏輯與上一支完全相同）-------------------------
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
if not (v.status = 'BOOKED' and v.app_id like 'apt-member-%'
and v.approval_status = 'PENDING') then
return jsonb_build_object('outcome','NOT_FOUND');
end if;
if p_decision = 'APPROVED' then
update public.appointments set approval_status = 'APPROVED',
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
'staff_name', v.staff_name_snapshot,
'customer_id', v.customer_id::text,
'customer_name', v.customer_name_snapshot, 'service_name', v.service_name_snapshot,
'starts_at', v.starts_at, 'ends_at', v.ends_at);
end $$;

revoke all on function public.decide_booking_approval(uuid,text,text,text,text)
from public, anon, authenticated;
grant execute on function public.decide_booking_approval(uuid,text,text,text,text)
to service_role;

commit;

-- =====================================================================
-- 驗證查詢（跑完上面後，另外跑這段看結果；全部唯讀）
-- =====================================================================
-- 1) kind check 已含四種：
-- select pg_get_constraintdef(oid) from pg_constraint
-- where conrelid='public.booking_line_notifications'::regclass
-- and conname='booking_line_notifications_kind_check';
-- 2) 主管綁定現況（查證 owner/主管是否已綁；只看 hint，不看 cipher）：
-- select organization_id, staff_user_id, line_user_id_hint, bound_at
-- from public.line_owner_recipients;
-- select r.organization_id, r.staff_id, m.display_name, m.role, r.status,
-- r.line_user_id_hint, (r.line_user_id_hash is not null) as has_hash
-- from public.line_staff_recipients r
-- left join public.staff_auth_memberships m
-- on m.organization_id = r.organization_id and m.user_id = r.staff_id
-- order by m.role, m.display_name;
-- 預期：至少一位 OWNER/MANAGER status=active 且 has_hash=true，
-- 或 line_owner_recipients 有一列（既有店長綁定）；
-- 兩者皆無 = 主管還沒綁，請到後台「預約審核」產生綁定碼綁定。
-- 3) 待審核與推播紀錄：
-- select count(*) as pending_count from public.appointments
-- where status='BOOKED' and approval_status='PENDING' and app_id like 'apt-member-%';
-- select kind, status, count(*) from public.booking_line_notifications
-- group by 1,2 order by 1,2;
-- 4) 客人已驗證綁定數（拒絕通知只送這些客人）：
-- select count(*) as verified_customers from public.line_customer_bindings
-- where verified is true and status='active' and confirmed_at is not null;

-- =====================================================================
-- Rollback 說明（不要直接整段跑；先做第 0 步）
-- 0) 先關推播：Vercel env BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_OPEN 改回
-- 非 "1" 並 redeploy，主管/員工/客人推播立即 fail-closed（記錄未發送）。
-- 1) kind check 還原前，必須先處理 MANAGER_NEW/CUSTOMER_REJECTED 紀錄
-- （刪除或保留但 then 無法還原 check）；一般不需要還原。
-- 2) grant/index/decide 回傳欄位保留無害；移除 grant 會讓 owner fallback
-- 與客人通知變 UNBOUND，不建議。
-- =====================================================================
