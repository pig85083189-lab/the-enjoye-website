begin;

-- Restore receipt-only settlement. The approved course-bag wrapper owns
-- both the release snapshot and per-bag entitlements. The existing deferred
-- constraint still rejects bag receipts without a complete set of units.
create or replace function public.settle_standalone_product_checkout(
  p_org uuid, p_location uuid, p_customer uuid, p_actor text,
  p_request uuid, p_items jsonb, p_method text, p_received_minor bigint
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  payload jsonb;
  prior public.product_checkout_requests%rowtype;
  product_line record;
  receipt_id uuid;
  sale_time timestamptz := clock_timestamp();
  total bigint;
  requested_count integer;
  available_count integer;
begin
  if p_org is null or p_location is null or p_customer is null or p_request is null
    or nullif(btrim(p_actor), '') is null or p_method is null
    or p_method not in ('CASH', 'CARD', 'TRANSFER', 'OTHER') or p_received_minor is null
    or p_received_minor < 0 or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Invalid retail settlement' using errcode = '22023';
  end if;
  requested_count := jsonb_array_length(p_items);
  if requested_count not between 1 and 30 or exists (
    select from jsonb_array_elements(p_items) line
      where coalesce(line->>'productId', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        or coalesce(line->>'quantity', '') !~ '^[1-9][0-9]{0,2}$'
  ) then raise exception 'Invalid product lines' using errcode = '22023'; end if;

  payload := jsonb_build_array(p_location,p_customer,p_actor,p_items,p_method,p_received_minor);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:' || p_org || ':' || p_request,0));
  select * into prior from public.product_checkout_requests
    where organization_id = p_org and request_id = p_request;
  if found then
    if prior.payload <> payload then raise exception 'Retail request payload changed' using errcode = '23505'; end if;
    return prior.transaction_id;
  end if;

  if not exists(select from public.locations where id = p_location and organization_id = p_org and is_active)
    or not exists(select from public.customers where id = p_customer and organization_id = p_org and status = 'ACTIVE')
  then raise exception 'Retail location or customer unavailable' using errcode = '23514'; end if;

  perform p.id from public.products p where p.organization_id = p_org
    and p.id::text in (select line->>'productId' from jsonb_array_elements(p_items) line)
    order by p.id for update;

  select count(*), coalesce(sum(p.price_minor * (line->>'quantity')::integer),0)
    into available_count,total
    from jsonb_array_elements(p_items) line
    join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org
    where p.is_active and p.currency = 'TWD';
  if available_count <> requested_count or total <> p_received_minor then
    raise exception 'Retail price or availability changed' using errcode = '23514';
  end if;

  insert into public.transactions(
    organization_id,location_id,customer_id,app_id,transaction_number,status,
    subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at
  ) values (
    p_org,p_location,p_customer,'product-sale-' || p_request,
    public.next_transaction_number(p_org,sale_time),'COMPLETED',
    total,0,total,'TWD',p_actor,sale_time
  ) returning id into receipt_id;

  insert into public.product_checkout_requests values(p_org,p_request,receipt_id,payload);

  for product_line in
    select p.*, (line->>'quantity')::integer as quantity, ordinal::integer as ordinal
      from jsonb_array_elements(p_items) with ordinality items(line,ordinal)
      join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org
  loop
    insert into public.transaction_items(
      organization_id,transaction_id,type,reference_id,name_snapshot,unit_price_minor,quantity,
      line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order
    ) values (
      p_org,receipt_id,'PRODUCT',product_line.id,product_line.name,product_line.price_minor,product_line.quantity,
      product_line.price_minor * product_line.quantity,0,product_line.price_minor * product_line.quantity,product_line.ordinal
    );
  end loop;
  if total > 0 then
    insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
      values(p_org,receipt_id,p_method::public.payment_method,total,sale_time);
  end if;
  return receipt_id;
end;
$$;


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
  -- Use the same request -> product -> activity lock order as retail
  -- settlement, even when an old caller contends for the same ID.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:' || p_org || ':' || p_request,0));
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

commit;
