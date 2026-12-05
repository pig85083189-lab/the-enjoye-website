begin;

create table public.course_bag_checkout_intents (
  checkout_id uuid primary key,
  customer_id uuid not null references public.customers(id),
  booking_draft_id uuid not null,
  staff_id text not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(booking_draft_id)
);
create table public.course_bag_checkout_reservations (
  checkout_id uuid not null references public.course_bag_checkout_intents(checkout_id),
  booking_line_id uuid not null,
  course_id uuid not null,
  purchase_id uuid not null,
  position integer not null,
  original_price integer not null check(original_price > 0),
  award_price integer not null check(award_price in (1140,1240,1340,1440) and award_price<=original_price),
  state text not null default 'held' check(state in ('held','payment_unknown')),
  primary key(checkout_id,booking_line_id),
  unique(purchase_id,position),
  foreign key(purchase_id,position) references public.course_bag_units(transaction_id,position)
);
create table public.course_bag_checkout_observations (
  id bigint generated always as identity primary key,
  checkout_id uuid not null references public.course_bag_checkout_intents(checkout_id),
  kind text not null check(kind in ('reserved','payment_unknown')),
  created_at timestamptz not null default clock_timestamp(),
  unique(checkout_id,kind)
);
alter table public.course_bag_checkout_intents enable row level security;
alter table public.course_bag_checkout_reservations enable row level security;
alter table public.course_bag_checkout_observations enable row level security;
revoke all on public.course_bag_checkout_intents,public.course_bag_checkout_reservations,
  public.course_bag_checkout_observations from public,anon,authenticated,service_role;

-- Private until the booking project can supply authoritative line and
-- payment evidence. There is no auto-expiry or release on a timeout.
create function public.course_bag_hold_checkout_line(
  p_checkout uuid,p_draft uuid,p_line uuid,p_course uuid,p_customer uuid,
  p_purchase uuid,p_position integer,p_original_price integer,p_staff text,
  p_has_other_offer boolean
)
returns integer language plpgsql security definer set search_path='' as $$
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
      and prize->>'id'=unit.prize_id::text and prize->>'coursePrice' in ('1140','1240','1340','1440')
      and exists(select from jsonb_array_elements(prize->'courses') c where c->>'id'=p_course::text);
  if price is null or price>p_original_price then raise exception 'course_bag_course_ineligible'; end if;

  insert into public.course_bag_checkout_reservations(checkout_id,booking_line_id,course_id,purchase_id,position,original_price,award_price)
    values(p_checkout,p_line,p_course,p_purchase,p_position,p_original_price,price);
  insert into public.course_bag_checkout_observations(checkout_id,kind)
    values(p_checkout,'reserved') on conflict do nothing;
  return price;
end;
$$;

create function public.course_bag_hold_unknown_payment(p_checkout uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.course_bag_checkout_intents where checkout_id=p_checkout for update;
  if not found or not exists(select from public.course_bag_checkout_reservations where checkout_id=p_checkout)
  then return false; end if;
  update public.course_bag_checkout_reservations set state='payment_unknown' where checkout_id=p_checkout;
  insert into public.course_bag_checkout_observations(checkout_id,kind)
    values(p_checkout,'payment_unknown') on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.course_bag_hold_checkout_line(uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text,boolean),
  public.course_bag_hold_unknown_payment(uuid) from public,anon,authenticated,service_role;
commit;
