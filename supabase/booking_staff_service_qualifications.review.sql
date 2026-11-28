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
commit;
