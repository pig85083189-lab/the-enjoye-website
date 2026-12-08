begin;

-- Oil bag stock continues to live in the bag allocator. These zero-stock
-- records give retail settlement and its refund ledger the usual award IDs.
create table public.special_activity_oil_bag_awards (
  draw_id uuid primary key references public.special_activity_draw_records(id),
  unit_id uuid not null unique references public.special_activity_oil_bag_units(id),
  unit_limit int check (unit_limit > 0),
  units_used int not null default 0 check (units_used >= 0 and (unit_limit is null or units_used <= unit_limit))
);
alter table public.special_activity_oil_bag_awards enable row level security;
revoke all on public.special_activity_oil_bag_awards from public,anon,authenticated,service_role;

create function public.special_activity_issue_oil_bag_retail_award()
returns trigger language plpgsql set search_path='' as $$
declare
  sale public.special_activity_oil_bag_sales%rowtype;
  prize jsonb;
  policy jsonb;
  limit_json jsonb;
  catalog_id uuid;
  grant_id uuid;
begin
  select * into strict sale from public.special_activity_oil_bag_sales
    where organization_id=new.organization_id and request_id=new.request_id;
  prize:=sale.pool_snapshot->(new.prize_slot-1);
  policy:=prize->'policy';
  -- An older frozen order without an explicit quantity policy stays on the
  -- original staging flow. JSON null is the explicit unlimited choice.
  if not (policy ? 'oilPurchaseLimit') then return new; end if;
  limit_json:=policy->'oilPurchaseLimit';
  if (limit_json<>'null'::jsonb and (jsonb_typeof(limit_json)<>'number' or limit_json::text !~ '^[1-9][0-9]{0,5}$'))
    or policy->>'type' is distinct from 'percent_coupon'
    or jsonb_typeof(policy->'items') is distinct from 'array'
    or jsonb_array_length(policy->'items')=0
    or exists(select from jsonb_array_elements(policy->'items') i
      where i->>'kind' is distinct from 'product' or coalesce(sale.configuration->'oilBag'->'eligibleProducts' ? (i->>'id'),false)=false)
  then raise exception 'oil_bag_invalid_purchase_policy' using errcode='23514'; end if;
  policy:=jsonb_build_object('minimum',0,'stackable',false) || policy;
  insert into public.special_activity_entitlements(activity_id,member_id,grant_key,granted,used)
  values(sale.activity_id,sale.customer_id::text,new.id,0,0)
  on conflict (activity_id,member_id) do nothing;
  select id into strict grant_id from public.special_activity_entitlements
    where activity_id=sale.activity_id and member_id=sale.customer_id::text
      and granted=0 and used=0;
  insert into public.special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining,award_snapshot)
  values(sale.activity_id,prize->>'name',1,0,0,policy) returning id into catalog_id;
  insert into public.special_activity_draw_records(id,activity_id,member_id,entitlement_id,prize_id,request_id,prize_name,created_at)
  values(new.id,sale.activity_id,sale.customer_id::text,grant_id,catalog_id,new.id,prize->>'name',new.drawn_at);
  insert into public.special_activity_oil_bag_awards(draw_id,unit_id,unit_limit)
  values(new.id,new.id,nullif(limit_json,'null'::jsonb)::integer);
  return new;
end;
$$;
revoke all on function public.special_activity_issue_oil_bag_retail_award() from public,anon,authenticated,service_role;
create trigger special_activity_issue_oil_bag_retail_award after update of drawn_at
on public.special_activity_oil_bag_units for each row
when(old.drawn_at is null and new.drawn_at is not null)
execute function public.special_activity_issue_oil_bag_retail_award();

