begin;
alter table public.member_campaign_popups
  add column draft jsonb check (draft is null or jsonb_typeof(draft)='object'),
  add column revision uuid not null default gen_random_uuid();
commit;
