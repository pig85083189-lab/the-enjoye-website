begin;

-- Introduction publishing is independent of activity designs and sale releases.
create table public.special_activity_introductions (
  activity_id uuid primary key references public.special_activity_designs(id) on delete cascade,
  organization_id uuid not null references public.organizations(id),
  revision uuid not null default gen_random_uuid(),
  draft_title text not null check (char_length(draft_title) <= 120),
  draft_html text not null check (char_length(draft_html) <= 150000),
  draft_updated_at timestamptz not null default now(),
  draft_updated_by text not null,
  published_title text check (char_length(published_title) between 1 and 120),
  published_html text check (char_length(published_html) between 1 and 150000),
  published_draft_revision uuid,
  published_at timestamptz,
  published_by text,
  check (num_nonnulls(published_title,published_html,published_draft_revision,published_at,published_by) in (0,5))
);
alter table public.special_activity_introductions enable row level security;
revoke all on public.special_activity_introductions from public,anon,authenticated,service_role;
grant select,insert,update on public.special_activity_introductions to service_role;

commit;
