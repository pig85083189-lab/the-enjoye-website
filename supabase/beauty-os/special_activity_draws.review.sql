-- Review-only migration. No draw or payment activation.
begin;
create table public.special_activity_entitlements (
 id uuid primary key default gen_random_uuid(),
 activity_id uuid not null references public.special_activity_designs(id),
 member_id text not null check(length(member_id) between 1 and 200),
 grant_key uuid not null unique,
 granted integer not null check(granted between 1 and 100),
 used integer not null default 0 check(used>=0 and used<=granted),
 created_at timestamptz not null default now(),
 unique(activity_id,member_id),
 unique(id,activity_id,member_id)
);
create table public.special_activity_prize_inventory (
 id uuid primary key default gen_random_uuid(),
 activity_id uuid not null references public.special_activity_designs(id),
 name text not null check(length(btrim(name)) between 1 and 120),
 weight integer not null check(weight between 1 and 100000),
 initial_stock integer not null check(initial_stock between 0 and 100000),
 remaining integer not null check(remaining>=0 and remaining<=initial_stock),
 unique(id,activity_id)
);
create table public.special_activity_draw_records (
 id uuid primary key default gen_random_uuid(),
 activity_id uuid not null,
 member_id text not null,
 entitlement_id uuid not null,
 prize_id uuid not null,
 request_id uuid not null,
 prize_name text not null,
 created_at timestamptz not null default now(),
 foreign key(entitlement_id,activity_id,member_id) references public.special_activity_entitlements(id,activity_id,member_id),
 foreign key(prize_id,activity_id) references public.special_activity_prize_inventory(id,activity_id),
 unique(activity_id,member_id,request_id)
);
alter table public.special_activity_entitlements enable row level security;
alter table public.special_activity_prize_inventory enable row level security;
alter table public.special_activity_draw_records enable row level security;
revoke all on public.special_activity_entitlements,public.special_activity_prize_inventory,public.special_activity_draw_records from public,anon,authenticated,service_role;
-- No runtime writes or grants until transaction and identity review.
commit;
