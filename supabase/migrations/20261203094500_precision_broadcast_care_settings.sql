begin;
create table public.precision_broadcast_care_settings (
 organization_id uuid primary key references public.organizations(id),
 post_treatment_days integer not null default 2 check(post_treatment_days between 0 and 365),
 post_treatment_enabled boolean not null default true,
 inactive_days integer not null default 30 check(inactive_days between 0 and 365),
 inactive_enabled boolean not null default true,
 post_consultation_days integer not null default 3 check(post_consultation_days between 0 and 365),
 post_consultation_enabled boolean not null default true,
 recommended_date_days integer not null default 0 check(recommended_date_days between 0 and 365),
 recommended_date_enabled boolean not null default true,
 package_expiry_days integer not null default 14 check(package_expiry_days between 0 and 365),
 package_expiry_enabled boolean not null default true,
 updated_at timestamptz not null default now()
);
alter table public.precision_broadcast_care_settings enable row level security;
revoke all on public.precision_broadcast_care_settings from public,anon,authenticated;
grant select,insert,update on public.precision_broadcast_care_settings to service_role;
insert into public.precision_broadcast_care_settings(organization_id) values ('62bd49b6-a4c3-4da1-b53e-4746923685f1');
commit;