begin;

-- 自製票券串接（第二步）：票券庫、活動遊戲、會員票券包。
-- 新增專用表，不改舊特殊活動／福袋表，不碰正在販售的活動與獎池。
-- 存取一律經店員伺服器（service_role），並在 API 依登入店家組織隔離。

create table if not exists public.ticket_definitions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  kind text not null check (kind in ('stored_value', 'product', 'course')),
  name text not null check (char_length(name) between 1 and 60),
  pay_rate integer check (pay_rate is null or pay_rate between 1 and 99),
  session_price integer check (session_price is null or session_price between 1 and 100000),
  applies_to jsonb not null default '[]'::jsonb check (jsonb_typeof(applies_to) = 'array'),
  usage_limit integer check (usage_limit is null or usage_limit between 1 and 9999),
  expires_on date,
  stock integer not null default 0 check (stock between 0 and 100000),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ticket_definitions_org_idx
  on public.ticket_definitions (organization_id, updated_at desc);

create table if not exists public.ticket_game_activities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  name text not null check (char_length(name) between 1 and 80),
  game_type text not null default 'buy_bag_draw'
    check (game_type in ('buy_bag_draw', 'wheel', 'scratch', 'direct')),
  status text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  participation text not null check (char_length(participation) between 1 and 200),
  bag_price integer check (bag_price is null or bag_price between 0 and 1000000),
  top_up_amount integer check (top_up_amount is null or top_up_amount between 0 and 1000000),
  starts_on date,
  ends_on date,
  prizes jsonb not null default '[]'::jsonb check (jsonb_typeof(prizes) = 'array'),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starts_on is null or ends_on is null or starts_on <= ends_on)
);
create index if not exists ticket_game_activities_org_idx
  on public.ticket_game_activities (organization_id, updated_at desc);

create table if not exists public.ticket_wallet_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  member_key text not null check (char_length(member_key) between 1 and 120),
  ticket_definition_id uuid not null references public.ticket_definitions(id),
  activity_id uuid references public.ticket_game_activities(id),
  status text not null default 'available'
    check (status in ('available', 'used', 'returned', 'expired')),
  remaining_uses integer check (remaining_uses is null or remaining_uses >= 0),
  payment_reference text check (payment_reference is null or char_length(payment_reference) <= 120),
  issued_by text,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index if not exists ticket_wallet_org_member_idx
  on public.ticket_wallet_entries (organization_id, member_key, created_at desc);
create index if not exists ticket_wallet_activity_idx
  on public.ticket_wallet_entries (activity_id, ticket_definition_id);

alter table public.ticket_definitions enable row level security;
alter table public.ticket_game_activities enable row level security;
alter table public.ticket_wallet_entries enable row level security;

revoke all on public.ticket_definitions from public, anon, authenticated;
revoke all on public.ticket_game_activities from public, anon, authenticated;
revoke all on public.ticket_wallet_entries from public, anon, authenticated;
grant select, insert, update, delete on public.ticket_definitions to service_role;
grant select, insert, update, delete on public.ticket_game_activities to service_role;
grant select, insert, update, delete on public.ticket_wallet_entries to service_role;

commit;
