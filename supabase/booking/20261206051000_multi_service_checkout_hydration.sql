begin;
CREATE OR REPLACE FUNCTION public.hydrate_checkout_from_treatment(p_appointment_app_id text, p_treatment_app_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_apt public.appointments;
  v_trt public.treatments;
  v_svc public.services;
  v_staff_id text;
  v_draft public.checkout_drafts;
  v_item_subtotal bigint;
  v_addon_total bigint;
  v_now timestamptz := now();
begin
  if auth.uid() is null then
    raise exception '沒有權限結帳';
  end if;

  select * into v_apt
  from public.appointments
  where app_id = p_appointment_app_id
  limit 1 for update;
  if v_apt.id is null then
    raise exception '找不到結帳資料';
  end if;

  v_staff_id := public.assert_commerce_checkout_actor(v_apt.organization_id, v_apt.location_id);

  select * into v_trt
  from public.treatments
  where app_id = p_treatment_app_id
    and organization_id = v_apt.organization_id
  limit 1;
  if v_trt.id is null then
    raise exception '找不到結帳資料';
  end if;
  if v_trt.status <> 'COMPLETED' then
    raise exception '療程尚未完成，無法結帳';
  end if;
  if v_apt.status in ('CANCELLED', 'NO_SHOW', 'DRAFT') then
    raise exception '此預約無法結帳';
  end if;
  if v_trt.appointment_id is distinct from v_apt.id
     or v_trt.customer_id is distinct from v_apt.customer_id
     or v_trt.location_id is distinct from v_apt.location_id
     or v_trt.organization_id is distinct from v_apt.organization_id then
    raise exception '沒有權限結帳';
  end if;

  select * into v_svc
  from public.services
  where id = v_apt.service_id
    and organization_id = v_apt.organization_id;
  if v_svc.id is null then
    raise exception '找不到結帳資料';
  end if;
  if v_svc.price_minor is null then
    raise exception '服務價格尚未設定，無法結帳';
  end if;
  if v_svc.price_minor < 0 then
    raise exception '服務價格尚未設定，無法結帳';
  end if;

  select * into v_draft
  from public.checkout_drafts
  where organization_id = v_apt.organization_id
    and appointment_id = v_apt.id
    and status in ('OPEN', 'READY')
  order by created_at
  limit 1
  for update;

  if v_draft.id is not null then
    return public.commerce_checkout_bundle(v_draft);
  end if;

  select * into v_draft
  from public.checkout_drafts
  where organization_id = v_apt.organization_id
    and appointment_id = v_apt.id
    and status = 'COMPLETED'
  order by created_at desc
  limit 1;

  if v_draft.id is not null then
    return public.commerce_checkout_bundle(v_draft);
  end if;

  select coalesce(sum(price_minor), v_svc.price_minor) into v_item_subtotal
  from public.booking_appointment_services where appointment_id=v_apt.id;
  select coalesce(sum(price_twd::bigint),0) into v_addon_total from public.booking_appointment_addons where appointment_id=v_apt.id;
  insert into public.checkout_drafts (
    organization_id,
    location_id,
    customer_id,
    appointment_id,
    treatment_id,
    app_id,
    subtotal_minor,
    discount_total_minor,
    total_minor,
    currency,
    status,
    created_by_staff_id,
    created_at,
    updated_at
  ) values (
    v_apt.organization_id,
    v_apt.location_id,
    v_apt.customer_id,
    v_apt.id,
    v_trt.id,
    'chk-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 14),
    v_item_subtotal+v_addon_total,
    0,
    v_item_subtotal+v_addon_total,
    'TWD',
    'OPEN',
    v_staff_id,
    v_now,
    v_now
  )
  returning * into v_draft;

  insert into public.checkout_items (
    organization_id, checkout_draft_id, app_id, type, reference_id,
    name_snapshot, unit_price_minor, quantity, line_subtotal_minor,
    discount_amount_minor, line_total_minor, sort_order
  )
  select v_apt.organization_id, v_draft.id,
    'cli-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 14),
    'SERVICE', line.reference_id, line.name_snapshot, line.price_minor, 1,
    line.price_minor, 0, line.price_minor, line.position
  from (
    select coalesce(nullif(s.app_id,''),s.id::text) as reference_id,
      booked.name_snapshot, booked.price_minor, booked.position
    from public.booking_appointment_services booked
    join public.services s on s.id=booked.service_id and s.organization_id=v_apt.organization_id
    where booked.appointment_id=v_apt.id
    union all
    select v_svc.app_id, v_svc.name, v_svc.price_minor, 0
    where not exists (
      select 1 from public.booking_appointment_services where appointment_id=v_apt.id
    )
  ) line;

  insert into public.checkout_items(organization_id,checkout_draft_id,app_id,type,reference_id,name_snapshot,unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)
  select v_apt.organization_id,v_draft.id,'cli-addon-'||replace(gen_random_uuid()::text,'-',''),'CUSTOM','booking-addon:'||addon_id::text,name_snapshot,price_twd,1,price_twd,0,price_twd,100 + row_number() over(order by addon_id)::integer
  from public.booking_appointment_addons where appointment_id=v_apt.id;
  return public.commerce_checkout_bundle(v_draft);
exception
  when unique_violation then
    select * into v_draft
    from public.checkout_drafts
    where organization_id = v_apt.organization_id
      and appointment_id = v_apt.id
      and status in ('OPEN', 'READY', 'COMPLETED')
    order by created_at
    limit 1;
    if v_draft.id is null then
      raise;
    end if;
    return public.commerce_checkout_bundle(v_draft);
end;
$function$;
commit;
