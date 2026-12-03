begin;
create table public.member_broadcast_push_subscriptions (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 line_subject_hash text not null check (line_subject_hash ~ '^[0-9a-f]{64}$'),
 endpoint text not null unique check (char_length(endpoint) between 1 and 2048 and endpoint like 'https://%'),
 p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
 auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
 created_at timestamptz not null default now()
);
create index member_broadcast_push_recipient_idx on public.member_broadcast_push_subscriptions(organization_id,line_subject_hash,id);
alter table public.member_broadcast_push_subscriptions enable row level security;
revoke all on public.member_broadcast_push_subscriptions from public,anon,authenticated;
grant select,insert,delete on public.member_broadcast_push_subscriptions to service_role;
commit;
