-- Overview settings live in a separate organization-scoped row.
create table public.special_activity_overview_carousels (
  organization_id uuid primary key references public.organizations(id),
  draft jsonb not null default '{"slides":[],"seconds":5}'::jsonb
    check (jsonb_typeof(draft) = 'object' and jsonb_typeof(draft->'slides') = 'array'
      and jsonb_array_length(draft->'slides') <= 10),
  published jsonb
    check (published is null or (jsonb_typeof(published) = 'object'
      and jsonb_typeof(published->'slides') = 'array' and jsonb_array_length(published->'slides') <= 10)),
  revision uuid not null default gen_random_uuid(),
  published_at timestamptz
);

alter table public.special_activity_overview_carousels enable row level security;
revoke all on table public.special_activity_overview_carousels from public, anon, authenticated, service_role;
grant select, insert, update on table public.special_activity_overview_carousels to service_role;
