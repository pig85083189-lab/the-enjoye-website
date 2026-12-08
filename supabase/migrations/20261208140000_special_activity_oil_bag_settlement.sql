begin;

-- Private isolated checkout. Existing retail and draw routes do not call it.
create table public.special_activity_oil_bag_sales (
  organization_id uuid not null references public.organizations(id),
  request_id uuid not null,
  activity_id uuid not null,
  version integer not null,
  customer_id uuid not null references public.customers(id),
  receipt_id uuid not null unique references public.transactions(id),
  quantity integer not null check(quantity between 1 and 999),
  configuration jsonb not null,
  pool_snapshot jsonb not null,
  checkout_payload jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(organization_id,request_id),
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version)
);

create table public.special_activity_oil_bag_units (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  request_id uuid not null,
  ordinal integer not null check(ordinal between 1 and 999),
  expires_at timestamptz not null,
  prize_slot integer check(prize_slot>0),
  drawn_at timestamptz,
  revoked_at timestamptz,
  review_required boolean not null default false,
  unique(organization_id,request_id,ordinal),
  foreign key(organization_id,request_id) references public.special_activity_oil_bag_sales(organization_id,request_id),
  check((prize_slot is null)=(drawn_at is null)),
  check(revoked_at is null or drawn_at is null)
);
create index special_activity_oil_bag_sales_activity on public.special_activity_oil_bag_sales(activity_id);
alter table public.special_activity_oil_bag_sales enable row level security;
alter table public.special_activity_oil_bag_units enable row level security;
revoke all on public.special_activity_oil_bag_sales,public.special_activity_oil_bag_units
  from public,anon,authenticated,service_role;

