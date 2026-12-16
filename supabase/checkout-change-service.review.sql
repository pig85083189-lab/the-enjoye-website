-- 結帳換課程品項（Booking 專案 the-enjoye-beauty-os-production 專用，不要跑 Finance）
-- 目的：結帳草稿還沒收款前，允許把單一主課程換成另一堂課；
--       金額跟著新課程、付款與折扣清空重選、套票核銷選擇清空，
--       預約／預約課程明細／療程紀錄的課程一起同步（時間不動）。
-- 安全：函式只給 service_role 執行，後台 API 先驗證員工身分、
--       可結帳權限與門市範圍才呼叫；一般員工（STAFF）只能換
--       自己有資格的課程，店主／店長可換任一啟用中課程。
-- 失敗：任一檢查不過整支交易 rollback，草稿與預約都不會被改一半。

begin;

create or replace function public.change_checkout_service_v1(
  p_checkout_app_id text,
  p_expected_updated_at timestamptz,
  p_service_id uuid,
  p_actor_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draft public.checkout_drafts;
  v_service public.services;
  v_appointment public.appointments;
  v_item public.checkout_items;
  v_service_count integer;
  v_blocked_count integer;
  v_subtotal bigint;
  v_line_discount bigint;
  v_location_app text;
  v_booked_count integer;
begin
  select * into v_draft
  from public.checkout_drafts
  where app_id = p_checkout_app_id
  for update;
  if v_draft.id is null then
    raise exception '找不到結帳資料';
  end if;
  if v_draft.status not in ('OPEN', 'READY') then
    raise exception '已完成的結帳不能換課程';
  end if;
  if v_draft.updated_at is distinct from p_expected_updated_at then
    raise exception '資料已更新，請重新整理後再試';
  end if;
  if exists (
    select 1 from public.transactions
    where checkout_draft_id = v_draft.id and status = 'COMPLETED'
  ) then
    raise exception '這筆已經結帳，不能換課程';
  end if;

  select count(*) into v_service_count
  from public.checkout_items
  where checkout_draft_id = v_draft.id and type = 'SERVICE';
  if v_service_count <> 1 then
    raise exception '多課程結帳暫不能在此換課程，請通知主管';
  end if;
  select count(*) into v_blocked_count
  from public.checkout_items
  where checkout_draft_id = v_draft.id
    and type in ('PRODUCT', 'PACKAGE_PURCHASE', 'STORED_VALUE_TOP_UP');
  if v_blocked_count > 0 then
    raise exception '這張單有商品／套票／儲值品項，不能在此換課程';
  end if;
  select * into v_item
  from public.checkout_items
  where checkout_draft_id = v_draft.id and type = 'SERVICE'
  for update;
  if v_item.quantity <> 1 then
    raise exception '課程數量不是 1，暫不能在此換課程';
  end if;

  select * into v_service
  from public.services
  where id = p_service_id
    and organization_id = v_draft.organization_id
    and is_active = true;
  if v_service.id is null then
    raise exception '找不到這堂課程，或課程已停用';
  end if;
  if v_service.price_minor is null or v_service.price_minor < 0 then
    raise exception '這堂課程尚未設定價格，不能換';
  end if;

  if v_draft.appointment_id is not null then
    select * into v_appointment
    from public.appointments
    where id = v_draft.appointment_id
      and organization_id = v_draft.organization_id
    for update;
  end if;

  -- 一般員工只能換自己有資格的課程；店主／店長不受資格表限制。
  if coalesce(p_actor_role, '') not in ('OWNER', 'MANAGER', 'ADMIN')
     and v_appointment.id is not null then
    select app_id into v_location_app
    from public.locations where id = v_draft.location_id;
    if not exists (
      select 1
      from public.booking_staff_service_qualifications q
      where q.organization_id = v_draft.organization_id
        and q.location_id = v_location_app
        and q.staff_id = v_appointment.staff_id
        and q.service_id = v_service.id
    ) then
      raise exception '美容師不適用這堂課程，不能換';
    end if;
  end if;

  update public.checkout_items
  set reference_id = coalesce(nullif(v_service.app_id, ''), v_service.id::text),
      name_snapshot = v_service.name,
      unit_price_minor = v_service.price_minor,
      line_subtotal_minor = v_service.price_minor,
      discount_amount_minor = 0,
      line_total_minor = v_service.price_minor
  where id = v_item.id;

  -- 價格變了：付款、折扣、套票核銷選擇全部清空，員工重新確認。
  delete from public.checkout_payments where checkout_draft_id = v_draft.id;
  delete from public.checkout_discounts where checkout_draft_id = v_draft.id;

  select
    coalesce(sum(line_subtotal_minor), 0),
    coalesce(sum(discount_amount_minor), 0)
  into v_subtotal, v_line_discount
  from public.checkout_items
  where checkout_draft_id = v_draft.id;

  update public.checkout_drafts
  set subtotal_minor = v_subtotal,
      discount_total_minor = v_line_discount,
      total_minor = v_subtotal - v_line_discount,
      package_redemption = null,
      updated_at = clock_timestamp()
  where id = v_draft.id
  returning * into v_draft;

  -- 預約與療程紀錄同步新課程（開始／結束時間不動）。
  if v_appointment.id is not null then
    update public.appointments
    set service_id = v_service.id,
        updated_at = clock_timestamp()
    where id = v_appointment.id;

    select count(*) into v_booked_count
    from public.booking_appointment_services
    where appointment_id = v_appointment.id;
    if v_booked_count = 1 then
      update public.booking_appointment_services
      set service_id = v_service.id,
          name_snapshot = v_service.name,
          price_minor = v_service.price_minor,
          duration_minutes = v_service.duration_minutes
      where appointment_id = v_appointment.id;
    end if;
  end if;
  if v_draft.treatment_id is not null then
    update public.treatments
    set service_id = v_service.id
    where id = v_draft.treatment_id
      and organization_id = v_draft.organization_id;
  end if;

  return public.commerce_checkout_bundle(v_draft);
end;
$$;

revoke all on function public.change_checkout_service_v1(text, timestamptz, uuid, text)
  from public, anon, authenticated;
grant execute on function public.change_checkout_service_v1(text, timestamptz, uuid, text)
  to service_role;

commit;

-- 驗證（跑完看這段結果）：
select
  to_regprocedure('public.change_checkout_service_v1(text,timestamptz,uuid,text)') is not null
    as rpc_exists,
  has_function_privilege(
    'service_role',
    'public.change_checkout_service_v1(text,timestamptz,uuid,text)',
    'EXECUTE'
  ) as service_role_can_execute,
  has_function_privilege(
    'authenticated',
    'public.change_checkout_service_v1(text,timestamptz,uuid,text)',
    'EXECUTE'
  ) as authenticated_can_execute;

-- 回滾（需要時才跑，先關閉換課程入口再執行）：
-- drop function if exists public.change_checkout_service_v1(text, timestamptz, uuid, text);
