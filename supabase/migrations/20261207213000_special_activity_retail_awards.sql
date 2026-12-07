begin;

alter table public.special_activity_award_uses add column transaction_id uuid references public.transactions(id);
create index special_activity_award_uses_receipt_idx on public.special_activity_award_uses(transaction_id) where transaction_id is not null;

-- A use applies to one unit of one eligible line. Cash vouchers are capped by
-- that unit's price; percentages round down to whole TWD.
create function public.special_activity_award_saving(p_type text,p_amount bigint,p_unit_price bigint,p_kind text)
returns bigint language sql immutable set search_path='' as $$
  select case
    when p_unit_price<=0 or p_amount<0 then null
    when p_type='fixed_price' and p_amount>0 and p_amount<p_unit_price then p_unit_price-p_amount
    when p_type='cash_coupon' and p_amount>0 then least(p_unit_price,p_amount)
    when p_type='percent_coupon' and p_amount between 1 and 100 then floor(p_unit_price::numeric*p_amount/100)::bigint
    when p_type='free_product' and p_kind='product' then p_unit_price
    when p_type='free_service' and p_kind='service' then p_unit_price
    when p_type='package_price' and p_kind='package' and p_amount>0 and p_amount<p_unit_price then p_unit_price-p_amount
    else null end;
$$;
revoke all on function public.special_activity_award_saving(text,bigint,bigint,text) from public,anon,authenticated,service_role;

