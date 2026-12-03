begin;
create table public.precision_broadcast_care_completions (
 organization_id uuid not null references public.organizations(id),
 customer_id uuid not null references public.customers(id),
 reason text not null check (reason in ('post_treatment','inactive','post_consultation','recommended_date','package_expiry')),
 source_key text not null check (char_length(source_key) between 1 and 160),
 completed_at timestamptz not null default now(),
 completed_by text not null check (char_length(completed_by) between 1 and 160),
 primary key (organization_id,customer_id,reason,source_key)
);
alter table public.precision_broadcast_care_completions enable row level security;
revoke all on public.precision_broadcast_care_completions from public, anon, authenticated;
grant select, insert on public.precision_broadcast_care_completions to service_role;
commit;
