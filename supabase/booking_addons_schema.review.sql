begin;
create table public.booking_addons (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 name text not null check(length(trim(name)) between 1 and 120),
 description text not null default '' check(length(description)<=2000),
 image_url text,
 price_twd integer not null check(price_twd between 0 and 1000000),
 duration_minutes integer not null check(duration_minutes between 0 and 240),
 is_active boolean not null default false,
 online_enabled boolean not null default false,
 sort_order integer not null default 0,
 all_services boolean not null default false,
 unique(organization_id,id)
);
create table public.booking_addon_services (
 organization_id uuid not null,
 addon_id uuid not null,
 service_id uuid not null references public.services(id),
 primary key(organization_id,addon_id,service_id),
 foreign key(organization_id,addon_id) references public.booking_addons(organization_id,id)
);
create table public.booking_addon_staff (
 organization_id uuid not null,
 addon_id uuid not null,
 location_id text not null,
 staff_id text not null,
 primary key(organization_id,addon_id,location_id,staff_id),
 foreign key(organization_id,addon_id) references public.booking_addons(organization_id,id)
);
create table public.booking_appointment_addons (
 appointment_id uuid not null references public.appointments(id),
 addon_id uuid not null references public.booking_addons(id),
 name_snapshot text not null,
 price_twd integer not null check(price_twd>=0),
 duration_minutes integer not null check(duration_minutes>=0),
 primary key(appointment_id,addon_id)
);
alter table public.booking_addons enable row level security;
alter table public.booking_addon_services enable row level security;
alter table public.booking_addon_staff enable row level security;
alter table public.booking_appointment_addons enable row level security;
revoke all on public.booking_addons,public.booking_addon_services,public.booking_addon_staff,public.booking_appointment_addons from public,anon,authenticated;
grant select,insert,update,delete on public.booking_addons,public.booking_addon_services,public.booking_addon_staff to service_role;
grant select,insert on public.booking_appointment_addons to service_role;
commit;
