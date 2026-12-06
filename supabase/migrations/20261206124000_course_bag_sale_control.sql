begin;

create table public.course_bag_sale_control (
  activity_id uuid primary key references public.special_activity_designs(id)
    check (activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'),
  release_id uuid not null references public.course_bag_release_versions(id),
  selling boolean not null,
  revision uuid not null default gen_random_uuid(),
  changed_by text not null,
  changed_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_sale_control enable row level security;
revoke all on public.course_bag_sale_control from public,anon,authenticated,service_role;

create function public.course_bag_sale_status()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'state',case when c.activity_id is null then 'closed'
      when c.selling and p.is_active and a.status='published'
        and a.published_design->>'drawEnabled'='true' then 'open' else 'paused' end,
    'revision',c.revision,'releaseId',c.release_id,'terms', case when r.id is not null then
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
$$;

create function public.course_bag_set_sale(p_open boolean,p_release uuid,p_revision uuid,p_actor text)
returns jsonb language plpgsql security definer set search_path='' as $$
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
  if p_open then
    select r.* into strict approved from public.course_bag_release_versions r
      where r.id=p_release and r.activity_id=activity
        and r.rule_version=(select max(v.version) from public.special_activity_qualification_versions v where v.activity_id=activity);
    if design.status<>'published' or sku.price_minor<>500 or sku.currency<>'TWD' or sku.tracks_inventory
      or nullif(btrim(approved.terms_snapshot),'') is null or approved.capacity<>100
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
$$;

revoke all on function public.course_bag_sale_status(),public.course_bag_set_sale(boolean,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_sale_status(),public.course_bag_set_sale(boolean,uuid,uuid,text) to service_role;

create or replace function public.course_bag_atomic_unit_checkout(
  p_org uuid,p_location uuid,p_customer uuid,p_actor text,
  p_request uuid,p_items jsonb,p_method text,p_received_minor bigint
)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  bag constant uuid := '5f915847-d724-44b9-b07e-06f94b1ef813';
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  release_id uuid;
  receipt_id uuid;
begin
  if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid
    or jsonb_typeof(p_items) is distinct from 'array' then raise exception 'course_bag_invalid_receipt' using errcode='22023'; end if;
  if jsonb_array_length(p_items) <> 1 or (p_items->0->>'productId') is distinct from bag::text
    or coalesce(p_items->0->>'quantity','') !~ '^([1-9][0-9]?|100)$'
  then raise exception 'course_bag_invalid_receipt' using errcode='22023'; end if;
  -- Lock in product → activity order, matching the receipt guard below.
  perform 1 from public.products where id=bag and organization_id=p_org for update;
  perform 1 from public.special_activity_designs where id=activity and organization_id=p_org for update;
  if not found then raise exception 'course_bag_release_unavailable' using errcode='23514'; end if;
  select s.release_id into release_id from public.product_checkout_requests r
    join public.course_bag_order_snapshots s on s.transaction_id=r.transaction_id
    where r.organization_id=p_org and r.request_id=p_request;
  if not found then
    select r.id into release_id from public.course_bag_sale_control c
      join public.course_bag_release_versions r on r.id=c.release_id and r.activity_id=c.activity_id
      join public.special_activity_designs a on a.id=c.activity_id
      where c.activity_id=activity and c.selling and a.status='published'
        and a.published_design->>'drawEnabled'='true'
        and r.rule_version=(select max(version) from public.special_activity_qualification_versions where activity_id=activity);
    if not found then raise exception 'course_bag_release_unavailable' using errcode='23514'; end if;
  end if;
  receipt_id:=public.settle_standalone_product_checkout(
    p_org,p_location,p_customer,p_actor,p_request,p_items,p_method,p_received_minor
  );
  begin
    perform public.course_bag_record_paid_units(receipt_id,release_id);
  exception when raise_exception then
    raise exception 'course_bag_reservation_rejected' using errcode='23514';
  end;
  return receipt_id;
end;
$$;
revoke all on function public.course_bag_atomic_unit_checkout(uuid,uuid,uuid,text,uuid,jsonb,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_atomic_unit_checkout(uuid,uuid,uuid,text,uuid,jsonb,text,bigint)
  to service_role;


create or replace function public.course_bag_settle_finance_package(
  p_request uuid, p_purchase uuid, p_position integer, p_member uuid, p_booking_customer uuid,
  p_course uuid, p_course_app_id text, p_sessions integer,
  p_actor uuid, p_location_app_id text, p_payments jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  org constant uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  checkout_app text := 'course-bag-package:' || p_request::text;
  original_claims text := current_setting('request.jwt.claims', true);
  original_sub text := current_setting('request.jwt.claim.sub', true);
  finance_location uuid;
  customer_app text;
  course public.services%rowtype;
  held public.course_bag_package_purchases%rowtype;
  prior public.course_bag_finance_package_checkouts%rowtype;
  definition_id uuid;
  draft public.checkout_drafts%rowtype;
  receipt uuid;
  package_id uuid;
  amount bigint;
  bundle jsonb;
begin
  if p_request is null or p_actor is null or jsonb_typeof(p_payments) is distinct from 'array' then
    raise exception 'course_bag_package_invalid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(checkout_app, 0));
  select l.id into strict finance_location from public.locations l
    where l.organization_id = org and l.app_id = p_location_app_id and l.is_active;
  perform 1 from public.member_booking_finance_identity_links l
    where l.organization_id = org and l.booking_organization_id = 'f59c48df-68d1-4718-822c-f03e21aa5d9d'
      and l.booking_customer_id = p_booking_customer and l.finance_customer_id = p_member
      and l.revoked_at is null for share;
  if not found then
    perform 1 from public.booking_source_customer_links l
      where l.organization_id=org and l.finance_booking_customer_id=p_member
        and l.source_customer_key=p_booking_customer::text
        and l.status='ACTIVE' and l.revoked_at is null and l.evidence_kind='LINE_VERIFIED_SESSION'
        and not exists (select 1 from public.member_booking_finance_identity_links x
          where x.organization_id=org and (x.finance_customer_id=p_member or x.booking_customer_id=p_booking_customer))
      for share;
    if not found then raise exception 'course_bag_member_unavailable'; end if;
  end if;
  select c.app_id into strict customer_app from public.customers c
    where c.organization_id = org and c.id = p_member and c.status = 'ACTIVE';
  if customer_app is null or not public.customer_line_membership_is_current(org, p_member) then
    raise exception 'course_bag_member_unavailable';
  end if;

  select * into prior from public.course_bag_finance_package_checkouts where request_id = p_request;
  if found then
    select * into strict held from public.course_bag_package_purchases where request_id = p_request;
    if (prior.actor_id, prior.location_id, prior.payments,
        held.purchase_id, held.award_position, held.member_id, held.course_id, held.sessions)
      is distinct from (p_actor, finance_location, p_payments, p_purchase, p_position, p_member, p_course, p_sessions)
      or held.booking_receipt_id is null then
      raise exception 'course_bag_package_request_conflict';
    end if;
    return jsonb_build_object('receiptId', held.booking_receipt_id, 'packageId', held.booking_package_id,
      'amount', held.unit_price::bigint * held.sessions, 'sessions', held.sessions);
  end if;

  select * into strict course from public.services s
    where s.organization_id = org and s.app_id = p_course_app_id and s.is_active;
  bundle := public.course_bag_reserve_package_purchase(p_request,p_purchase,p_position,p_member,p_course,p_sessions);
  amount := (bundle->>'amount')::bigint;
  if course.currency <> 'TWD' or course.price_minor is null or amount > course.price_minor * p_sessions::bigint then
    raise exception 'course_bag_package_invalid_price';
  end if;
  if (select coalesce(sum((p->>'amount')::bigint),0) from jsonb_array_elements(p_payments) p) <> amount then
    raise exception 'course_bag_package_amount_changed';
  end if;

  -- This definition is active only inside this transaction. Catalogue readers
  -- never see it as active, and the only draft that can use it is created below.
  insert into public.package_definitions
    (organization_id,app_id,name,included_services,session_count,price_minor,is_active)
  values (org,checkout_app,'課程自由福袋｜' || course.name,
    jsonb_build_array(jsonb_build_object('serviceId',course.app_id)),p_sessions,amount,true)
  returning id into definition_id;

  perform public.finance_package_checkout_bridge(
    'OPEN',p_actor,checkout_app,customer_app,p_location_app_id,checkout_app);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);
  select * into strict draft from public.checkout_drafts d
    where d.organization_id = org and d.app_id = checkout_app and d.customer_id = p_member
      and d.location_id = finance_location;

  perform public.finance_package_checkout_bridge(
    'SAVE',p_actor,checkout_app,null,null,null,draft.updated_at,p_payments);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);
  select * into strict draft from public.checkout_drafts d where d.id = draft.id;
  bundle := public.finance_package_checkout_bridge(
    'SETTLE',p_actor,checkout_app,null,null,null,draft.updated_at,null,definition_id);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);

  -- Observe committed-intent financial rows inside the same transaction.
  -- Any absent or contradictory evidence aborts receipt, package and quota.
  select t.id,k.id into strict receipt,package_id
  from public.transactions t
  join public.customer_packages k on k.purchase_transaction_id=t.id and k.customer_id=t.customer_id
    and k.organization_id=t.organization_id and k.package_definition_id=definition_id
    and k.session_count_snapshot=p_sessions and k.price_snapshot_minor=amount
    and k.included_service_ids_snapshot=array[course.app_id] and k.status='ACTIVE'
  join public.package_ledger_entries e on e.transaction_id=t.id and e.customer_package_id=k.id
    and e.customer_id=t.customer_id and e.organization_id=t.organization_id
    and e.type='PURCHASE' and e.session_delta=p_sessions and e.effect_key='checkout-package:'||draft.id::text
  where t.checkout_draft_id=draft.id and t.customer_id=p_member and t.organization_id=org
    and t.status='COMPLETED' and t.voided_at is null and t.currency='TWD'
    and t.total_minor=amount and t.discount_total_minor=0
    and k.id=(bundle->>'customerPackageDbId')::uuid
    and (select count(*) from public.transaction_items i where i.transaction_id=t.id)=1
    and exists(select from public.transaction_items i where i.transaction_id=t.id
      and i.organization_id=org and i.type='PACKAGE_PURCHASE' and i.reference_id=checkout_app
      and i.session_count_snapshot=p_sessions and i.quantity=1
      and i.discount_amount_minor=0 and i.line_total_minor=amount)
    and (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
      where p.transaction_id=t.id and p.organization_id=org and p.paid_at is not null)=amount;

  perform public.course_bag_confirm_package_purchase(
    p_request,p_member,p_course,p_sessions,amount,receipt,package_id);
  update public.package_definitions d set is_active=false where d.id=definition_id;
  insert into public.course_bag_finance_package_checkouts
    (request_id,actor_id,location_id,definition_id,draft_id,payments)
    values (p_request,p_actor,finance_location,definition_id,draft.id,p_payments);
  return jsonb_build_object('receiptId',receipt,'packageId',package_id,'amount',amount,'sessions',p_sessions);
end;
$$;
revoke all on function public.course_bag_settle_finance_package(uuid,uuid,integer,uuid,uuid,uuid,text,integer,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_settle_finance_package(uuid,uuid,integer,uuid,uuid,uuid,text,integer,uuid,text,jsonb)
  to service_role;



-- Reserve the entire bag receipt before money is returned outside the system.
-- An opened bag is recorded for supervisor review, with its paid record intact.
create table public.course_bag_retail_refund_intents (
  transaction_id uuid primary key references public.transactions(id),
  stage text not null check (stage in ('reserved','review')),
  actor text not null,
  reason text not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_retail_refund_intents enable row level security;
revoke all on public.course_bag_retail_refund_intents from public,anon,authenticated,service_role;
create function public.course_bag_prepare_retail_refund(p_org uuid,p_transaction uuid,p_actor text,p_reason text,p_amount bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  receipt public.transactions%rowtype;
  current public.course_bag_retail_refund_intents%rowtype;
begin
  if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid
    or nullif(btrim(p_actor),'') is null or nullif(btrim(p_reason),'') is null
    or length(p_reason)>500 or p_amount is null or p_amount<=0 then raise exception 'bag_refund_invalid'; end if;
  select t.* into strict receipt from public.transactions t
    join public.course_bag_order_snapshots s on s.transaction_id=t.id
    where t.id=p_transaction and t.organization_id=p_org and t.status='COMPLETED'
      and t.voided_at is null and t.total_minor=p_amount for update of t;
  perform 1 from public.special_activity_designs where id='1f394965-143c-4c0d-a24c-74ba09ecd90b' for update;
  insert into public.course_bag_retail_refund_intents(transaction_id,stage,actor,reason)
    values(receipt.id,case when exists(select 1 from public.course_bag_units u
      where u.transaction_id=receipt.id and u.drawn_at is not null)
      then 'review' else 'reserved' end,p_actor,btrim(p_reason)) on conflict do nothing;
  select * into strict current from public.course_bag_retail_refund_intents where transaction_id=receipt.id;
  return jsonb_build_object('stage',current.stage,'canRecord',current.actor=p_actor);
end;
$$;
create function public.course_bag_retail_refund_status(p_org uuid,p_transactions uuid[],p_actor text)
returns table (transaction_id uuid,stage text,can_record boolean)
language sql stable security definer set search_path='' as $$
  select t.id,r.stage,coalesce(r.actor=p_actor,false)
  from public.transactions t join public.course_bag_order_snapshots s on s.transaction_id=t.id
  left join public.course_bag_retail_refund_intents r on r.transaction_id=t.id
  where t.organization_id=p_org and t.id=any(p_transactions);
$$;
create function public.course_bag_guard_retail_refund()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.course_bag_order_snapshots s where s.transaction_id=old.id) then return new; end if;
  perform 1 from public.special_activity_designs where id='1f394965-143c-4c0d-a24c-74ba09ecd90b' for update;
  if not exists(select 1 from public.course_bag_retail_refund_intents r
    where r.transaction_id=old.id and r.stage='reserved' and r.actor=new.voided_by)
    or exists(select 1 from public.course_bag_units u where u.transaction_id=old.id and u.drawn_at is not null)
    then raise exception 'bag_refund_requires_review'; end if;
  return new;
end;
$$;
create trigger course_bag_guard_retail_refund before update of status on public.transactions
  for each row when (old.status='COMPLETED' and new.status='VOIDED') execute function public.course_bag_guard_retail_refund();
revoke all on function public.course_bag_prepare_retail_refund(uuid,uuid,text,text,bigint),
  public.course_bag_retail_refund_status(uuid,uuid[],text),public.course_bag_guard_retail_refund()
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_prepare_retail_refund(uuid,uuid,text,text,bigint),
  public.course_bag_retail_refund_status(uuid,uuid[],text) to service_role;

create or replace function public.course_bag_member_paid_draw(p_member uuid,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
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
        or coalesce(p->>'coursePrice','') not in ('1140','1240','1340','1440')
        or case when jsonb_typeof(p->'courses')='array' then jsonb_array_length(p->'courses')=0 else true end
      )
    ) then raise exception 'course_bag_pool_unavailable'; end if;
    unit:=public.course_bag_draw_unit(unit.transaction_id,unit.position,p_member,p_request);
  end if;
  rights:=public.course_bag_member_paid_rights(p_member);
  return jsonb_build_object('prize',unit.prize_name,'id',unit.draw_request,'createdAt',unit.drawn_at,'remaining',rights->'remaining');
end;
$$;

create or replace function public.course_bag_member_paid_rights(p_member uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with my_units as (
    select u.*,t.status as receipt_status,t.voided_at,r.prize_pool_snapshot
      from public.course_bag_units u
      join public.transactions t on t.id=u.transaction_id
      join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
      join public.course_bag_release_versions r on r.id=s.release_id
      join public.customers c on c.id=u.customer_id
      where c.id=p_member and c.status='ACTIVE'
        and c.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
        and t.organization_id=c.organization_id and t.customer_id=c.id
        and r.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
  ), awards as (
    select u.draw_request as id, u.prize_name, u.drawn_at as created_at, u.redeemed_at,
      case when u.receipt_status='VOIDED' or u.voided_at is not null or exists (
        select from public.course_bag_refund_reviews rr
        where rr.transaction_id=u.transaction_id and rr.position=u.position
      ) then true else false end as review_required,
      null::timestamptz as expires_at,
      prize.entry->'coursePrice' as course_price,
      coalesce(prize.entry->'courses','[]'::jsonb) as courses,
      redemption.booking_receipt_id as redemption_receipt_id,
      evidence.amount as redemption_total,
      case when redemption.checkout_id is not null then (
        select c.item->>'name' from jsonb_array_elements(prize.entry->'courses') as c(item)
        where c.item->>'id'=held.course_id::text limit 1
      ) end as redeemed_course_name
    from my_units u
      left join public.course_bag_checkout_reservations held
        on (held.purchase_id,held.position)=(u.transaction_id,u.position)
      left join public.course_bag_checkout_redemptions redemption
        on redemption.checkout_id=held.checkout_id and u.redeemed_at=redemption.redeemed_at
      left join public.course_bag_booking_payment_observations evidence
        on evidence.checkout_id=redemption.checkout_id
        and evidence.booking_receipt_id=redemption.booking_receipt_id
      left join lateral (
        select entry from jsonb_array_elements(u.prize_pool_snapshot) entry
        where entry->>'id'=u.prize_id::text limit 1
      ) prize on true
    where u.drawn_at is not null
    order by u.drawn_at desc limit 100
  )
  select jsonb_build_object('remaining',(select count(*) from my_units u
    where u.receipt_status='COMPLETED' and u.voided_at is null and u.refunded_at is null
      and u.drawn_at is null and u.draw_deadline>statement_timestamp()
      and not exists(select 1 from public.course_bag_retail_refund_intents fr where fr.transaction_id=u.transaction_id)),
    'records',coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc) from awards a),'[]'::jsonb));
$$;
commit;
