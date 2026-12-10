begin;

create table public.special_activity_prize_presentations (
  activity_id uuid primary key references public.special_activity_designs(id) on delete cascade,
  organization_id uuid not null,
  revision uuid not null,
  settings jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.special_activity_prize_presentations enable row level security;
revoke all on public.special_activity_prize_presentations from public, anon, authenticated;
grant select, insert, update on public.special_activity_prize_presentations to service_role;

create function public.special_activity_course_wallet_prize_display()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'version', v.version,
    'display', a.published_design->'topUpTierDisplay',
    'configuration', jsonb_build_object('topUpTiers', (
      select jsonb_agg(jsonb_build_object(
        'poolId', t.tier->'poolId', 'minimum', t.tier->'minimum',
        'maximum', t.tier->'maximum', 'price', t.tier->'price',
        'prizes', (select jsonb_agg(jsonb_build_object(
          'name', p.prize->'name',
          'policy', jsonb_build_object(
            'type', p.prize->'policy'->'type', 'topUpOnly', p.prize->'policy'->'topUpOnly',
            'amount', p.prize->'policy'->'amount')) order by p.position)
          from jsonb_array_elements(t.tier->'prizes') with ordinality as p(prize, position))
      ) order by t.position)
      from jsonb_array_elements(v.configuration->'topUpTiers') with ordinality as t(tier, position)
    ))
  )
  from public.special_activity_designs a
  join public.special_activity_qualification_versions v on v.activity_id = a.id
    and to_jsonb(v.version) = a.published_design->'topUpDisplayVersion'
  where a.id = 'd2d3351d-116b-4e9c-983e-6d6a9b1684be'
    and a.organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
    and a.status in ('published', 'paused')
    and jsonb_typeof(v.configuration->'topUpTiers') = 'array'
$$;

revoke all on function public.special_activity_course_wallet_prize_display() from public, anon, authenticated;
grant execute on function public.special_activity_course_wallet_prize_display() to service_role;

commit;
