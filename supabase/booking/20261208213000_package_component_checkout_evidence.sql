begin;

-- Use the existing fenced Booking settlement and receipt snapshot. Keep
-- package requests separate from promotion requests sharing that fence.
create function public.package_component_prepare_booking(p_checkout uuid,p_draft uuid,p_actor uuid,
  p_customer uuid,p_revision timestamptz,p_request jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare actual uuid;
begin
  if p_request->>'purpose' is distinct from 'package-components' then
    raise exception 'package_component_booking_purpose';
  end if;
  actual:=public.special_activity_prepare_treatment_checkout(
    p_checkout,p_draft,p_actor,p_customer,p_revision,p_request);
  if actual is distinct from p_checkout or not exists(select from public.special_activity_treatment_booking
    where id=actual and request=p_request) then raise exception 'package_component_booking_conflict'; end if;
  return actual;
end;
$$;
revoke all on function public.package_component_prepare_booking(uuid,uuid,uuid,uuid,timestamptz,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.package_component_prepare_booking(uuid,uuid,uuid,uuid,timestamptz,jsonb) to service_role;

commit;
