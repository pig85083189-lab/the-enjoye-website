create table if not exists public.special_activity_designs (
id uuid primary key default gen_random_uuid(),
organization_id uuid not null,
title text not null check (char_length(btrim(title)) between 1 and 120),
draft jsonb not null default '{}'::jsonb check (jsonb_typeof(draft)='object' and octet_length(draft::text)<=200000),
published_design jsonb check (published_design is null or (jsonb_typeof(published_design)='object' and octet_length(published_design::text)<=200000)),
status text not null default 'draft' check (status in ('draft','published','paused','archived')),
created_at timestamptz not null default now(),
updated_at timestamptz not null default now(),
check (status<>'published' or published_design is not null)
);
alter table public.special_activity_designs enable row level security;
revoke all on public.special_activity_designs from public,anon,authenticated;
grant select,insert,update on public.special_activity_designs to service_role;
create index if not exists special_activity_designs_org_status on public.special_activity_designs(organization_id,status);