create function public.special_activity_stage_oil_bag_checkout(
 p_org uuid,p_activity uuid,p_version integer,p_location uuid,p_customer uuid,p_actor text,
 p_request uuid,p_items jsonb,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare previous public.special_activity_oil_bag_sales%rowtype; program jsonb; rules jsonb; pool jsonb;
 bag_product text; bag_count integer; capacity bigint; allocated bigint; eligible_products jsonb;
 receipt uuid; expires integer; payload jsonb;
begin
 if p_org is null or p_activity is null or p_version is null or p_location is null or p_customer is null or p_request is null
   or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER') or p_received is null or p_received<=0
   or not coalesce(public.is_operational_staff_id(p_actor),false)
   or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' or jsonb_typeof(p_items) is distinct from 'array'
 then raise exception 'invalid_oil_bag_checkout' using errcode='22023'; end if;

 if jsonb_array_length(p_items) not between 2 and 30 or exists(select 1 from jsonb_array_elements(p_items) line
     where jsonb_typeof(line) is distinct from 'object'
       or not (line ?& array['productId','quantity'])
       or (line-'productId'-'quantity')<>'{}'::jsonb
       or coalesce(line->>'productId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       or jsonb_typeof(line->'quantity') is distinct from 'number'
       or coalesce(line->>'quantity','') !~ '^[1-9][0-9]{0,2}$'
       or line->>'productId'='5f915847-d724-44b9-b07e-06f94b1ef813')
 then raise exception 'invalid_oil_bag_lines' using errcode='22023'; end if;
 if (select count(distinct line->>'productId') from jsonb_array_elements(p_items) line)<>jsonb_array_length(p_items)
 then raise exception 'duplicate_oil_bag_cart_line' using errcode='22023'; end if;

 payload:=jsonb_build_array(p_activity,p_version,p_location,p_customer,p_actor,p_items,p_method,p_received);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('oil-bag-receipt:'||p_org||':'||p_request,0));
 select * into previous from public.special_activity_oil_bag_sales where organization_id=p_org and request_id=p_request;
 if found then
   if previous.checkout_payload is distinct from payload then raise exception 'oil_bag_request_changed' using errcode='23505'; end if;
   return previous.receipt_id;
 end if;
 if not coalesce(public.customer_line_membership_is_current(p_org,p_customer),false)
 then raise exception 'oil_bag_member_required' using errcode='23514'; end if;

 select a.draft->'prizePool' into pool from public.special_activity_designs a
  where a.id=p_activity and a.organization_id=p_org and a.status='draft' and a.qualification_activated_at is null for update;
 if not found or jsonb_typeof(pool) is distinct from 'array' then raise exception 'oil_bag_draft_unavailable'; end if;
 select configuration into program from public.special_activity_qualification_versions
   where activity_id=p_activity and version=p_version
     and version=(select max(v.version) from public.special_activity_qualification_versions v where v.activity_id=p_activity);
 if not found or program->>'checkoutActive' is distinct from 'false' or program ? 'topUpTiers'
 then raise exception 'oil_bag_draft_unavailable'; end if;
 rules:=program->'oilBag';
 bag_product:=rules->>'productId';
 eligible_products:=rules->'eligibleProducts';

 if coalesce(bag_product,'') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   or bag_product='5f915847-d724-44b9-b07e-06f94b1ef813'
   or jsonb_typeof(eligible_products) is distinct from 'array'
   or coalesce(program->>'validDays','') !~ '^[1-9][0-9]{0,3}$'
 then raise exception 'oil_bag_draft_unavailable'; end if;
 expires:=(program->>'validDays')::integer;
 if expires>3650 or jsonb_array_length(eligible_products) not between 1 and 50
   or eligible_products ? bag_product
   or exists(select 1 from jsonb_array_elements_text(eligible_products) p(id)
       where not exists(select 1 from public.products q where q.id::text=p.id and q.organization_id=p_org
          and q.is_active and q.currency='TWD' and q.price_minor>0))
   or not exists(select 1 from public.products p where p.id::text=bag_product and p.organization_id=p_org
      and p.is_active and p.currency='TWD' and p.price_minor=500)
 then raise exception 'oil_bag_draft_unavailable'; end if;

 select (line->>'quantity')::integer into bag_count from jsonb_array_elements(p_items) line where line->>'productId'=bag_product;
 if bag_count is null or not exists(select 1 from jsonb_array_elements(p_items) line where eligible_products ? (line->>'productId'))
 then raise exception 'oil_bag_requires_eligible_product_and_bag' using errcode='23514'; end if;
 if jsonb_array_length(pool) not between 1 and 50 or exists(select 1 from jsonb_array_elements(pool) prize
    where coalesce(prize->'policy'->>'type','')<>'percent_coupon'
      or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]?$'
      or coalesce(prize->'policy'->>'uses','') !~ '^[1-9][0-9]?$|^100$'
      or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
      or nullif(btrim(prize->>'name'),'') is null
      or not exists(select 1 from jsonb_array_elements(prize->'policy'->'items') item
          where item->>'kind'='product' and eligible_products ? (item->>'id')))
 then raise exception 'oil_bag_pool_invalid'; end if;
 if exists(select 1 from public.special_activity_oil_bag_sales
     where activity_id=p_activity and pool_snapshot is distinct from pool)
 then raise exception 'oil_bag_pool_changed'; end if;

 select sum((prize->>'stock')::bigint) into capacity from jsonb_array_elements(pool) prize;
 select count(*) into allocated from public.special_activity_oil_bag_sales s
   join public.special_activity_oil_bag_units u using(organization_id,request_id)
   where s.activity_id=p_activity and u.revoked_at is null;
 if allocated+bag_count>capacity then raise exception 'oil_bag_sold_out' using errcode='23514'; end if;

 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_request,0));
 if exists(select 1 from public.product_checkout_requests where organization_id=p_org and request_id=p_request)
 then raise exception 'oil_bag_request_changed' using errcode='23505'; end if;
 -- Existing settlement verifies the full cart total and applies retail stock.
 receipt:=public.settle_standalone_product_checkout(
    p_org,p_location,p_customer,p_actor,p_request,p_items,p_method,p_received
 );
 if not exists(select 1 from public.transactions t where t.id=receipt and t.organization_id=p_org
      and t.customer_id=p_customer and t.status='COMPLETED' and t.voided_at is null and t.total_minor=p_received)
   or (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
       where p.organization_id=p_org and p.transaction_id=receipt)<>p_received
   or not exists(select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=receipt
       and i.type='PRODUCT' and i.reference_id=bag_product and i.quantity=bag_count
       and i.unit_price_minor=500 and i.line_total_minor=500*bag_count and i.discount_amount_minor=0)
   or not exists(select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=receipt
       and i.type='PRODUCT' and eligible_products ? i.reference_id and i.line_total_minor>0)
 then raise exception 'oil_bag_receipt_unconfirmed'; end if;

 insert into public.special_activity_oil_bag_sales(organization_id,request_id,activity_id,version,customer_id,
   receipt_id,quantity,configuration,pool_snapshot,checkout_payload)
 values(p_org,p_request,p_activity,p_version,p_customer,receipt,bag_count,program,pool,payload);
 insert into public.special_activity_oil_bag_units(organization_id,request_id,ordinal,expires_at)
 select p_org,p_request,i,clock_timestamp()+make_interval(days=>expires) from generate_series(1,bag_count) i;
 return receipt;