create function public.special_activity_oil_bag_retail_source_valid(p_draw uuid,p_lock boolean)
returns boolean language plpgsql set search_path='' as $$
begin
  if p_lock then
    perform t.id from public.special_activity_oil_bag_awards a
    join public.special_activity_oil_bag_units u on u.id=a.unit_id
    join public.special_activity_oil_bag_sales s using(organization_id,request_id)
    join public.transactions t on t.id=s.receipt_id and t.organization_id=s.organization_id and t.customer_id=s.customer_id
    where a.draw_id=p_draw and not u.review_required and u.revoked_at is null
      and t.status='COMPLETED' and t.voided_at is null for share of t;
  else
    perform t.id from public.special_activity_oil_bag_awards a
    join public.special_activity_oil_bag_units u on u.id=a.unit_id
    join public.special_activity_oil_bag_sales s using(organization_id,request_id)
    join public.transactions t on t.id=s.receipt_id and t.organization_id=s.organization_id and t.customer_id=s.customer_id
    where a.draw_id=p_draw and not u.review_required and u.revoked_at is null
      and t.status='COMPLETED' and t.voided_at is null;
  end if;
  return found;
end;
$$;
revoke all on function public.special_activity_oil_bag_retail_source_valid(uuid,boolean) from public,anon,authenticated,service_role;

-- The checkout request and line items have already been written in the
-- enclosing settlement. Failure here also rolls those writes back.
create function public.special_activity_consume_oil_bag_quantity()
returns trigger language plpgsql set search_path='' as $$
declare n int;
begin
  if not exists(select 1 from public.special_activity_oil_bag_awards where draw_id=new.draw_id) then return new; end if;
  if not public.special_activity_oil_bag_retail_source_valid(new.draw_id,true)
    or new.reason is distinct from 'Retail checkout' then
    raise exception 'oil_bag_source_unavailable' using errcode='23514';
  end if;
  select line.quantity into strict n from public.product_checkout_requests r
  cross join lateral jsonb_array_elements(r.payload->3) with ordinality cart(item,ord)
  join public.transaction_items line on line.transaction_id=r.transaction_id and line.organization_id=r.organization_id
    and line.sort_order=cart.ord and line.reference_id=cart.item->>'productId' and line.type='PRODUCT'
  where r.request_id=new.request_id and r.transaction_id=new.transaction_id
    and cart.item->>'awardId'=new.draw_id::text and line.discount_amount_minor>0;
  update public.special_activity_oil_bag_awards set units_used=units_used+n where draw_id=new.draw_id
    and n>0 and (unit_limit is null or units_used+n<=unit_limit);
  if not found then raise exception 'oil_bag_purchase_quantity_exceeded' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_consume_oil_bag_quantity() from public,anon,authenticated,service_role;
create trigger special_activity_consume_oil_bag_quantity before insert on public.special_activity_award_uses
for each row execute function public.special_activity_consume_oil_bag_quantity();

create or replace function public.special_activity_retail_awards(p_org uuid,p_member uuid,p_items jsonb,p_use_awards boolean)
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
      public.special_activity_award_saving(d.award_snapshot->>'type',(d.award_snapshot->>'amount')::bigint,p.price_minor,'product') *
        (case when oil.draw_id is null then 1 else (i.item->>'quantity')::int end) saving
    from jsonb_array_elements(p_items) with ordinality i(item,ordinal)
    join public.products p on p.id::text=i.item->>'productId' and p.organization_id=p_org
    join public.special_activity_draw_records d on d.member_id=p_member::text
      and (not p_use_awards or d.id::text=i.item->>'awardId')
    join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
    left join public.special_activity_oil_bag_awards oil on oil.draw_id=d.id
    where a.id<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and d.award_snapshot->>'type' in ('fixed_price','cash_coupon','percent_coupon','free_product')
      and ((oil.draw_id is null and a.qualification_activated_at is not null)
          or (oil.draw_id is not null and a.qualification_activated_at is null
            and public.special_activity_oil_bag_retail_source_valid(d.id,false)
            and (oil.unit_limit is null or oil.units_used+(i.item->>'quantity')::int<=oil.unit_limit)))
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

commit;
