begin;
create table public.member_broadcast_push_subscriptions (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 line_subject_hash text not null check(line_subject_hash ~ '^[0-9a-f]{64}$'),
 endpoint text not null check(char_length(endpoint) between 1 and 2048),
 p256dh text not null check(char_length(p256dh) between 80 and 100),
 auth text not null check(char_length(auth) between 20 and 32),
 created_at timestamptz not null default now(),
 unique(organization_id,endpoint)
);
alter table public.member_broadcast_push_subscriptions enable row level security;
revoke all on public.member_broadcast_push_subscriptions from public,anon,authenticated;
grant select,insert,delete on public.member_broadcast_push_subscriptions to service_role;
create index member_broadcast_push_owner_idx on public.member_broadcast_push_subscriptions(organization_id,line_subject_hash);
commit;
