begin;

-- 新票券結帳核銷：儲值券綁定金額 + 核銷紀錄（退回票券依據）。
-- 只加欄位與新表，不改舊特殊活動／福袋表，不刪任何資料。
-- 存取一律經店員伺服器（service_role），API 依登入店家組織隔離。

alter table public.ticket_wallet_entries
  add column if not exists remaining_balance integer
  check (remaining_balance is null or remaining_balance >= 0);

create table if not exists public.ticket_redemptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  wallet_entry_id uuid not null references public.ticket_wallet_entries(id),
  member_key text not null check (char_length(member_key) between 1 and 120),
  checkout_reference text not null check (char_length(checkout_reference) between 1 and 120),
  kind text not null check (kind in ('stored_value', 'product', 'course')),
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  original_total integer not null check (original_total >= 0),
  discount_total integer not null,
  payable_total integer not null check (payable_total >= 0),
  uses_consumed integer not null default 0 check (uses_consumed >= 0),
  balance_consumed integer not null default 0 check (balance_consumed >= 0),
  status text not null default 'redeemed' check (status in ('redeemed', 'returned')),
  created_by text,
  created_at timestamptz not null default now(),
  returned_by text,
  returned_at timestamptz,
  unique (organization_id, checkout_reference)
);
create index if not exists ticket_redemptions_org_idx
  on public.ticket_redemptions (organization_id, created_at desc);
create index if not exists ticket_redemptions_wallet_idx
  on public.ticket_redemptions (wallet_entry_id, created_at desc);

alter table public.ticket_redemptions enable row level security;
revoke all on public.ticket_redemptions from public, anon, authenticated;
grant select, insert, update, delete on public.ticket_redemptions to service_role;

commit;
