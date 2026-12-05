begin;

create function public.staff_booking_submit_services_v1(
  p_organization_id uuid, p_customer_id uuid, p_location_id uuid,
  p_service_ids uuid[], p_staff_id text, p_start timestamptz,
  p_request_key uuid, p_fingerprint text, p_addon_ids uuid[],
  p_actor text, p_customer_note text, p_internal_note text
) returns uuid language plpgsql set search_path = '' as $$
declare
  v_appointment_id uuid;
begin
  if p_actor is null or length(coalesce(p_customer_note, '')) > 500
     or length(coalesce(p_internal_note, '')) > 500
     or not exists (
       select 1 from public.organizations o
       join public.locations l on l.organization_id = o.id
       join public.staff_auth_memberships m on m.organization_id = o.app_id
       join public.staff_auth_membership_locations ml
         on ml.membership_id = m.id and ml.location_id = l.app_id
       where o.id = p_organization_id and l.id = p_location_id
         and l.is_active and m.user_id = p_actor and m.is_active
         and m.role in ('OWNER','MANAGER','STAFF','RECEPTIONIST')
     ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  v_appointment_id := public.member_booking_submit_services_v1(
    p_organization_id, p_customer_id, p_location_id, p_service_ids,
    p_staff_id, p_start, p_request_key, p_fingerprint, p_addon_ids
  );

  -- Preserve later edits when the same creation request is retried.
  update public.appointments
  set customer_note = nullif(p_customer_note, ''),
      internal_note = nullif(p_internal_note, ''),
      created_by = p_actor,
      updated_by = p_actor
  where id = v_appointment_id and organization_id = p_organization_id
    and created_by is null;

  return v_appointment_id;
end;
$$;

revoke all on function public.staff_booking_submit_services_v1(
  uuid,uuid,uuid,uuid[],text,timestamptz,uuid,text,uuid[],text,text,text
) from public,anon,authenticated;
grant execute on function public.staff_booking_submit_services_v1(
  uuid,uuid,uuid,uuid[],text,timestamptz,uuid,text,uuid[],text,text,text
) to service_role;

commit;
