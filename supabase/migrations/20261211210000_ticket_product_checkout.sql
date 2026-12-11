begin;

-- 結帳時用票券（商品結帳）：收款、收據折扣、扣票同一個交易完成。
-- 一次結帳只用一張產品折扣券；不適用品項原價；有次數上限扣 1 次。
-- 只新增函式，不改舊表資料。存取只給 service_role（店員伺服器）。

create or replace function public.settle_standalone_product_ticket_checkout(
  p_org uuid, p_location uuid, p_customer uuid, p_actor text,
  p_request uuid, p_items jsonb, p_method text, p_received_minor bigint,
  p_wallet_entry uuid
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  payload jsonb;
  prior public.product_checkout_requests%rowtype;
  product_line record;
  receipt_id uuid;
  receipt_number text;
  sale_time timestamptz := clock_timestamp();
  subtotal bigint;
  payable bigint;
  requested_count integer;
  available_count integer;
  wallet public.ticket_wallet_entries%rowtype;
  ticket public.ticket_definitions%rowtype;
  customer_row public.customers%rowtype;
  phone_digits text;
  uses_after integer;
begin
  if p_org is null or p_location is null or p_customer is null or p_request is null
    or p_wallet_entry is null
    or nullif(btrim(p_actor), '') is null or p_method is null
    or p_method not in ('CASH', 'CARD', 'TRANSFER', 'OTHER') or p_received_minor is null
    or p_received_minor < 0 or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Invalid ticket retail settlement' using errcode = '22023';
  end if;
  requested_count := jsonb_array_length(p_items);
  if requested_count not between 1 and 30 or exists (
    select from jsonb_array_elements(p_items) line
      where coalesce(line->>'productId', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        or coalesce(line->>'quantity', '') !~ '^[1-9][0-9]{0,2}$'
        or line ? 'awardId'
  ) then raise exception 'Invalid product lines' using errcode = '22023'; end if;

  payload := jsonb_build_array(p_location,p_customer,p_actor,p_items,p_method,p_received_minor,p_wallet_entry);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:' || p_org || ':' || p_request,0));
  select * into prior from public.product_checkout_requests
    where organization_id = p_org and request_id = p_request;
  if found then
    if prior.payload <> payload then raise exception 'Retail request payload changed' using errcode = '23505'; end if;
    return prior.transaction_id;
  end if;

  if not exists(select from public.locations where id = p_location and organization_id = p_org and is_active)
  then raise exception 'Retail location unavailable' using errcode = '23514'; end if;
  select * into customer_row from public.customers
    where id = p_customer and organization_id = p_org and status = 'ACTIVE';
  if not found then raise exception 'Retail customer unavailable' using errcode = '23514'; end if;

  select * into wallet from public.ticket_wallet_entries
    where id = p_wallet_entry and organization_id = p_org for update;
  if not found or wallet.status <> 'available' then
    raise exception 'Ticket unavailable' using errcode = '23514';
  end if;
  phone_digits := regexp_replace(coalesce(customer_row.phone, ''), '\D', '', 'g');
  if wallet.member_key not in (phone_digits, coalesce(customer_row.phone, ''), coalesce(customer_row.full_name, ''), p_customer::text) then
    raise exception 'Ticket does not belong to customer' using errcode = '23514';
  end if;
  select * into ticket from public.ticket_definitions
    where id = wallet.ticket_definition_id and organization_id = p_org;
  if not found or ticket.kind <> 'product' or ticket.pay_rate is null then
    raise exception 'Ticket is not a product ticket' using errcode = '23514';
  end if;
  if ticket.expires_on is not null and current_date > ticket.expires_on then
    raise exception 'Ticket expired' using errcode = '23514';
  end if;
  if wallet.remaining_uses is not null and wallet.remaining_uses < 1 then
    raise exception 'Ticket uses exhausted' using errcode = '23514';
  end if;

  perform p.id from public.products p where p.organization_id = p_org
    and p.id::text in (select line->>'productId' from jsonb_array_elements(p_items) line)
    order by p.id for update;

  with priced as (
    select p.price_minor * (line->>'quantity')::integer as amount,
      case when jsonb_array_length(ticket.applies_to) = 0
        or exists (
          select from jsonb_array_elements_text(ticket.applies_to) scope
          where scope in ('課程','精油全部','全部','全部適用')
            or position(scope in p.name) > 0
            or position(p.name in scope) > 0
        )
      then round(p.price_minor * (line->>'quantity')::integer * ticket.pay_rate / 100.0)::bigint
      else p.price_minor * (line->>'quantity')::integer end as line_payable
    from jsonb_array_elements(p_items) line
    join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org
    where p.is_active and p.currency = 'TWD'
  )
  select count(*), coalesce(sum(amount),0), coalesce(sum(line_payable),0)
    into available_count, subtotal, payable from priced;
  if available_count <> requested_count or payable <> p_received_minor or subtotal <= 0 then
    raise exception 'Retail price or ticket discount changed' using errcode = '23514';
  end if;
  if not exists (
    select from jsonb_array_elements(p_items) line
    join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org
    where jsonb_array_length(ticket.applies_to) = 0
      or exists (
        select from jsonb_array_elements_text(ticket.applies_to) scope
        where scope in ('課程','精油全部','全部','全部適用')
          or position(scope in p.name) > 0
          or position(p.name in scope) > 0
      )
  ) then raise exception 'Ticket does not apply' using errcode = '23514'; end if;

  receipt_number := public.next_transaction_number(p_org, sale_time);
  insert into public.transactions(
    organization_id,location_id,customer_id,app_id,transaction_number,status,
    subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at
  ) values (
    p_org,p_location,p_customer,'product-sale-' || p_request,
    receipt_number,'COMPLETED',
    subtotal, subtotal - payable, payable,'TWD',p_actor,sale_time
  ) returning id into receipt_id;

  insert into public.product_checkout_requests values(p_org,p_request,receipt_id,payload);

  for product_line in
    select p.*, (line->>'quantity')::integer as quantity, ordinal::integer as ordinal,
      case when jsonb_array_length(ticket.applies_to) = 0
        or exists (
          select from jsonb_array_elements_text(ticket.applies_to) scope
          where scope in ('課程','精油全部','全部','全部適用')
            or position(scope in p.name) > 0
            or position(p.name in scope) > 0
        )
      then round(p.price_minor * (line->>'quantity')::integer * ticket.pay_rate / 100.0)::bigint
      else p.price_minor * (line->>'quantity')::integer end as line_payable
      from jsonb_array_elements(p_items) with ordinality items(line,ordinal)
      join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org
  loop
    insert into public.transaction_items(
      organization_id,transaction_id,type,reference_id,name_snapshot,unit_price_minor,quantity,
      line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order
    ) values (
      p_org,receipt_id,'PRODUCT',product_line.id,product_line.name,product_line.price_minor,product_line.quantity,
      product_line.price_minor * product_line.quantity,
      product_line.price_minor * product_line.quantity - product_line.line_payable,
      product_line.line_payable,product_line.ordinal
    );
  end loop;
  if payable > 0 then
    insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
      values(p_org,receipt_id,p_method::public.payment_method,payable,sale_time);
  end if;

  insert into public.ticket_redemptions(
    organization_id, wallet_entry_id, member_key, checkout_reference, kind, lines,
    original_total, discount_total, payable_total, uses_consumed, balance_consumed,
    status, created_by
  ) values (
    p_org, wallet.id, wallet.member_key, receipt_number, 'product',
    (select coalesce(jsonb_agg(jsonb_build_object(
      'name', p.name, 'unitPrice', p.price_minor,
      'quantity', (line->>'quantity')::integer)), '[]'::jsonb)
     from jsonb_array_elements(p_items) line
     join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org),
    subtotal, subtotal - payable, payable,
    case when wallet.remaining_uses is null then 0 else 1 end, 0,
    'redeemed', p_actor
  );

  uses_after := case when wallet.remaining_uses is null then null else wallet.remaining_uses - 1 end;
  update public.ticket_wallet_entries
    set remaining_uses = uses_after,
        status = case when uses_after is not null and uses_after <= 0 then 'used' else 'available' end,
        used_at = sale_time
    where id = wallet.id and organization_id = p_org;
  return receipt_id;
end;
$$;

revoke all on function public.settle_standalone_product_ticket_checkout(uuid,uuid,uuid,text,uuid,jsonb,text,bigint,uuid)
  from public, anon, authenticated;
grant execute on function public.settle_standalone_product_ticket_checkout(uuid,uuid,uuid,text,uuid,jsonb,text,bigint,uuid)
  to service_role;

commit;
