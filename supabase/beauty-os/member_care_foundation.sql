create table public.member_care_rules (
 organization_id uuid not null,
 kind text not null check (kind in ('appointment_reminder','post_treatment','next_care','birthday')),
 enabled boolean not null default false,
 local_time time not null default '09:00',
 delay_hours integer not null default 24 check (delay_hours between 1 and 168),
 title text not null check (char_length(btrim(title)) between 1 and 80),
 body text not null check (char_length(btrim(body)) between 1 and 500),
 enabled_at timestamptz,
 updated_at timestamptz not null default now(),
 primary key (organization_id,kind),
 check (not enabled or enabled_at is not null)
);
create table public.member_care_events (
 organization_id uuid not null,
 kind text not null,
 event_key text not null check (char_length(event_key) between 1 and 200),
 subject_hash text not null check (subject_hash ~ '^[a-f0-9]{64}$'),
 campaign_id uuid not null unique,
 created_at timestamptz not null default now(),
 primary key (organization_id,kind,event_key,subject_hash),
 foreign key (organization_id,kind) references public.member_care_rules(organization_id,kind)
);
alter table public.member_care_rules enable row level security;
alter table public.member_care_events enable row level security;
revoke all on public.member_care_rules,public.member_care_events from public,anon,authenticated;
grant select,insert,update on public.member_care_rules to service_role;
grant select,insert on public.member_care_events to service_role;
