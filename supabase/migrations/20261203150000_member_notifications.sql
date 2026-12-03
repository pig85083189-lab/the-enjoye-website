begin;
create table public.member_broadcast_inbox (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 line_subject_hash text not null check (line_subject_hash ~ '^[0-9a-f]{64}$'),
 campaign_id uuid not null,
 title text not null check (char_length(title) between 1 and 120),
 body text not null check (char_length(body) between 1 and 2000),
 created_at timestamptz not null default now(),
 read_at timestamptz,
 unique(organization_id,line_subject_hash,campaign_id)
);
create index member_broadcast_inbox_recipient_idx on public.member_broadcast_inbox(organization_id,line_subject_hash,created_at desc,id);
alter table public.member_broadcast_inbox enable row level security;
revoke all on public.member_broadcast_inbox from public,anon,authenticated;
grant select,insert on public.member_broadcast_inbox to service_role;
grant update(read_at) on public.member_broadcast_inbox to service_role;
commit;
