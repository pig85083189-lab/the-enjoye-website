begin;
create table public.course_bag_release_candidates (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.special_activity_designs(id)
    check(activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'),
  rule_version integer not null,
  course_snapshot jsonb not null,
  prize_snapshot jsonb not null,
  usage_rules jsonb not null,
  draft_updated_at timestamptz not null,
  prepared_by text not null,
  prepared_at timestamptz not null default clock_timestamp(),
  unique(activity_id,rule_version,draft_updated_at),
  foreign key(activity_id,rule_version)
    references public.special_activity_qualification_versions(activity_id,version)
);
alter table public.course_bag_release_candidates enable row level security;
revoke all on public.course_bag_release_candidates from public,anon,authenticated,service_role;

create function public.course_bag_prepare_release_candidate(p_actor text,p_courses jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  draft public.course_bag_award_drafts%rowtype;
  current_version integer;
  entry public.course_bag_release_candidates%rowtype;
  snapshot jsonb;
begin
  if nullif(btrim(p_actor),'') is null then raise exception 'course_bag_actor_required'; end if;
  perform 1 from public.special_activity_designs where id=activity
    and organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' for update;
  if not found then raise exception 'course_bag_activity_unavailable'; end if;
  select * into draft from public.course_bag_award_drafts where activity_id=activity for share;
  if not found then raise exception 'course_bag_courses_required'; end if;
  if draft.courses is distinct from p_courses then raise exception 'course_bag_courses_changed'; end if;
  select max(version) into current_version from public.special_activity_qualification_versions where activity_id=activity;
  if current_version is null then raise exception 'course_bag_rule_required'; end if;

  select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'coursePrice',v.price,
    'weight',p.weight,'initialStock',p.initial_stock,'courses',draft.courses) order by v.price desc)
    into snapshot
    from public.special_activity_prize_inventory p
    join (values ('$1,440',1440,40),('$1,340',1340,30),('$1,240',1240,20),('$1,140',1140,10))
      v(label,price,stock) on v.label=p.name and v.stock=p.initial_stock and v.stock=p.weight
    where p.activity_id=activity;
  if coalesce(jsonb_array_length(snapshot),0)<>4
    or (select count(*) from public.special_activity_prize_inventory where activity_id=activity)<>4
    or (select count(distinct item->>'coursePrice') from jsonb_array_elements(snapshot) item)<>4
  then raise exception 'course_bag_prize_snapshot_invalid'; end if;
  insert into public.course_bag_release_candidates(activity_id,rule_version,course_snapshot,prize_snapshot,
    usage_rules,draft_updated_at,prepared_by)
  values(activity,current_version,draft.courses,snapshot,jsonb_build_object(
    'addOnsChargedSeparately',true,'maxPerCourseLine',1,'transferable',false,
    'stackable',false,'awardExpires',false,'drawDays',30),draft.updated_at,p_actor)
  on conflict(activity_id,rule_version,draft_updated_at) do nothing;
  select * into strict entry from public.course_bag_release_candidates
    where activity_id=activity and rule_version=current_version and draft_updated_at=draft.updated_at;
  return jsonb_build_object('id',entry.id,'ruleVersion',entry.rule_version,'preparedAt',entry.prepared_at);
end;
$$;
revoke all on function public.course_bag_prepare_release_candidate(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_prepare_release_candidate(text,jsonb) to service_role;
-- Internal release operation: an explicit approved terms document and
-- candidate are required. Publishing a snapshot never activates the SKU.
create function public.course_bag_finalize_release_candidate(
  p_candidate uuid,p_terms_version text,p_approved_terms text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  candidate public.course_bag_release_candidates%rowtype;
  previous public.course_bag_release_versions%rowtype;
  release_id uuid;
begin
  if nullif(btrim(p_terms_version),'') is null or nullif(btrim(p_approved_terms),'') is null
  then raise exception 'course_bag_approved_terms_required'; end if;
  select * into candidate from public.course_bag_release_candidates where id=p_candidate;
  if not found then raise exception 'course_bag_candidate_unavailable'; end if;
  -- Same lock order as standalone bag checkout.
  perform 1 from public.products where id='5f915847-d724-44b9-b07e-06f94b1ef813'
    and organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' and not is_active for update;
  if not found then raise exception 'course_bag_product_must_be_inactive'; end if;
  perform 1 from public.special_activity_designs where id=candidate.activity_id for update;
  if candidate.rule_version is distinct from (select max(version) from public.special_activity_qualification_versions
    where activity_id=candidate.activity_id)
  then raise exception 'course_bag_rule_changed'; end if;
  select * into previous from public.course_bag_release_versions
    where activity_id=candidate.activity_id and rule_version=candidate.rule_version limit 1;
  if found then
    if previous.id<>p_candidate or previous.terms_version<>p_terms_version
      or previous.terms_snapshot<>p_approved_terms then raise exception 'course_bag_release_already_exists'; end if;
    return previous.id;
  end if;
  insert into public.course_bag_release_versions(id,activity_id,rule_version,terms_version,terms_snapshot,prize_pool_snapshot,capacity)
  values(p_candidate,candidate.activity_id,candidate.rule_version,p_terms_version,p_approved_terms,candidate.prize_snapshot,100)
  returning id into release_id;
  return release_id;
end;
$$;
revoke all on function public.course_bag_finalize_release_candidate(uuid,text,text)
  from public,anon,authenticated,service_role;
commit;
