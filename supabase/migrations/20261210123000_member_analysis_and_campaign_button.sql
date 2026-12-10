begin;

create table public.member_daily_card_analysis (
  organization_id uuid not null references public.organizations(id),
  card_id text not null check (card_id ~ '^[a-zA-Z0-9_-]{1,80}$'),
  revision uuid not null,
  draft_title text not null default '' check (char_length(draft_title) <= 120),
  draft_html text not null default '' check (char_length(draft_html) <= 150000),
  draft_updated_at timestamptz not null,
  draft_updated_by text not null,
  published_title text check (char_length(published_title) <= 120),
  published_html text check (char_length(published_html) <= 150000),
  published_at timestamptz,
  published_by text,
  published_draft_revision uuid,
  primary key (organization_id, card_id)
);
alter table public.member_daily_card_analysis enable row level security;
revoke all on public.member_daily_card_analysis from public, anon, authenticated;
grant select, insert, update on public.member_daily_card_analysis to service_role;

alter table public.member_campaign_popups
  add column show_button boolean not null default true;

commit;
