begin;

create table public.course_bag_refund_reviews (
  transaction_id uuid not null,
  position integer not null,
  opened_at timestamptz not null default clock_timestamp(),
  primary key(transaction_id,position),
  foreign key(transaction_id,position) references public.course_bag_units(transaction_id,position)
);
alter table public.course_bag_refund_reviews enable row level security;
revoke all on public.course_bag_refund_reviews from public,anon,authenticated,service_role;

-- The current release remains disabled until a final release row is deliberately
-- published and the exact product is activated. No rows are created here.
create function public.course_bag_atomic_unit_checkout(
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
    select r.id into release_id from public.course_bag_release_versions r where r.activity_id=activity
      and r.rule_version=(select max(version) from public.special_activity_qualification_versions where activity_id=activity)
      and exists(select from public.special_activity_qualification_versions q where q.activity_id=activity
        and q.version=r.rule_version and q.configuration->>'checkoutActive' is distinct from 'true')
      and (select count(*) from public.course_bag_release_versions v where v.activity_id=activity
         and v.rule_version=(select max(version) from public.special_activity_qualification_versions where activity_id=activity))=1;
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

-- A legacy checkout cannot commit this SKU without exactly one reservation
-- for each item, even if the product is enabled in the catalog.
create function public.course_bag_require_paid_units()
returns trigger language plpgsql security definer set search_path='' as $$
declare expected bigint;
begin
  select sum(i.quantity) into expected from public.transaction_items i
    where i.transaction_id=new.transaction_id and i.type='PRODUCT'
      and i.reference_id::text='5f915847-d724-44b9-b07e-06f94b1ef813';
  if (select count(*) from public.course_bag_units where transaction_id=new.transaction_id) is distinct from expected
  then raise exception 'course_bag_reservation_required' using errcode='23514'; end if;
  return null;
end;
$$;
create constraint trigger course_bag_require_paid_units
after insert on public.transaction_items deferrable initially deferred
for each row when (new.type='PRODUCT' and new.reference_id::text='5f915847-d724-44b9-b07e-06f94b1ef813')
execute function public.course_bag_require_paid_units();

create function public.course_bag_handle_receipt_void()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.course_bag_units where transaction_id=new.id) then return null; end if;
  perform public.course_bag_revoke_voided_units(new.id);
  insert into public.course_bag_refund_reviews(transaction_id,position)
    select transaction_id,position from public.course_bag_units where transaction_id=new.id and drawn_at is not null
    on conflict do nothing;
  return null;
end;
$$;
create trigger course_bag_handle_receipt_void after update of status on public.transactions
for each row when (old.status='COMPLETED' and new.status='VOIDED')
execute function public.course_bag_handle_receipt_void();
revoke all on function public.course_bag_require_paid_units(),public.course_bag_handle_receipt_void()
  from public,anon,authenticated,service_role;
commit;
