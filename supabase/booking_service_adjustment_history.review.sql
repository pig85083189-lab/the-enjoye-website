begin;
create table public.booking_service_adjustment_history (
 id uuid primary key default gen_random_uuid(),
 appointment_id uuid not null references public.appointments(id),
 organization_id uuid not null references public.organizations(id),
 actor_staff_id text not null check(length(trim(actor_staff_id))>0),
 request_id uuid not null,
 before_snapshot jsonb not null check(jsonb_typeof(before_snapshot)='object'),
 after_snapshot jsonb not null check(jsonb_typeof(after_snapshot)='object'),
 reason text not null default '' check(length(reason)<=500),
 created_at timestamptz not null default now(),
 unique(appointment_id,request_id)
);
create index booking_service_adjustment_history_appointment_idx on public.booking_service_adjustment_history(appointment_id,created_at,id);
alter table public.booking_service_adjustment_history enable row level security;
revoke all on public.booking_service_adjustment_history from public,anon,authenticated,service_role;
grant select,insert on public.booking_service_adjustment_history to service_role;
commit;