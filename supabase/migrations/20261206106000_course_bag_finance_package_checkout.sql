begin;

create table public.course_bag_finance_package_checkouts (
  request_id uuid primary key references public.course_bag_package_purchases(request_id),
  actor_id uuid not null,
  location_id uuid not null references public.locations(id),
  definition_id uuid not null unique references public.package_definitions(id),
  draft_id uuid not null unique references public.checkout_drafts(id),
  payments jsonb not null
);
alter table public.course_bag_finance_package_checkouts enable row level security;
revoke all on public.course_bag_finance_package_checkouts from public, anon, authenticated, service_role;

create function public.course_bag_settle_finance_package(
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
  if not found then raise exception 'course_bag_member_unavailable'; end if;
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

-- A version that grants package quota cannot also be consumed through the
-- legacy single-course benefit. Older snapshots retain their legacy flow.
create function public.course_bag_award_uses_package_quota(p_purchase uuid,p_position integer)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.course_bag_units u
    join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
    join public.course_bag_release_versions r on r.id=s.release_id
    cross join lateral jsonb_array_elements(r.prize_pool_snapshot) p
    where u.transaction_id=p_purchase and u.position=p_position
      and p->>'id'=u.prize_id::text and jsonb_typeof(p->'purchaseRule')='object'
  );
$$;
revoke all on function public.course_bag_award_uses_package_quota(uuid,integer) from public,anon,authenticated,service_role;

create function public.course_bag_guard_legacy_package_award()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if public.course_bag_award_uses_package_quota(new.purchase_id,new.position) then
    raise exception 'course_bag_package_purchase_required';
  end if;
  return new;
end;
$$;
revoke all on function public.course_bag_guard_legacy_package_award() from public,anon,authenticated,service_role;
create trigger course_bag_guard_legacy_package_award
  before insert or update on public.course_bag_checkout_reservations
  for each row execute function public.course_bag_guard_legacy_package_award();

create or replace function public.course_bag_available_checkout_awards(p_customer uuid)
returns table(purchase_id uuid, award_position integer, course_price integer, courses jsonb)
language sql stable security definer set search_path='' as $$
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
    and prize->>'coursePrice' in ('1140','1240','1340','1440')
    and not exists(select 1 from public.course_bag_refund_reviews q
      where (q.transaction_id,q.position)=(u.transaction_id,u.position))
    and not exists(select 1 from public.course_bag_checkout_reservations r
      where (r.purchase_id,r.position)=(u.transaction_id,u.position))
    and not public.course_bag_award_uses_package_quota(u.transaction_id,u.position)
  order by u.transaction_id,u.position;
$$;

commit;
