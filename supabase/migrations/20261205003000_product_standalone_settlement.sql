begin;

create table public.product_checkout_requests (
  organization_id uuid not null references public.organizations(id),
  request_id uuid not null,
  transaction_id uuid not null references public.transactions(id),
  payload jsonb not null,
  primary key (organization_id, request_id),
  unique (transaction_id)
);
alter table public.product_checkout_requests enable row level security;
revoke all on public.product_checkout_requests from public, anon, authenticated, service_role;

-- Staff attest an in-store payment. This RPC does not charge or refund any
-- provider and cannot touch a wallet, package balance or appointment.
create function public.settle_standalone_product_checkout(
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

-- A financial reversal outside Beauty OS must already be confirmed. This
-- routine records a whole-receipt reversal for standalone retail receipts only.
create function public.void_standalone_product_checkout(
  p_org uuid, p_transaction uuid, p_actor text, p_reason text, p_refunded_minor bigint
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare receipt public.transactions%rowtype;
begin
  if nullif(btrim(p_actor), '') is null or nullif(btrim(p_reason), '') is null or length(p_reason) > 500
    or p_refunded_minor is null then raise exception 'Invalid retail reversal' using errcode = '22023'; end if;
  select t.* into receipt from public.transactions t
    join public.product_checkout_requests q on q.transaction_id = t.id and q.organization_id = t.organization_id
    where t.id = p_transaction and t.organization_id = p_org for update of t;
  if not found or receipt.total_minor <> p_refunded_minor then
    raise exception 'Retail receipt or refund amount cannot be verified' using errcode = '23514';
  end if;
  if receipt.status = 'VOIDED' then return receipt.id; end if;
  if receipt.status <> 'COMPLETED' then raise exception 'Retail receipt not reversible' using errcode = '23514'; end if;
  update public.transactions set status='VOIDED', voided_at=clock_timestamp(),
    voided_by=p_actor,void_reason=btrim(p_reason)
    where id=p_transaction and organization_id=p_org;
  return receipt.id;
end;
$$;

revoke all on function public.settle_standalone_product_checkout(uuid,uuid,uuid,text,uuid,jsonb,text,bigint),
  public.void_standalone_product_checkout(uuid,uuid,text,text,bigint) from public, anon, authenticated;
grant execute on function public.settle_standalone_product_checkout(uuid,uuid,uuid,text,uuid,jsonb,text,bigint),
  public.void_standalone_product_checkout(uuid,uuid,text,text,bigint) to service_role;
commit;
