begin;

-- Private, immutable release definitions. Creating the schema neither publishes
-- terms nor approves a release. The reservation RPC remains private.
create table public.course_bag_release_versions (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.special_activity_designs(id),
  rule_version integer not null,
  terms_version text not null check (length(btrim(terms_version)) > 0),
  terms_snapshot text not null check (length(btrim(terms_snapshot)) > 0),
  prize_pool_snapshot jsonb not null check (jsonb_typeof(prize_pool_snapshot) = 'array'),
  capacity integer not null check (capacity between 1 and 100),
  unique (activity_id, rule_version, terms_version),
  foreign key (activity_id, rule_version)
    references public.special_activity_qualification_versions(activity_id, version)
);
create table public.course_bag_order_snapshots (
  transaction_id uuid primary key references public.transactions(id),
  release_id uuid not null references public.course_bag_release_versions(id),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_release_versions enable row level security;
alter table public.course_bag_order_snapshots enable row level security;
revoke all on public.course_bag_release_versions, public.course_bag_order_snapshots
  from public, anon, authenticated, service_role;

create function public.reserve_course_bag_order_snapshot(p_transaction uuid, p_release uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  release public.course_bag_release_versions%rowtype;
  prior uuid;
  transaction_row public.transactions%rowtype;
  receipt_count bigint;
  bag_count bigint;
  outstanding bigint;
begin
  perform 1 from public.special_activity_designs
    where id = '1f394965-143c-4c0d-a24c-74ba09ecd90b'
      and organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
    for update;
  if not found then raise exception 'course_bag_release_unavailable'; end if;

  select * into release from public.course_bag_release_versions
    where id = p_release and activity_id = '1f394965-143c-4c0d-a24c-74ba09ecd90b'
    for update;
  if not found then raise exception 'course_bag_release_unavailable'; end if;

  select release_id into prior from public.course_bag_order_snapshots where transaction_id = p_transaction;
  if found then
    if prior <> p_release then raise exception 'course_bag_order_version_conflict'; end if;
    return prior;
  end if;

  select * into transaction_row from public.transactions
    where id = p_transaction and organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
      and status = 'COMPLETED' and voided_at is null and currency = 'TWD' and total_minor = 500;
  if not found then raise exception 'course_bag_invalid_receipt'; end if;
  select count(*), count(*) filter (where type = 'PRODUCT' and quantity = 1
      and reference_id::text = '5f915847-d724-44b9-b07e-06f94b1ef813'
      and unit_price_minor = 500 and line_total_minor = 500)
    into receipt_count, bag_count
    from public.transaction_items where transaction_id = p_transaction
       and organization_id = transaction_row.organization_id;
  if receipt_count <> 1 or bag_count <> 1 then raise exception 'course_bag_invalid_receipt'; end if;

  -- Require the existing, verified eligibility event. This function never
  -- invents an entitlement or converts an unqualified purchase to a grant.
  if not exists (
    select from public.special_activity_checkout_events e
      where e.transaction_id = p_transaction and e.activity_id = release.activity_id
        and e.version = release.rule_version and e.member_id = transaction_row.customer_id::text
        and e.state = 'granted' and e.quantity = 1 and e.expires_at > clock_timestamp()
  ) then raise exception 'course_bag_grant_unconfirmed'; end if;

  -- A void only returns capacity after the entitlement was actually revoked.
  -- Review cases and expired events stay reserved pending reconciliation.
  select count(*) into outstanding from public.course_bag_order_snapshots s
    join public.special_activity_checkout_events e on e.transaction_id = s.transaction_id
      and e.activity_id = release.activity_id
    join public.transactions t on t.id = s.transaction_id
    join public.course_bag_release_versions v on v.id = s.release_id
    where v.activity_id = release.activity_id
      and not (t.status = 'VOIDED' and t.voided_at is not null and e.state = 'revoked');
  if outstanding >= release.capacity then raise exception 'course_bag_sold_out'; end if;

  insert into public.course_bag_order_snapshots(transaction_id, release_id)
    values (p_transaction, p_release);
  return p_release;
end;
$$;
revoke all on function public.reserve_course_bag_order_snapshot(uuid, uuid)
  from public, anon, authenticated, service_role;

commit;
