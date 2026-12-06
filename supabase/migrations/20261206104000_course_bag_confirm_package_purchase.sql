begin;

-- Kept private until checkout can compare the booking evidence with the
-- server-verified cross-project member and canonical course mapping.
create function public.course_bag_confirm_package_purchase(
  p_request uuid,p_member uuid,p_course uuid,p_sessions integer,p_amount bigint,
  p_receipt uuid,p_package uuid
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  held public.course_bag_package_purchases%rowtype;
begin
  select * into held from public.course_bag_package_purchases where request_id=p_request for update;
  if not found or p_receipt is null or p_package is null
    or (held.member_id,held.course_id,held.sessions,held.unit_price::bigint*held.sessions)
      is distinct from (p_member,p_course,p_sessions,p_amount)
    then raise exception 'course_bag_package_evidence_conflict'; end if;
  if held.booking_receipt_id is not null then
    if (held.booking_receipt_id,held.booking_package_id) is distinct from (p_receipt,p_package)
      then raise exception 'course_bag_package_evidence_conflict'; end if;
    return held.booking_package_id;
  end if;

  update public.course_bag_package_purchases set booking_receipt_id=p_receipt,booking_package_id=p_package
    where request_id=p_request;
  return p_package;
end;
$$;
revoke all on function public.course_bag_confirm_package_purchase(uuid,uuid,uuid,integer,bigint,uuid,uuid)
  from public,anon,authenticated,service_role;
commit;
