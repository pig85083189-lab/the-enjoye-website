-- Review migration; do not apply before booking integration is verified.
begin;
create table if not exists public.booking_staff_service_qualifications (
 organization_id uuid not null,
 location_id text not null,
 staff_id text not null,
 service_id uuid not null references public.services(id) on delete cascade,
 updated_at timestamptz not null default now(),
 primary key (organization_id,location_id,staff_id,service_id),
 check (length(staff_id) between 1 and 128),
 check (length(location_id) between 1 and 128)
);
alter table public.booking_staff_service_qualifications enable row level security;
revoke all on public.booking_staff_service_qualifications from public,anon,authenticated;
grant select,insert,update,delete on public.booking_staff_service_qualifications to service_role;
create or replace function public.booking_staff_service_replace_v1(p_org uuid,p_location text,p_staff text,p_services uuid[])
returns void language plpgsql set search_path = '' as $qualification$
begin
 if p_services is null or cardinality(p_services)>500 then raise exception 'INVALID_SERVICES'; end if;
 if not exists(select 1 from public.booking_staff_working_hours where organization_id=(select app_id from public.organizations where id=p_org) and location_id=p_location and staff_id=p_staff) then raise exception 'STAFF_NOT_IN_LOCATION'; end if;
 if exists(select 1 from unnest(p_services) x(id) where x.id is null or not exists(select 1 from public.services s where s.id=x.id and s.organization_id=p_org and s.is_active)) then raise exception 'INVALID_SERVICE'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org::text||':'||p_location||':'||p_staff,0));
 delete from public.booking_staff_service_qualifications where organization_id=p_org and location_id=p_location and staff_id=p_staff;
 insert into public.booking_staff_service_qualifications(organization_id,location_id,staff_id,service_id) select p_org,p_location,p_staff,id from (select distinct unnest(p_services) id) q;
end; $qualification$;
revoke all on function public.booking_staff_service_replace_v1(uuid,text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.booking_staff_service_replace_v1(uuid,text,text,uuid[]) to service_role;
commit;