create function public.special_activity_retail_awards(p_org uuid,p_member uuid,p_items jsonb,p_use_awards boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  subtotal bigint;
  unavailable integer;
  selected_count integer;
  choices jsonb;
  all_stackable boolean;
begin
  if p_org is null or p_member is null or p_use_awards is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'award_invalid_cart' using errcode='22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 30 or exists(select from jsonb_array_elements(p_items) i
    where coalesce(i->>'productId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,2}$'
      or (i ? 'awardId' and coalesce(i->>'awardId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')) then
    raise exception 'award_invalid_cart' using errcode='22023';
  end if;
  if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then
    raise exception 'award_invalid_member' using errcode='23514';
  end if;
  if exists(select from jsonb_array_elements(p_items) i
    where i->>'productId'='5f915847-d724-44b9-b07e-06f94b1ef813') then
    raise exception 'award_protected_product' using errcode='23514';
  end if;

  if p_use_awards then
    -- Use the same order for concurrent retail carts and existing inventory operations.
    perform p.id from public.products p join jsonb_array_elements(p_items) i on i->>'productId'=p.id::text
      where p.organization_id=p_org order by p.id for update of p;
    perform d.id from public.special_activity_draw_records d join jsonb_array_elements(p_items) i on i->>'awardId'=d.id::text
      where d.member_id=p_member::text order by d.id for update of d;
  end if;
  select coalesce(sum(p.price_minor*(i->>'quantity')::integer),0),count(*) filter(where p.id is null)
    into subtotal,unavailable from jsonb_array_elements(p_items) i
    left join public.products p on p.id::text=i->>'productId' and p.organization_id=p_org and p.is_active and p.currency='TWD';
  if unavailable>0 then raise exception 'award_product_unavailable' using errcode='23514'; end if;
  if p_use_awards and (select count(*)<>count(distinct i->>'awardId') from jsonb_array_elements(p_items) i where i ? 'awardId')
    then raise exception 'award_repeated_in_cart' using errcode='23514'; end if;

  with eligible as (
    select d.id, d.prize_name, d.expires_at, d.award_snapshot, p.id product_id, i.ordinal,
      public.special_activity_award_saving(d.award_snapshot->>'type',(d.award_snapshot->>'amount')::bigint,p.price_minor,'product') saving
    from jsonb_array_elements(p_items) with ordinality i(item,ordinal)
    join public.products p on p.id::text=i.item->>'productId' and p.organization_id=p_org
    join public.special_activity_draw_records d on d.member_id=p_member::text
      and (not p_use_awards or d.id::text=i.item->>'awardId')
    join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org and a.qualification_activated_at is not null
    where a.id<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and d.award_snapshot->>'type' in ('fixed_price','cash_coupon','percent_coupon','free_product')
      and d.redeemed_at is null and not d.review_required and (d.expires_at is null or d.expires_at>clock_timestamp())
      and (d.award_snapshot->>'minimum')::bigint<=subtotal
      and (select count(*) from public.special_activity_award_uses u where u.draw_id=d.id)<(d.award_snapshot->>'uses')::int
      and exists(select from jsonb_array_elements(d.award_snapshot->'items') k where k->>'kind'='product' and k->>'id'=p.id::text)
  )
  select coalesce(jsonb_agg(jsonb_build_object('awardId',id,'name',prize_name,'productId',product_id,
    'ordinal',ordinal,'saving',saving,'expiresAt',expires_at) order by ordinal,id),'[]'::jsonb),
    count(*),bool_and(award_snapshot->>'stackable'='true')
  into choices,selected_count,all_stackable from eligible where saving>0;
  if p_use_awards and (selected_count not between 1 and 30
    or selected_count<>(select count(*) from jsonb_array_elements(p_items) i where i ? 'awardId')
    or (selected_count>1 and not all_stackable)) then
    raise exception 'award_unavailable_or_not_stackable' using errcode='23514';
  end if;
  return jsonb_build_object('subtotal',subtotal,'choices',choices);
end;
$$;
revoke all on function public.special_activity_retail_awards(uuid,uuid,jsonb,boolean) from public,anon,authenticated,service_role;
create function public.special_activity_retail_award_quote(p_org uuid,p_member uuid,p_items jsonb)
returns jsonb language sql security definer set search_path='' as $$
  select public.special_activity_retail_awards(p_org,p_member,p_items,false);
$$;
revoke all on function public.special_activity_retail_award_quote(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_retail_award_quote(uuid,uuid,jsonb) to service_role;

-- Refund does not erase the receipt or restore the award automatically.
create function public.special_activity_review_refunded_award()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.special_activity_draw_records d set review_required=true
    from public.special_activity_award_uses u where u.draw_id=d.id and u.transaction_id=new.id;
  return null;
end;
$$;
revoke all on function public.special_activity_review_refunded_award() from public,anon,authenticated,service_role;
create trigger special_activity_review_voided_award after update of status on public.transactions
for each row when(old.status='COMPLETED' and new.status='VOIDED') execute function public.special_activity_review_refunded_award();

create function public.special_activity_award_receipt_history(p_org uuid,p_activity uuid,p_member uuid)
returns table(draw_id uuid,number text,used_at timestamptz,status text)
language sql stable security definer set search_path='' as $$
  select d.id,t.transaction_number,u.used_at,t.status::text
  from public.special_activity_award_uses u
  join public.special_activity_draw_records d on d.id=u.draw_id
  join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
  join public.transactions t on t.id=u.transaction_id and t.organization_id=p_org and t.customer_id=p_member
  where d.activity_id=p_activity and d.member_id=p_member::text
    and public.customer_line_membership_is_current(p_org,p_member)
  order by u.used_at desc,u.request_id limit 200;
$$;
revoke all on function public.special_activity_award_receipt_history(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_award_receipt_history(uuid,uuid,uuid) to service_role;

create function public.settle_standalone_product_checkout_internal(
  p_org uuid, p_location uuid, p_customer uuid, p_actor text,
  p_request uuid, p_items jsonb, p_method text, p_received_minor bigint, p_payments jsonb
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
  retail_quote jsonb;
  discount bigint:=0;
  line_saving bigint;
  choice jsonb;
  award_id uuid;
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
  if p_payments is not null then
    if jsonb_typeof(p_payments) is distinct from 'array' then raise exception 'Invalid payments' using errcode='22023'; end if;
    if jsonb_array_length(p_payments)>4 or exists(select 1 from jsonb_array_elements(p_payments) x
      where coalesce(x->>'method','') not in ('CASH','CARD','TRANSFER','OTHER') or coalesce(x->>'amount','') !~ '^[1-9][0-9]{0,8}$')
      or (select coalesce(sum((x->>'amount')::bigint),0) from jsonb_array_elements(p_payments) x)<>p_received_minor
      then raise exception 'Invalid payments' using errcode='22023'; end if;
    payload:=payload||jsonb_build_array(p_payments);
  end if;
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
  if p_payments is not null then
    retail_quote:=public.special_activity_retail_awards(p_org,p_customer,p_items,true);
    select coalesce(sum((x->>'saving')::bigint),0) into discount from jsonb_array_elements(retail_quote->'choices') x;
  elsif exists(select from jsonb_array_elements(p_items) x where x ? 'awardId') then
    raise exception 'Award settlement required' using errcode='22023';
  end if;
  if available_count <> requested_count or total-discount <> p_received_minor then
    raise exception 'Retail price or availability changed' using errcode = '23514';
  end if;

  insert into public.transactions(
    organization_id,location_id,customer_id,app_id,transaction_number,status,
    subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at
  ) values (
    p_org,p_location,p_customer,'product-sale-' || p_request,
    public.next_transaction_number(p_org,sale_time),'COMPLETED',
    total,discount,total-discount,'TWD',p_actor,sale_time
  ) returning id into receipt_id;

  insert into public.product_checkout_requests values(p_org,p_request,receipt_id,payload);

  for product_line in
    select p.*, (line->>'quantity')::integer as quantity, ordinal::integer as ordinal
      from jsonb_array_elements(p_items) with ordinality items(line,ordinal)
      join public.products p on p.id::text = line->>'productId' and p.organization_id = p_org
  loop
    select coalesce(sum((x->>'saving')::bigint),0) into line_saving from jsonb_array_elements(retail_quote->'choices') x
      where (x->>'ordinal')::integer=product_line.ordinal;
    insert into public.transaction_items(
      organization_id,transaction_id,type,reference_id,name_snapshot,unit_price_minor,quantity,
      line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order
    ) values (
      p_org,receipt_id,'PRODUCT',product_line.id,product_line.name,product_line.price_minor,product_line.quantity,
      product_line.price_minor * product_line.quantity,line_saving,product_line.price_minor * product_line.quantity-line_saving,product_line.ordinal
    );
  end loop;
  if p_payments is not null then
    insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
      select p_org,receipt_id,(x->>'method')::public.payment_method,(x->>'amount')::bigint,sale_time
      from jsonb_array_elements(p_payments) x;
    for choice in select value from jsonb_array_elements(retail_quote->'choices') loop
      award_id:=(choice->>'awardId')::uuid;
      insert into public.special_activity_award_uses(draw_id,request_id,actor,reason,transaction_id)
        values(award_id,p_request,p_actor,'Retail checkout',receipt_id);
      update public.special_activity_draw_records d set redeemed_at=sale_time,redeemed_by=p_actor,redemption_reason='Retail checkout'
      where d.id=award_id and (select count(*) from public.special_activity_award_uses u where u.draw_id=d.id)
        >= (d.award_snapshot->>'uses')::integer;
    end loop;
  elsif total > 0 then
    insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
      values(p_org,receipt_id,p_method::public.payment_method,total,sale_time);
  end if;
  return receipt_id;
end;
$$;



revoke all on function public.settle_standalone_product_checkout_internal(uuid,uuid,uuid,text,uuid,jsonb,text,bigint,jsonb) from public,anon,authenticated,service_role;

create or replace function public.settle_standalone_product_checkout(
  p_org uuid,p_location uuid,p_customer uuid,p_actor text,p_request uuid,p_items jsonb,p_method text,p_received_minor bigint
) returns uuid language sql security definer set search_path='' as $$
  select public.settle_standalone_product_checkout_internal(p_org,p_location,p_customer,p_actor,p_request,p_items,p_method,p_received_minor,null)
$$;

create function public.settle_standalone_product_award_checkout(
  p_org uuid,p_location uuid,p_customer uuid,p_actor text,p_request uuid,p_items jsonb,p_received_minor bigint,p_payments jsonb
) returns uuid language sql security definer set search_path='' as $$
  select public.settle_standalone_product_checkout_internal(p_org,p_location,p_customer,p_actor,p_request,p_items,'OTHER',p_received_minor,p_payments)
  where p_payments is not null
$$;
revoke all on function public.settle_standalone_product_award_checkout(uuid,uuid,uuid,text,uuid,jsonb,bigint,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.settle_standalone_product_award_checkout(uuid,uuid,uuid,text,uuid,jsonb,bigint,jsonb) to service_role;
commit;
