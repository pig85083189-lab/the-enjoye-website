begin;

alter table public.course_bag_release_versions
  add column editor_settings jsonb,
  drop constraint course_bag_one_release_per_rule;
create unique index course_bag_one_legacy_release_per_rule
  on public.course_bag_release_versions(activity_id,rule_version) where editor_settings is null;
alter table public.special_activity_prize_inventory add column course_bag_release_id uuid
  references public.course_bag_release_versions(id);
alter table public.course_bag_checkout_reservations
  drop constraint course_bag_checkout_reservations_check,
  add constraint course_bag_checkout_reservations_valid_award_price
    check (award_price between 1 and 999999 and award_price<=original_price);
alter table public.course_bag_package_purchases
  drop constraint course_bag_package_purchases_unit_price_check,
  add constraint course_bag_package_purchases_valid_unit_price check (unit_price between 1 and 999999);

create table public.course_bag_custom_award_drafts (
  activity_id uuid primary key references public.special_activity_designs(id),
  revision uuid not null default gen_random_uuid(),
  settings jsonb not null,
  candidate_id uuid references public.course_bag_release_candidates(id),
  changed_by text not null,
  changed_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_custom_award_drafts enable row level security;
revoke all on public.course_bag_custom_award_drafts from public,anon,authenticated,service_role;

create function public.course_bag_valid_snapshot_price(p_settings jsonb,p_award jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(jsonb_typeof(p_award->'coursePrice')='number' and case when p_settings is null then
    p_award->>'coursePrice' in ('1140','1240','1340','1440')
    else p_award->>'coursePrice' ~ '^[1-9][0-9]{0,5}$' end,false);
$$;
revoke all on function public.course_bag_valid_snapshot_price(jsonb,jsonb) from public,anon,authenticated,service_role;

-- The editor prepares new rounds without changing any existing inventory rows.
-- The activity lock and global 100-bag limit continue to cover all releases.
create function public.course_bag_custom_award_editor(
  p_action text,p_actor text,p_revision uuid default null,p_settings jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  org constant uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  bag constant uuid := '5f915847-d724-44b9-b07e-06f94b1ef813';
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  draft public.course_bag_custom_award_drafts%rowtype;
  candidate public.course_bag_release_candidates%rowtype;
  sku public.products%rowtype;
  sale public.course_bag_sale_control%rowtype;
  previous public.course_bag_release_versions%rowtype;
  settings jsonb;
  snapshot jsonb;
  item jsonb;
  course jsonb;
  sold integer;
  total integer;
  qualification integer;
  terms_version text;
  terms text;
begin
  if coalesce(length(btrim(p_actor)),0) not between 1 and 200
    or p_action is null or p_action not in ('read','save','lock','approve') then
    raise exception 'course_bag_editor_invalid';
  end if;

  -- Match the product checkout and sale control lock order.
  if p_action='approve' then
    select * into strict sku from public.products where id=bag and organization_id=org for update;
  end if;
  if p_action<>'read' then
    perform 1 from public.special_activity_designs where id=activity and organization_id=org for update;
    if not found then raise exception 'course_bag_activity_unavailable'; end if;
  end if;
  select * into sale from public.course_bag_sale_control where activity_id=activity;
  select * into previous from public.course_bag_release_versions where id=sale.release_id and activity_id=activity;
  select * into draft from public.course_bag_custom_award_drafts where activity_id=activity;

  if p_action<>'read' and p_revision is distinct from draft.revision then
    raise exception 'course_bag_editor_stale';
  end if;

  if p_action='save' then
    if jsonb_typeof(p_settings) is distinct from 'object'
      or length(btrim(coalesce(p_settings->>'title',''))) not between 1 and 120
      or length(coalesce(p_settings->>'subtitle',''))>240
      or jsonb_typeof(p_settings->'drawDays') is distinct from 'number'
      or coalesce(p_settings->>'drawDays','') !~ '^([1-9]|[12][0-9]|30)$'
      or jsonb_typeof(p_settings->'awards') is distinct from 'array'
      then raise exception 'course_bag_editor_invalid'; end if;
    if jsonb_array_length(p_settings->'awards') not between 1 and 12
      then raise exception 'course_bag_editor_invalid'; end if;
    for item in select value from jsonb_array_elements(p_settings->'awards') loop
      if coalesce(item->>'awardId','') !~ uuid_pattern
        or length(btrim(coalesce(item->>'name',''))) not between 1 and 120
        or not public.course_bag_valid_snapshot_price(p_settings,item)
        or jsonb_typeof(item->'initialStock') is distinct from 'number'
        or coalesce(item->>'initialStock','') !~ '^(0|[1-9][0-9]?|100)$'
        or jsonb_typeof(item->'purchaseRule'->'limit') is distinct from 'number'
        or coalesce(item->'purchaseRule'->>'limit','') !~ '^[1-9][0-9]{0,8}$'
        or coalesce(item->'purchaseRule'->>'mode','') not in ('once','cumulative')
        or jsonb_typeof(item->'courses') is distinct from 'array'
        then raise exception 'course_bag_editor_award_invalid'; end if;
      if jsonb_array_length(item->'courses') not between 1 and 100
        then raise exception 'course_bag_editor_courses_invalid'; end if;
      for course in select value from jsonb_array_elements(item->'courses') loop
        if coalesce(course->>'id','') !~ uuid_pattern
          or length(btrim(coalesce(course->>'name',''))) not between 1 and 200
          then raise exception 'course_bag_editor_courses_invalid'; end if;
      end loop;
      if (select count(distinct c->>'id') from jsonb_array_elements(item->'courses') c)
        <>jsonb_array_length(item->'courses') then raise exception 'course_bag_editor_courses_invalid'; end if;
    end loop;
    select sum((a->>'initialStock')::integer), count(distinct a->>'awardId')
      into total,sold from jsonb_array_elements(p_settings->'awards') a;
    if total not between 1 and 100 or sold<>jsonb_array_length(p_settings->'awards')
      then raise exception 'course_bag_editor_award_invalid'; end if;
    if draft.settings is distinct from p_settings then
      insert into public.course_bag_custom_award_drafts(activity_id,settings,changed_by)
        values(activity,p_settings,p_actor)
        on conflict(activity_id) do update set settings=excluded.settings,changed_by=excluded.changed_by,
          revision=gen_random_uuid(),candidate_id=null,changed_at=clock_timestamp()
        returning * into draft;
    end if;
  elsif p_action in ('lock','approve') then
    if draft.revision is null or draft.settings is distinct from p_settings
      then raise exception 'course_bag_editor_stale'; end if;
    select max(version) into qualification from public.special_activity_qualification_versions where activity_id=activity;
    if qualification is null then raise exception 'course_bag_rule_required'; end if;
    if p_action='lock' and draft.candidate_id is null then
      select jsonb_agg(a || jsonb_build_object('id',gen_random_uuid(),'weight',
        greatest(1,(a->>'initialStock')::integer)) order by n)
        into snapshot from jsonb_array_elements(draft.settings->'awards') with ordinality entries(a,n);
      insert into public.course_bag_release_candidates(activity_id,rule_version,course_snapshot,prize_snapshot,
        usage_rules,draft_updated_at,prepared_by)
        values(activity,qualification,'[]',snapshot,jsonb_build_object(
          'customEditor',true,'addOnsChargedSeparately',true,'maxPerCourseLine',1,'transferable',false,
          'stackable',false,'awardExpires',false,'drawDays',draft.settings->'drawDays',
          'purchaseRuleVersion',1),draft.changed_at,p_actor)
        returning * into candidate;
      update public.course_bag_custom_award_drafts set candidate_id=candidate.id
        where activity_id=activity returning * into draft;
    elsif p_action='approve' then
      if draft.candidate_id is null then raise exception 'course_bag_editor_lock_required'; end if;
      select * into strict candidate from public.course_bag_release_candidates
        where id=draft.candidate_id and activity_id=activity and usage_rules->>'customEditor'='true';
      if not exists(select from public.course_bag_release_versions where id=candidate.id) then
        if coalesce(sale.selling,false) or sku.is_active then raise exception 'course_bag_editor_pause_required'; end if;
        if qualification<>candidate.rule_version or not exists(select from public.special_activity_designs
          where id=activity and status='published') then raise exception 'course_bag_rule_changed'; end if;
        select count(*) into sold from public.course_bag_units u
          join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
          join public.course_bag_release_versions v on v.id=s.release_id
          where v.activity_id=activity and u.refunded_at is null;
        select sum((p->>'initialStock')::integer) into total from jsonb_array_elements(candidate.prize_snapshot) p;
        if sold+total>100 or exists(select from public.course_bag_order_snapshots s
          join public.course_bag_release_versions v on v.id=s.release_id
          where v.activity_id=activity and not exists(select from public.course_bag_units u where u.transaction_id=s.transaction_id))
          then raise exception 'course_bag_editor_stock_limit'; end if;
        select (coalesce(max(case when v.terms_version ~ '^[0-9]{1,8}$' then v.terms_version::bigint end),0)+1)::text
          into terms_version from public.course_bag_release_versions v where v.activity_id=activity;
        terms := '正式規則第 ' || terms_version || ' 版' || E'\n每袋 NT$500，門市收款，限已驗證的 LINE 會員。每袋一次抽獎，購買後 '
          || (draft.settings->>'drawDays') || E' 天內有效。\n單堂價格、起始數量及購買條件\n' ||
          (select string_agg((p->>'name') || '｜NT$' || (p->>'coursePrice') || '／堂｜' ||
            (p->>'initialStock') || ' 份｜上限 ' || (p->'purchaseRule'->>'limit') || ' 堂｜' ||
            case when p->'purchaseRule'->>'mode'='once' then '一次購買' else '可分次累積' end ||
            '｜適用課程：' || (select string_agg(c->>'name','、' order by n2)
              from jsonb_array_elements(p->'courses') with ordinality as cc(c,n2)), E'\n' order by n)
            from jsonb_array_elements(candidate.prize_snapshot) with ordinality e(p,n)
            where (p->>'initialStock')::integer>0)
          || E'\n初始抽取權重依各獎項起始數量。獎項售罄後依剩餘可抽獎項的原權重重新分配。\n優惠無使用期限，限會員本人，不可轉讓或與其他優惠併用。每門課程限一份優惠，加購另計。\n未抽獎福袋全額退款後撤銷資格，已抽獎須個案審查。未使用優惠套票全額退款後撤銷套票，已使用者由主管審查。退款不恢復優惠購買額度。';
        insert into public.course_bag_release_versions(id,activity_id,rule_version,terms_version,terms_snapshot,
          prize_pool_snapshot,capacity,editor_settings)
          values(candidate.id,activity,qualification,terms_version,terms,candidate.prize_snapshot,total,
            (draft.settings - 'awards') || jsonb_build_object('approvedBy',p_actor,'approvedAt',clock_timestamp()))
          returning * into previous;
        insert into public.special_activity_prize_inventory(id,activity_id,name,weight,initial_stock,remaining,course_bag_release_id)
          select (p->>'id')::uuid,activity,p->>'name',(p->>'weight')::integer,
            (p->>'initialStock')::integer,(p->>'initialStock')::integer,candidate.id
          from jsonb_array_elements(candidate.prize_snapshot) p;
        insert into public.course_bag_sale_control(activity_id,release_id,selling,changed_by)
          values(activity,candidate.id,false,p_actor)
          on conflict(activity_id) do update set release_id=excluded.release_id, changed_by=excluded.changed_by,
            changed_at=clock_timestamp(),revision=gen_random_uuid()
          returning * into sale;
      end if;
    end if;
  end if;

  select 100-count(*) into sold from public.course_bag_units u
    join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
    join public.course_bag_release_versions v on v.id=s.release_id
    where v.activity_id=activity and u.refunded_at is null;
  if draft.revision is not null then
    settings:=draft.settings;
  elsif previous.id is not null then
    settings:=jsonb_build_object(
      'title',coalesce(previous.editor_settings->>'title','福袋優惠設定'),
      'subtitle',coalesce(previous.editor_settings->>'subtitle',''),
      'drawDays',coalesce((previous.editor_settings->>'drawDays')::integer,30),
      'awards',(select jsonb_agg(jsonb_build_object('awardId',coalesce(p->>'awardId',p->>'id'),
        'name',p->>'name','coursePrice',p->'coursePrice','initialStock',p->'initialStock',
        'purchaseRule',coalesce(p->'purchaseRule','{"limit":20,"mode":"cumulative"}'),
        'courses',p->'courses') order by n)
        from jsonb_array_elements(previous.prize_pool_snapshot) with ordinality e(p,n)));
  end if;
  return jsonb_build_object('settings',settings,'revision',draft.revision,'candidateId',draft.candidate_id,
    'releaseId',sale.release_id,'selling',coalesce(sale.selling,false),'availableStock',sold);
end;
$$;
revoke all on function public.course_bag_custom_award_editor(text,text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_custom_award_editor(text,text,uuid,jsonb) to service_role;

create or replace function public.course_bag_finalize_release_candidate(
  p_candidate uuid,p_terms_version text,p_approved_terms text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  candidate public.course_bag_release_candidates%rowtype;
  previous public.course_bag_release_versions%rowtype;
  release_id uuid;
begin
  if nullif(btrim(p_terms_version),'') is null or nullif(btrim(p_approved_terms),'') is null
  then raise exception 'course_bag_approved_terms_required'; end if;
  select * into candidate from public.course_bag_release_candidates where id=p_candidate and usage_rules->>'customEditor' is distinct from 'true';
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
    where activity_id=candidate.activity_id and rule_version=candidate.rule_version and editor_settings is null;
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

CREATE OR REPLACE FUNCTION public.course_bag_record_paid_units(p_transaction uuid, p_release uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  product constant uuid := '5f915847-d724-44b9-b07e-06f94b1ef813';
  org constant uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  receipt public.transactions%rowtype;
  release public.course_bag_release_versions%rowtype;
  quantity integer;
  prior uuid;
  held bigint;
  remaining bigint;
  release_held bigint;
  pending bigint;
begin
  perform 1 from public.special_activity_designs
    where id=activity and organization_id=org and status='published' for update;
  if not found then raise exception 'course_bag_release_unavailable'; end if;
  select release_id into prior from public.course_bag_order_snapshots where transaction_id=p_transaction;
  if found then
    if prior <> p_release then raise exception 'course_bag_order_version_conflict'; end if;
    select count(*) into quantity from public.course_bag_units where transaction_id=p_transaction;
    if quantity=0 then raise exception 'course_bag_legacy_order_requires_review'; end if;
    return quantity;
  end if;
  select * into release from public.course_bag_release_versions where id=p_release and activity_id=activity;
  if not found then raise exception 'course_bag_release_unavailable'; end if;
  select * into receipt from public.transactions where id=p_transaction
    and organization_id=org and status='COMPLETED' and voided_at is null and currency='TWD'
    and completed_at<=clock_timestamp();
  if not found then raise exception 'course_bag_invalid_receipt'; end if;
  select sum(i.quantity) into quantity from public.transaction_items i
    where i.transaction_id=p_transaction and i.organization_id=org and i.type='PRODUCT'
      and i.reference_id::text=product::text and i.unit_price_minor=500 and i.line_total_minor=500*i.quantity;
  if quantity is null or quantity not between 1 and 100 or receipt.total_minor<>quantity*500
    or exists (select from public.transaction_items i where i.transaction_id=p_transaction and
      (i.organization_id,i.type::text,i.reference_id::text,i.unit_price_minor,i.line_total_minor)
      is distinct from (org,'PRODUCT'::text,product::text,500::bigint,500::bigint*i.quantity))
  then raise exception 'course_bag_invalid_receipt'; end if;
  if not exists (
    select from public.customers c join public.member_line_customer_links l
      on l.organization_id=c.organization_id and l.customer_id=c.id
    where c.id=receipt.customer_id and c.organization_id=org and c.status='ACTIVE'
      and l.verified_at is not null and l.line_subject_hash ~ '^[0-9a-f]{64}$'
      and (select count(*) from public.member_line_customer_links k where k.organization_id=org and k.customer_id=c.id)=1
      and (select count(*) from public.member_line_customer_links k where k.organization_id=org and k.line_subject_hash=l.line_subject_hash)=1
      and not exists(select from public.line_customer_bindings b where b.organization_id='org-the-enjoye'
        and (b.line_user_id_hash=l.line_subject_hash or b.customer_uuid=c.id)
        and (b.unbound_at is not null or b.blocked_at is not null or b.status in ('blocked','unbound')
          or b.customer_uuid is distinct from c.id or b.line_user_id_hash is distinct from l.line_subject_hash))
  ) then raise exception 'course_bag_identity_unverified'; end if;
  -- Legacy orders have no unit lineage. Avoid double allocation until reviewed.
  if exists(select from public.course_bag_order_snapshots s
    join public.course_bag_release_versions r on r.id=s.release_id
    where r.activity_id=activity and not exists(select from public.course_bag_units u where u.transaction_id=s.transaction_id))
  then raise exception 'course_bag_legacy_order_requires_review'; end if;
  select count(*), count(*) filter (where s.release_id=p_release),
    count(*) filter (where u.drawn_at is null and (release.editor_settings is null and v.editor_settings is null
      or s.release_id=p_release))
  into held,release_held,pending
  from public.course_bag_units u
  join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
  join public.course_bag_release_versions v on v.id=s.release_id
  where u.refunded_at is null and v.activity_id=activity;
  select coalesce(sum(i.remaining),0) into remaining
  from jsonb_array_elements(release.prize_pool_snapshot) prize
  join public.special_activity_prize_inventory i on i.activity_id=activity and i.id::text=prize->>'id';
  if held+quantity>100 or release_held+quantity>release.capacity or pending+quantity>remaining
  then raise exception 'course_bag_sold_out'; end if;
  insert into public.course_bag_order_snapshots(transaction_id,release_id) values(p_transaction,p_release);
  insert into public.course_bag_units(transaction_id,position,customer_id,draw_deadline)
    select p_transaction,n,receipt.customer_id,receipt.completed_at+make_interval(hours=>24*coalesce((release.editor_settings->>'drawDays')::integer,30))
    from generate_series(1,quantity) n;
  return quantity;
end;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_draw_unit(p_transaction uuid, p_position integer, p_customer uuid, p_request uuid)
 RETURNS course_bag_units
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  unit public.course_bag_units%rowtype;
  pool jsonb;
  total bigint;
  ticket bigint;
  sample bigint;
  entropy bytea;
  prize record;
begin
  if p_request is null or p_customer is null then raise exception 'course_bag_invalid_request'; end if;
  perform 1 from public.special_activity_designs
    where id=activity and status='published' and published_design->>'drawEnabled'='true' for update;
  if not found then raise exception 'course_bag_draw_disabled'; end if;
  select * into unit from public.course_bag_units where transaction_id=p_transaction
    and position=p_position and customer_id=p_customer for update;
  if not found then raise exception 'course_bag_not_found'; end if;
  if unit.draw_request=p_request then return unit; end if;
  if unit.drawn_at is not null then raise exception 'course_bag_already_drawn'; end if;
  if unit.refunded_at is not null or unit.draw_deadline<=clock_timestamp()
    or not exists(select from public.transactions where id=p_transaction and status='COMPLETED' and voided_at is null)
  then raise exception 'course_bag_ineligible'; end if;
  select r.prize_pool_snapshot into strict pool from public.course_bag_order_snapshots s
    join public.course_bag_release_versions r on r.id=s.release_id
    where s.transaction_id=p_transaction and r.activity_id=activity;
  perform 1 from public.special_activity_prize_inventory where activity_id=activity order by id for update;
  select coalesce(sum((pool_item->>'weight')::bigint),0) into total
    from public.special_activity_prize_inventory p
    join jsonb_array_elements(pool) pool_item on pool_item->>'id'=p.id::text
    where p.activity_id=activity and p.remaining>0 and (pool_item->>'weight')::bigint>0;
  if total=0 or total>4294967296 then raise exception 'course_bag_pool_unavailable'; end if;
  loop
    entropy:=extensions.gen_random_bytes(4);
    sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536
          +get_byte(entropy,2)::bigint*256+get_byte(entropy,3)::bigint;
    exit when sample<4294967296-(4294967296%total);
  end loop;
  ticket:=sample%total;
  for prize in select p.id,coalesce(pool_item->>'name',p.name) as name,(pool_item->>'weight')::bigint weight
    from public.special_activity_prize_inventory p
    join jsonb_array_elements(pool) pool_item on pool_item->>'id'=p.id::text
    where p.activity_id=activity and p.remaining>0 and (pool_item->>'weight')::bigint>0
    order by p.id loop
    if ticket<prize.weight then
      update public.special_activity_prize_inventory set remaining=remaining-1 where id=prize.id;
      update public.course_bag_units set prize_id=prize.id,prize_name=prize.name,
        draw_request=p_request,drawn_at=clock_timestamp()
        where transaction_id=p_transaction and position=p_position returning * into unit;
      return unit;
    end if;
    ticket:=ticket-prize.weight;
  end loop;
  raise exception 'course_bag_pool_unavailable';
end;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_member_paid_draw(p_member uuid, p_request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  unit public.course_bag_units%rowtype;
  draft public.special_activity_designs%rowtype;
  rights jsonb;
begin
  if p_member is null or p_request is null then raise exception 'course_bag_invalid_request'; end if;
  select * into draft from public.special_activity_designs
   where id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
     and organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
     and status='published' and published_design->>'drawEnabled'='true' for update;
  if not found then raise exception 'course_bag_draw_disabled'; end if;
  if not exists(select from public.customers where id=p_member and organization_id=draft.organization_id and status='ACTIVE')
  then raise exception 'course_bag_ineligible'; end if;
  select * into unit from public.course_bag_units where draw_request=p_request;
  if found and unit.customer_id<>p_member then raise exception 'course_bag_ineligible'; end if;
  if not found then
    select u.* into unit from public.course_bag_units u
      join public.transactions t on t.id=u.transaction_id
      join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
      join public.course_bag_release_versions r on r.id=s.release_id and r.activity_id=draft.id
      where u.customer_id=p_member and u.drawn_at is null and u.refunded_at is null
        and u.draw_deadline>clock_timestamp() and t.organization_id=draft.organization_id
        and t.customer_id=p_member and t.status='COMPLETED' and t.voided_at is null
        and not exists(select 1 from public.course_bag_retail_refund_intents fr
          where fr.transaction_id=u.transaction_id)
        and not exists(select from public.course_bag_refund_reviews rr
          where rr.transaction_id=u.transaction_id and rr.position=u.position)
      order by u.draw_deadline,u.transaction_id,u.position limit 1;
    if not found then raise exception 'course_bag_ineligible'; end if;
    if exists (
      select from public.course_bag_order_snapshots s
      join public.course_bag_release_versions r on r.id=s.release_id
      cross join lateral jsonb_array_elements(r.prize_pool_snapshot) p
      where s.transaction_id=unit.transaction_id and (
        jsonb_typeof(p->'coursePrice') is distinct from 'number'
        or not public.course_bag_valid_snapshot_price(r.editor_settings,p)
        or case when jsonb_typeof(p->'courses')='array' then jsonb_array_length(p->'courses')=0 else true end
      )
    ) then raise exception 'course_bag_pool_unavailable'; end if;
    unit:=public.course_bag_draw_unit(unit.transaction_id,unit.position,p_member,p_request);
  end if;
  rights:=public.course_bag_member_paid_rights(p_member);
  return jsonb_build_object('prize',unit.prize_name,'id',unit.draw_request,'createdAt',unit.drawn_at,'remaining',rights->'remaining');
end;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_hold_checkout_line(p_checkout uuid, p_draft uuid, p_line uuid, p_course uuid, p_customer uuid, p_purchase uuid, p_position integer, p_original_price integer, p_staff text, p_has_other_offer boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  intent public.course_bag_checkout_intents%rowtype;
  held public.course_bag_checkout_reservations%rowtype;
  unit public.course_bag_units%rowtype;
  price integer;
begin
  if p_checkout is null or p_draft is null or p_line is null or p_course is null
    or p_customer is null or p_purchase is null or p_position is null or p_original_price is null
    or p_has_other_offer is distinct from false or nullif(btrim(p_staff),'') is null
  then raise exception 'course_bag_checkout_invalid'; end if;

  insert into public.course_bag_checkout_intents(checkout_id,customer_id,booking_draft_id,staff_id)
    values(p_checkout,p_customer,p_draft,p_staff) on conflict(checkout_id) do nothing;
  select * into strict intent from public.course_bag_checkout_intents where checkout_id=p_checkout for update;
  if (intent.customer_id,intent.booking_draft_id,intent.staff_id) is distinct from (p_customer,p_draft,p_staff)
  then raise exception 'course_bag_checkout_conflict'; end if;
  select * into held from public.course_bag_checkout_reservations
    where checkout_id=p_checkout and booking_line_id=p_line;
  if found then
    if (held.course_id,held.purchase_id,held.position,held.original_price)
      is distinct from (p_course,p_purchase,p_position,p_original_price)
    then raise exception 'course_bag_checkout_conflict'; end if;
    return held.award_price;
  end if;
  if exists(select from public.course_bag_checkout_observations where checkout_id=p_checkout and kind='payment_unknown')
  then raise exception 'course_bag_payment_unknown'; end if;

  select * into unit from public.course_bag_units where transaction_id=p_purchase
    and position=p_position and customer_id=p_customer for update;
  if not found or unit.drawn_at is null or unit.redeemed_at is not null or unit.refunded_at is not null
    or exists(select from public.course_bag_refund_reviews where transaction_id=p_purchase and position=p_position)
  then raise exception 'course_bag_award_unavailable'; end if;
  select (prize->>'coursePrice')::integer into price
    from public.transactions t
    join public.course_bag_order_snapshots s on s.transaction_id=t.id
    join public.course_bag_release_versions r on r.id=s.release_id
    cross join lateral jsonb_array_elements(r.prize_pool_snapshot) prize
    where t.id=p_purchase and t.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
      and t.customer_id=p_customer and t.status='COMPLETED' and t.voided_at is null
      and r.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
      and prize->>'id'=unit.prize_id::text and public.course_bag_valid_snapshot_price(r.editor_settings,prize)
      and exists(select from jsonb_array_elements(prize->'courses') c where c->>'id'=p_course::text);
  if price is null or price>p_original_price then raise exception 'course_bag_course_ineligible'; end if;

  insert into public.course_bag_checkout_reservations(checkout_id,booking_line_id,course_id,purchase_id,position,original_price,award_price)
    values(p_checkout,p_line,p_course,p_purchase,p_position,p_original_price,price);
  insert into public.course_bag_checkout_observations(checkout_id,kind)
    values(p_checkout,'reserved') on conflict do nothing;
  return price;
end;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_available_checkout_awards(p_customer uuid)
 RETURNS TABLE(purchase_id uuid, award_position integer, course_price integer, courses jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select u.transaction_id,u.position,(prize->>'coursePrice')::integer,prize->'courses'
  from public.course_bag_units u
  join public.transactions t on t.id=u.transaction_id and t.customer_id=u.customer_id
  join public.course_bag_order_snapshots s on s.transaction_id=t.id
  join public.course_bag_release_versions v on v.id=s.release_id
  cross join lateral jsonb_array_elements(v.prize_pool_snapshot) prize
  where u.customer_id=p_customer
    and t.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
    and v.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    and t.status='COMPLETED' and t.voided_at is null
    and u.drawn_at is not null and u.refunded_at is null and u.redeemed_at is null
    and prize->>'id'=u.prize_id::text
    and public.course_bag_valid_snapshot_price(v.editor_settings,prize)
    and not exists(select 1 from public.course_bag_refund_reviews q
      where (q.transaction_id,q.position)=(u.transaction_id,u.position))
    and not exists(select 1 from public.course_bag_checkout_reservations r
      where (r.purchase_id,r.position)=(u.transaction_id,u.position))
    and not public.course_bag_award_uses_package_quota(u.transaction_id,u.position)
  order by u.transaction_id,u.position;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_reserve_package_purchase(p_request uuid, p_purchase uuid, p_position integer, p_member uuid, p_course uuid, p_sessions integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  award public.course_bag_units%rowtype;
  prior public.course_bag_package_purchases%rowtype;
  rule jsonb;
  price integer;
  quota integer;
  used bigint;
begin
  if p_request is null or p_member is null or p_course is null or p_sessions is null or p_sessions<1
    then raise exception 'course_bag_package_invalid'; end if;
  select * into award from public.course_bag_units
    where transaction_id=p_purchase and position=p_position and customer_id=p_member for update;
  if not found then raise exception 'course_bag_award_unavailable'; end if;

  select * into prior from public.course_bag_package_purchases where request_id=p_request;
  if found then
    if (prior.purchase_id,prior.award_position,prior.member_id,prior.course_id,prior.sessions)
      is distinct from (p_purchase,p_position,p_member,p_course,p_sessions)
      then raise exception 'course_bag_package_request_conflict'; end if;
    return jsonb_build_object('requestId',prior.request_id,'sessions',prior.sessions,
      'unitPrice',prior.unit_price,'amount',prior.unit_price::bigint*prior.sessions);
  end if;
  if award.drawn_at is null or award.refunded_at is not null or award.redeemed_at is not null
    or exists(select from public.course_bag_refund_reviews where transaction_id=p_purchase and position=p_position)
    or exists(select from public.course_bag_checkout_reservations where purchase_id=p_purchase and position=p_position)
    then raise exception 'course_bag_award_unavailable'; end if;

  select entry->'purchaseRule',(entry->>'coursePrice')::integer into rule,price
  from public.transactions t
  join public.course_bag_order_snapshots s on s.transaction_id=t.id
  join public.course_bag_release_versions r on r.id=s.release_id
  cross join lateral jsonb_array_elements(r.prize_pool_snapshot) entry
  where t.id=p_purchase and t.customer_id=p_member and t.status='COMPLETED' and t.voided_at is null
    and t.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
    and r.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    and entry->>'id'=award.prize_id::text and public.course_bag_valid_snapshot_price(r.editor_settings,entry)
    and exists(select from jsonb_array_elements(entry->'courses') c where c->>'id'=p_course::text);
  if rule is null or coalesce(rule->>'limit','') !~ '^[1-9][0-9]{0,8}$'
    or coalesce(rule->>'mode','') not in ('once','cumulative')
    then raise exception 'course_bag_package_rule_unavailable'; end if;
  quota := (rule->>'limit')::integer;
  select coalesce(sum(sessions),0) into used from public.course_bag_package_purchases
    where purchase_id=p_purchase and award_position=p_position;
  if used+p_sessions>quota or (used>0 and rule->>'mode'='once')
    then raise exception 'course_bag_package_quota_exceeded'; end if;

  insert into public.course_bag_package_purchases(request_id,purchase_id,award_position,member_id,course_id,sessions,unit_price)
    values(p_request,p_purchase,p_position,p_member,p_course,p_sessions,price);
  return jsonb_build_object('requestId',p_request,'sessions',p_sessions,'unitPrice',price,'amount',price::bigint*p_sessions);
end;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_member_package_rights(p_member uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with awards as (
    select u.transaction_id as purchase_id, u.position as award_position,
      u.draw_request as award_id, u.drawn_at, u.redeemed_at,
      prize->>'name' as prize_name,
      (prize->>'coursePrice')::integer as unit_price,
      coalesce(prize->'courses','[]'::jsonb) as courses,
      case when coalesce(prize->'purchaseRule'->>'limit','') ~ '^[1-9][0-9]{0,8}$'
        and prize->'purchaseRule'->>'mode' in ('once','cumulative')
        then (prize->'purchaseRule'->>'limit')::integer else null end as purchase_limit,
      case when prize->'purchaseRule'->>'mode' in ('once','cumulative')
        then prize->'purchaseRule'->>'mode' else null end as purchase_mode,
      (t.status <> 'COMPLETED' or t.voided_at is not null
        or u.refunded_at is not null
        or exists (select 1 from public.course_bag_refund_reviews rr
          where rr.transaction_id=u.transaction_id and rr.position=u.position)) as review_required
    from public.course_bag_units u
    join public.customers c on c.id=u.customer_id
      and c.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' and c.status='ACTIVE'
    join public.transactions t on t.id=u.transaction_id
      and t.organization_id=c.organization_id and t.customer_id=c.id
    join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
    join public.course_bag_release_versions v on v.id=s.release_id
      and v.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    cross join lateral jsonb_array_elements(v.prize_pool_snapshot) prize
    where u.customer_id=p_member and u.drawn_at is not null
      and prize->>'id'=u.prize_id::text
      and public.course_bag_valid_snapshot_price(v.editor_settings,prize)
  ), summed as (
    select a.*, coalesce(p.paid_sessions,0) as paid_sessions,
      coalesce(p.held_sessions,0) as held_sessions,
      coalesce(p.history,'[]'::jsonb) as purchase_history
    from awards a
    left join lateral (
      select
        coalesce(sum(x.sessions) filter (where x.booking_receipt_id is not null
          and x.booking_package_id is not null),0)::bigint as paid_sessions,
        coalesce(sum(x.sessions) filter (where x.booking_receipt_id is null),0)::bigint as held_sessions,
        jsonb_agg(jsonb_build_object(
          'requestId',x.request_id,
          'courseId',x.course_id,
          'sessions',x.sessions,
          'unitPrice',x.unit_price,
          'amount',x.unit_price::bigint*x.sessions,
          'status',case when ch.refund_stage='refunded' then 'refunded'
            when ch.refund_stage in ('reserved','review') then 'refund_review'
            when x.booking_receipt_id is not null and x.booking_package_id is not null
            then 'paid' else 'held' end,
          'receiptId',x.booking_receipt_id,
          'packageId',x.booking_package_id,
          'packageName',k.name_snapshot,
          'remainingPackageSessions',case
            when k.id is null then null
            when ch.refund_stage is not null then 0
            when k.status <> 'ACTIVE' or (k.expires_at is not null and k.expires_at <= now()) then 0
            else greatest(0,coalesce((select sum(e.session_delta)
              from public.package_ledger_entries e
              where e.customer_package_id=k.id and e.customer_id=k.customer_id
                and e.organization_id=k.organization_id),0))
          end,
          'createdAt',x.created_at
        ) order by x.created_at,x.request_id) as history
      from public.course_bag_package_purchases x
      left join public.course_bag_finance_package_checkouts ch on ch.request_id=x.request_id
      left join public.customer_packages k on k.id=x.booking_package_id
        and k.customer_id=x.member_id and k.purchase_transaction_id=x.booking_receipt_id
        and k.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
      where x.purchase_id=a.purchase_id and x.award_position=a.award_position
        and x.member_id=p_member
    ) p on true
  )
  select jsonb_build_object('records',coalesce(jsonb_agg(jsonb_build_object(
    'awardId',a.award_id,
    'purchaseId',a.purchase_id,
    'awardPosition',a.award_position,
    'prizeName',a.prize_name,
    'unitPrice',a.unit_price,
    'courses',a.courses,
    'purchaseLimit',a.purchase_limit,
    'purchaseMode',a.purchase_mode,
    'paidSessions',a.paid_sessions,
    'heldSessions',a.held_sessions,
    'remainingPurchaseSessions',case
      when a.purchase_limit is null or a.purchase_mode is null then null
      when a.review_required or a.redeemed_at is not null then 0
      when a.purchase_mode='once' and a.paid_sessions+a.held_sessions>0 then 0
      else greatest(0,a.purchase_limit::bigint-a.paid_sessions-a.held_sessions)
    end,
    'reviewRequired',a.review_required,
    'legacyRedeemed',a.redeemed_at is not null,
    'purchaseHistory',a.purchase_history
  ) order by a.drawn_at desc,a.purchase_id,a.award_position),'[]'::jsonb))
  from summed a;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_draw_review(p_activity uuid, p_member text, p_request uuid)
 RETURNS special_activity_draw_records
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 a public.special_activity_designs%rowtype;
 e public.special_activity_entitlements%rowtype;
 p public.special_activity_prize_inventory%rowtype;
 result public.special_activity_draw_records%rowtype;
 total bigint;
 ticket bigint;
 entropy bytea;
 sample bigint;
 cutoff bigint;
begin
 if p_request is null or p_member is null or length(p_member)=0 then raise exception 'invalid_request'; end if;
 select * into a from public.special_activity_designs where id=p_activity for update;
 if not found then raise exception 'activity_not_found'; end if;
 select * into result from public.special_activity_draw_records where activity_id=p_activity and member_id=p_member and request_id=p_request;
 if found then return result; end if;
 if a.status<>'published' or a.published_design->>'drawEnabled' is distinct from 'true' then raise exception 'draw_disabled'; end if;
 if nullif(a.published_design->>'startsAt','') is not null and now()<((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'not_started'; end if;
 if nullif(a.published_design->>'endsAt','') is not null and now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'ended'; end if;
 select * into e from public.special_activity_entitlements where activity_id=p_activity and member_id=p_member for update;
 if not found or e.used>=e.granted or (nullif(a.published_design->>'maxEntries','') is not null and e.used >= (a.published_design->>'maxEntries')::integer) then raise exception 'no_entitlement'; end if;
 -- Lock source transactions before checking current eligibility.
 perform t.id from public.transactions t join public.special_activity_checkout_events c on c.transaction_id=t.id where c.activity_id=p_activity and c.member_id=p_member and c.state='granted' order by t.id for share of t;
 if exists(select 1 from public.special_activity_checkout_events c left join public.transactions t on t.id=c.transaction_id where c.activity_id=p_activity and c.member_id=p_member and (c.state='review' or (c.state='granted' and (c.expires_at<=clock_timestamp() or t.id is null or t.status is distinct from 'COMPLETED' or t.voided_at is not null or t.customer_id::text is distinct from p_member or t.organization_id is distinct from a.organization_id)))) then raise exception 'no_entitlement'; end if;
 perform id from public.special_activity_prize_inventory where activity_id=p_activity order by id for update;
 select sum(weight) into total from public.special_activity_prize_inventory where activity_id=p_activity and course_bag_release_id is null and remaining>0;
 if coalesce(total,0)<=0 then raise exception 'sold_out'; end if;
 -- Uniform rejection sampling over 32 random bits.
 if total>4294967296 then raise exception 'weight_limit'; end if;
 cutoff:=4294967296::bigint-(4294967296::bigint%total);
 loop
 entropy:=extensions.gen_random_bytes(4);
 sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3)::bigint;
 exit when sample<cutoff;
 end loop;
 ticket:=sample%total;
 for p in select * from public.special_activity_prize_inventory where activity_id=p_activity and course_bag_release_id is null and remaining>0 order by id loop
 if ticket<p.weight then
 update public.special_activity_prize_inventory set remaining=remaining-1 where id=p.id and remaining>0;
 if not found then raise exception 'stock_conflict'; end if;
 update public.special_activity_entitlements set used=used+1 where id=e.id and used<granted;
 if not found then raise exception 'entitlement_conflict'; end if;
 insert into public.special_activity_draw_records(activity_id,member_id,entitlement_id,prize_id,request_id,prize_name)
 values(p_activity,p_member,e.id,p.id,p_request,p.name) returning * into result;
 return result;
 end if;
 ticket:=ticket-p.weight;
 end loop;
 raise exception 'selection_failed';
end;
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_sale_status()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'state',case when c.activity_id is null then 'closed'
      when c.selling and p.is_active and a.status='published'
        and a.published_design->>'drawEnabled'='true' then 'open' else 'paused' end,
    'revision',c.revision,'releaseId',c.release_id,
    'display',case when r.editor_settings is not null then jsonb_build_object(
      'title',r.editor_settings->>'title','subtitle',r.editor_settings->>'subtitle',
      'prizes',(select string_agg(
        (entry->>'name') || '｜NT$' || to_char((entry->>'coursePrice')::integer,'FM999,999') || '／堂',
        E'\n' order by position)
        from jsonb_array_elements(r.prize_pool_snapshot) with ordinality p(entry,position)
        where (entry->>'initialStock')::integer>0)
    ) end,
    'terms', case when r.editor_settings is not null then r.terms_snapshot
      when r.id is not null then
      r.terms_snapshot || E'\n\n正式規則第 ' || r.terms_version ||
      E' 版\n購買方式：門市由員工登錄收款，須完成 LINE 會員身分驗證。每袋核發一次抽獎資格。\n' ||
      E'開賣狀態以活動公告為準，限量售完為止。暫停販售期間，既有資格仍可在原期限內使用。\n' ||
      E'起始機率（各獎項仍有庫存時）：NT$1,440 為 40%、NT$1,340 為 30%、NT$1,240 為 20%、NT$1,140 為 10%。個別獎項售罄後，依剩餘未售罄獎項權重重新分配。\n適用課程：' ||
      (select string_agg(c->>'name','、') from jsonb_array_elements(r.prize_pool_snapshot->0->'courses') c) end)
  from public.special_activity_designs a
  join public.products p on p.organization_id=a.organization_id and p.id='5f915847-d724-44b9-b07e-06f94b1ef813'
  left join public.course_bag_sale_control c on c.activity_id=a.id
  left join public.course_bag_release_versions r on r.id=c.release_id
  where a.id='1f394965-143c-4c0d-a24c-74ba09ecd90b' and a.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1';
$function$;

CREATE OR REPLACE FUNCTION public.course_bag_set_sale(p_open boolean, p_release uuid, p_revision uuid, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org constant uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  bag constant uuid := '5f915847-d724-44b9-b07e-06f94b1ef813';
  sku public.products%rowtype;
  design public.special_activity_designs%rowtype;
  control public.course_bag_sale_control%rowtype;
  approved public.course_bag_release_versions%rowtype;
begin
  if p_open is null or p_release is null or nullif(btrim(p_actor),'') is null
    then raise exception 'sale_invalid'; end if;
  select * into strict sku from public.products where id=bag and organization_id=org for update;
  select * into strict design from public.special_activity_designs where id=activity and organization_id=org for update;
  select * into control from public.course_bag_sale_control where activity_id=activity;
  if control.revision is distinct from p_revision then raise exception 'sale_stale'; end if;
  if control.activity_id is not null and control.release_id is distinct from p_release
    then raise exception 'sale_stale'; end if;
  if p_open then
    select r.* into strict approved from public.course_bag_release_versions r
      where r.id=p_release and r.activity_id=activity
        and r.rule_version=(select max(v.version) from public.special_activity_qualification_versions v where v.activity_id=activity);
    if design.status<>'published' or sku.price_minor<>500 or sku.currency<>'TWD' or sku.tracks_inventory
      or nullif(btrim(approved.terms_snapshot),'') is null
      or (case when approved.editor_settings is null then (
      approved.capacity<>100
      or jsonb_array_length(approved.prize_pool_snapshot)<>4
      or (select count(*) from public.special_activity_prize_inventory where activity_id=activity)<>4
      or (select count(*) from jsonb_array_elements(approved.prize_pool_snapshot) e
        join public.special_activity_prize_inventory i on i.activity_id=activity and i.id::text=e->>'id'
        join (values ('1440',40),('1340',30),('1240',20),('1140',10)) v(price,n)
          on v.price=e->>'coursePrice' and v.n=i.weight and v.n=i.initial_stock
          and v.n::text=e->>'weight' and v.n::text=e->>'initialStock'
        where i.remaining between 0 and i.initial_stock and e->'purchaseRule'='{"limit":20,"mode":"cumulative"}'
          and jsonb_typeof(e->'courses')='array' and jsonb_array_length(e->'courses')>0)<>4
      or (select count(distinct e->>'coursePrice') from jsonb_array_elements(approved.prize_pool_snapshot) e)<>4
      ) else (
        not exists(select from jsonb_array_elements(approved.prize_pool_snapshot) e
          join public.special_activity_prize_inventory i on i.course_bag_release_id=approved.id and i.id::text=e->>'id'
          where i.remaining>0)
        or (select count(*) from jsonb_array_elements(approved.prize_pool_snapshot) e
          join public.special_activity_prize_inventory i on i.course_bag_release_id=approved.id and i.id::text=e->>'id'
          where i.activity_id=activity and i.initial_stock=(e->>'initialStock')::integer
            and i.weight=(e->>'weight')::integer and public.course_bag_valid_snapshot_price(approved.editor_settings,e))
          <>jsonb_array_length(approved.prize_pool_snapshot)
      ) end)
      or nullif(design.published_design->>'endsAt','') is not null
      or nullif(design.published_design->>'startsAt','') is not null
      or exists(select 1 from public.course_bag_order_snapshots s
        join public.course_bag_release_versions r on r.id=s.release_id and r.activity_id=activity
        where not exists(select 1 from public.course_bag_units u where u.transaction_id=s.transaction_id))
    then raise exception 'sale_release_not_ready'; end if;
    update public.special_activity_designs set
      published_design=published_design || jsonb_build_object('drawEnabled',true),updated_at=clock_timestamp()
      where id=activity;
  elsif control.activity_id is null or control.release_id is distinct from p_release
    then raise exception 'sale_invalid'; end if;

  update public.products set is_active=p_open,updated_at=clock_timestamp() where id=bag;
  insert into public.course_bag_sale_control(activity_id,release_id,selling,changed_by)
    values(activity,p_release,p_open,p_actor)
    on conflict(activity_id) do update set release_id=excluded.release_id,selling=excluded.selling,
      changed_by=excluded.changed_by,changed_at=clock_timestamp(),revision=gen_random_uuid();
  return public.course_bag_sale_status();
end;
$function$;

commit;
