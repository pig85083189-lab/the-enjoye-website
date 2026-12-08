-- Keep historical and currently hidden qualifications when editing active courses.
create or replace function public.booking_staff_service_replace_v1(
  p_org uuid, p_location text, p_staff text, p_services uuid[]
)
returns void language plpgsql set search_path = '' as $qualification$
begin
  if p_services is null or cardinality(p_services) > 500 then
    raise exception 'INVALID_SERVICES';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org::text||':'||p_location||':'||p_staff,0));
  if not exists (
    select 1 from public.booking_staff_working_hours
    where organization_id = (select app_id from public.organizations where id = p_org)
      and location_id = p_location and staff_id = p_staff
  ) then raise exception 'STAFF_NOT_IN_LOCATION'; end if;
  if exists (
    select 1 from unnest(p_services) x(id)
    where x.id is null or not exists (
      select 1 from public.services s where s.id = x.id and s.organization_id = p_org and s.is_active
    )
  ) then raise exception 'INVALID_SERVICE'; end if;

  delete from public.booking_staff_service_qualifications q
  using public.services s
  where q.organization_id = p_org and q.location_id = p_location and q.staff_id = p_staff
    and s.id = q.service_id and s.organization_id = p_org and s.is_active
    and not (q.service_id = any(p_services));

  insert into public.booking_staff_service_qualifications (organization_id, location_id, staff_id, service_id)
  select p_org, p_location, p_staff, id from (select distinct unnest(p_services) id) chosen
  on conflict (organization_id, location_id, staff_id, service_id) do nothing;
end;
$qualification$;

revoke all on function public.booking_staff_service_replace_v1(uuid,text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.booking_staff_service_replace_v1(uuid,text,text,uuid[]) to service_role;