end;
$$;

create function public.special_activity_stage_draw_oil_bag(p_org uuid,p_member uuid,p_unit uuid)
returns jsonb language plpgsql set search_path='' as $$
declare sale public.special_activity_oil_bag_sales%rowtype; unit public.special_activity_oil_bag_units%rowtype;
  weight_total bigint; ticket bigint; sample bigint; entropy bytea; selected record;
begin
 select s.* into sale from public.special_activity_oil_bag_sales s
  join public.special_activity_oil_bag_units u using(organization_id,request_id)
  where s.organization_id=p_org and s.customer_id=p_member and u.id=p_unit;
 if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'oil_bag_draw_unavailable'; end if;
 perform 1 from public.special_activity_designs where id=sale.activity_id and status='draft' for update;
 if not found then raise exception 'oil_bag_draw_unavailable'; end if;
 select * into unit from public.special_activity_oil_bag_units where id=p_unit for update;
 if unit.prize_slot is not null then return sale.pool_snapshot->(unit.prize_slot-1); end if;
 if unit.review_required or unit.revoked_at is not null or unit.expires_at<=clock_timestamp()
 then raise exception 'oil_bag_draw_unavailable'; end if;
 perform 1 from public.transactions where id=sale.receipt_id and organization_id=p_org
   and customer_id=p_member and status='COMPLETED' and voided_at is null for share;
 if not found then raise exception 'oil_bag_draw_unavailable'; end if;

 select sum((p.prize->>'weight')::bigint) into weight_total
  from jsonb_array_elements(sale.pool_snapshot) with ordinality p(prize,slot)
  where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_oil_bag_sales s
    join public.special_activity_oil_bag_units u using(organization_id,request_id)
    where s.activity_id=sale.activity_id and u.prize_slot=p.slot);
 if coalesce(weight_total,0)<=0 then raise exception 'oil_bag_sold_out'; end if;
 loop
   entropy:=extensions.gen_random_bytes(4);
   sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3);
   exit when sample<4294967296::bigint-(4294967296::bigint%weight_total);
 end loop;
 ticket:=sample%weight_total;
 for selected in select p.prize,p.slot from jsonb_array_elements(sale.pool_snapshot) with ordinality p(prize,slot)
   where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_oil_bag_sales s
    join public.special_activity_oil_bag_units u using(organization_id,request_id)
    where s.activity_id=sale.activity_id and u.prize_slot=p.slot) order by p.slot
 loop
   if ticket<(selected.prize->>'weight')::bigint then
     update public.special_activity_oil_bag_units set prize_slot=selected.slot,drawn_at=clock_timestamp() where id=p_unit;
     return selected.prize;
   end if;
   ticket:=ticket-(selected.prize->>'weight')::bigint;
 end loop;
 raise exception 'oil_bag_draw_unavailable';
end;
$$;

create function public.special_activity_stage_reconcile_oil_bag(p_org uuid,p_receipt uuid)
returns integer language plpgsql set search_path='' as $$
declare sold public.special_activity_oil_bag_sales%rowtype; n integer;
begin
 select * into sold from public.special_activity_oil_bag_sales where organization_id=p_org and receipt_id=p_receipt;
 if not found then return 0; end if;
 perform 1 from public.special_activity_designs where id=sold.activity_id for update;
 if not exists(select 1 from public.transactions where id=p_receipt and organization_id=p_org
     and status='VOIDED' and voided_at is not null) then return 0; end if;
 update public.special_activity_oil_bag_units set revoked_at=clock_timestamp()
   where organization_id=p_org and request_id=sold.request_id and revoked_at is null and drawn_at is null;
 get diagnostics n=row_count;
 update public.special_activity_oil_bag_units set review_required=true
   where organization_id=p_org and request_id=sold.request_id and drawn_at is not null and not review_required;
 return n;
end;
$$;

revoke all on function public.special_activity_stage_oil_bag_checkout(uuid,uuid,integer,uuid,uuid,text,uuid,jsonb,text,bigint),
 public.special_activity_stage_draw_oil_bag(uuid,uuid,uuid),
 public.special_activity_stage_reconcile_oil_bag(uuid,uuid)
 from public,anon,authenticated,service_role;

commit;
