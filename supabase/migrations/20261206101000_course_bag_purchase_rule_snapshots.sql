begin;
alter table public.course_bag_award_drafts add column purchase_rules jsonb not null
  default '{"1440":{"limit":20,"mode":"cumulative"},"1340":{"limit":20,"mode":"cumulative"},"1240":{"limit":20,"mode":"cumulative"},"1140":{"limit":20,"mode":"cumulative"}}'::jsonb;
-- Previously locked candidates and sold snapshots keep their old behavior.
-- Saving the draft again creates a fresh revision.
create or replace function public.course_bag_prepare_release_candidate(p_actor text,p_courses jsonb)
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
    'weight',p.weight,'initialStock',p.initial_stock,'courses',draft.courses,
    'purchaseRule',draft.purchase_rules->v.price::text) order by v.price desc)
    into snapshot
    from public.special_activity_prize_inventory p
    join (values ('$1,440',1440,40),('$1,340',1340,30),('$1,240',1240,20),('$1,140',1140,10))
      v(label,price,stock) on v.label=p.name and v.stock=p.initial_stock and v.stock=p.weight
    where p.activity_id=activity;
  if coalesce(jsonb_array_length(snapshot),0)<>4
    or (select count(*) from public.special_activity_prize_inventory where activity_id=activity)<>4
    or (select count(distinct item->>'coursePrice') from jsonb_array_elements(snapshot) item)<>4
  then raise exception 'course_bag_prize_snapshot_invalid'; end if;
  if exists (
    select 1 from jsonb_array_elements(snapshot) e
    where jsonb_typeof(e->'purchaseRule'->'limit') is distinct from 'number'
      or coalesce(e->'purchaseRule'->>'limit','') !~ '^[1-9][0-9]{0,8}$'
      or coalesce(e->'purchaseRule'->>'mode','') not in ('once','cumulative')
  ) then raise exception 'course_bag_purchase_rules_invalid'; end if;
  insert into public.course_bag_release_candidates(activity_id,rule_version,course_snapshot,prize_snapshot,
    usage_rules,draft_updated_at,prepared_by)
  values(activity,current_version,draft.courses,snapshot,jsonb_build_object(
    'addOnsChargedSeparately',true,'maxPerCourseLine',1,'transferable',false,
    'stackable',false,'awardExpires',false,'drawDays',30,'purchaseRuleVersion',1),draft.updated_at,p_actor)
  on conflict(activity_id,rule_version,draft_updated_at) do nothing;
  select * into strict entry from public.course_bag_release_candidates
    where activity_id=activity and rule_version=current_version and draft_updated_at=draft.updated_at;
  return jsonb_build_object('id',entry.id,'ruleVersion',entry.rule_version,'preparedAt',entry.prepared_at);
end;
$$;
commit;
