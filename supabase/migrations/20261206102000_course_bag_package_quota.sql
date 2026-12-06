begin;

-- A reservation consumes quota until the payment coordinator has a definitive
-- outcome. Pending payments are deliberately included in the quota check.
create table public.course_bag_package_purchases (
  request_id uuid primary key,
  purchase_id uuid not null,
  award_position integer not null,
  member_id uuid not null references public.customers(id),
  course_id uuid not null,
  sessions integer not null check(sessions>0),
  unit_price integer not null check(unit_price in (1140,1240,1340,1440)),
  created_at timestamptz not null default clock_timestamp(),
  booking_receipt_id uuid unique,
  booking_package_id uuid unique,
  foreign key(purchase_id,award_position) references public.course_bag_units(transaction_id,position),
  check ((booking_receipt_id is null)=(booking_package_id is null))
);
create index course_bag_package_purchases_award on public.course_bag_package_purchases(purchase_id,award_position);
alter table public.course_bag_package_purchases enable row level security;
revoke all on public.course_bag_package_purchases from public,anon,authenticated,service_role;

create function public.course_bag_reserve_package_purchase(
  p_request uuid,p_purchase uuid,p_position integer,p_member uuid,p_course uuid,p_sessions integer
) returns jsonb language plpgsql security definer set search_path='' as $$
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
    and entry->>'id'=award.prize_id::text and entry->>'coursePrice' in ('1140','1240','1340','1440')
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
$$;
revoke all on function public.course_bag_reserve_package_purchase(uuid,uuid,integer,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
commit;
