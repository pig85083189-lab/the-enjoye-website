begin;

-- This private staging path is for a separate promotion and cannot issue
-- anything into the protected historic course-bag release.
create table public.special_activity_qualified_course_bag_orders (
  organization_id uuid not null references public.organizations(id),
  request_id uuid not null,
  activity_id uuid not null,
  version integer not null,
  customer_id uuid not null references public.customers(id),
  booking_receipt_id uuid not null references public.special_activity_booking_evidence(transaction_id),
  bag_receipt_id uuid not null unique references public.transactions(id),
  quantity integer not null check(quantity between 1 and 999),
  booking_snapshot jsonb not null,
  configuration_snapshot jsonb not null,
  pool_snapshot jsonb not null,
  checkout_payload jsonb not null,
  expires_at timestamptz not null,
  primary key(organization_id,request_id),
  unique(activity_id,booking_receipt_id),
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version)
);
alter table public.special_activity_qualified_course_bag_orders enable row level security;
revoke all on public.special_activity_qualified_course_bag_orders from public,anon,authenticated,service_role;

create function public.special_activity_stage_course_bag_checkout(
 p_org uuid,p_activity uuid,p_version integer,p_location uuid,p_member uuid,p_actor text,
 p_request uuid,p_booking_receipt uuid,p_quantity integer,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare prior public.special_activity_qualified_course_bag_orders%rowtype;
 booking public.special_activity_booking_evidence%rowtype;
 config jsonb; pool jsonb; product_id text; receipt uuid; payload jsonb; valid_days integer;
begin
 if p_org is null or p_activity is null or p_version is null or p_location is null or p_member is null
   or p_request is null or p_booking_receipt is null
   or p_quantity is null or p_quantity not between 1 and 999
   or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
   or p_received is distinct from p_quantity::bigint*500
   or not coalesce(public.is_operational_staff_id(p_actor),false)
   or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b'
 then raise exception 'course_bag_checkout_invalid' using errcode='22023'; end if;

 payload:=jsonb_build_array(p_activity,p_version,p_location,p_member,p_actor,p_booking_receipt,p_quantity,p_method,p_received);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('qualified-course-bag:'||p_org||':'||p_request,0));
 select * into prior from public.special_activity_qualified_course_bag_orders where organization_id=p_org and request_id=p_request;
 if found then
   if prior.checkout_payload is distinct from payload then raise exception 'course_bag_request_changed' using errcode='23505'; end if;
   return prior.bag_receipt_id;
 end if;
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'course_bag_member_required' using errcode='23514'; end if;

 select a.draft->'prizePool' into pool from public.special_activity_designs a where a.id=p_activity and a.organization_id=p_org
   and a.status='draft' and a.qualification_activated_at is null for update;
 if not found or jsonb_typeof(pool) is distinct from 'array' then raise exception 'course_bag_draft_unavailable'; end if;
 select v.configuration into config from public.special_activity_qualification_versions v
   where v.activity_id=p_activity and v.version=p_version
     and v.version=(select max(w.version) from public.special_activity_qualification_versions w where w.activity_id=p_activity);
 if not found or config->>'runtimeVersion' is distinct from '2' or config->>'checkoutActive' is distinct from 'false'
   or jsonb_typeof(config->'conditions') is distinct from 'array' or config ? 'oilBag' or config ? 'topUpTiers'
 then raise exception 'course_bag_draft_unavailable'; end if;
 product_id:=config->'courseBag'->>'productId';
 if coalesce(product_id,'') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   or product_id='5f915847-d724-44b9-b07e-06f94b1ef813'
   or coalesce(config->>'validDays','') !~ '^[1-9][0-9]{0,3}$'
   or not exists(select 1 from public.products p where p.id::text=product_id and p.organization_id=p_org
         and p.is_active and p.currency='TWD' and p.price_minor=500)
 then raise exception 'course_bag_draft_unavailable'; end if;
 valid_days:=(config->>'validDays')::integer;
 if valid_days>3650 or jsonb_array_length(pool) not between 1 and 50
  or exists(select 1 from jsonb_array_elements(pool) prize
    where coalesce(prize->'policy'->>'type','')<>'fixed_price'
      or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
      or not exists(select 1 from jsonb_array_elements(prize->'policy'->'items') item where item->>'kind'='service'))
 then raise exception 'course_bag_pool_invalid'; end if;
 if exists(select 1 from public.special_activity_qualified_course_bag_orders
     where activity_id=p_activity and pool_snapshot is distinct from pool)
   or (select coalesce(sum(quantity),0) from public.special_activity_qualified_course_bag_orders t
       where t.activity_id=p_activity)+p_quantity>(select sum((x->>'stock')::bigint) from jsonb_array_elements(pool) x)
 then raise exception 'course_bag_pool_unavailable'; end if;

 -- Booking evidence is imported by the existing server-only cross-DB bridge.
 -- Require a fresh observation for this member, and do not use a browser-
 -- supplied course name, amount, payment state, or cross-database ID mapping.
 select * into booking from public.special_activity_booking_evidence
   where organization_id=p_org and transaction_id=p_booking_receipt and customer_id=p_member
     and status='COMPLETED' and total_minor>0
     and observed_at between clock_timestamp()-interval '3 minutes' and clock_timestamp()
   for share;
 if not found or not exists(
    select 1 from jsonb_array_elements(config->'conditions') c
      cross join lateral jsonb_array_elements(jsonb_build_array(c)||coalesce(c->'alternatives','[]'::jsonb)) entry
      where c->>'kind'='service' and
        (entry->>'value'=any(booking.service_keys) or entry->>'reference'=any(booking.service_keys)))
   or not public.special_activity_verified_checkout_evidence(p_org,p_booking_receipt,config)
 then raise exception 'course_bag_treatment_payment_required' using errcode='23514'; end if;
 if exists(select 1 from public.special_activity_qualified_course_bag_orders
   where activity_id=p_activity and booking_receipt_id=p_booking_receipt)
 then raise exception 'course_bag_treatment_already_linked' using errcode='23505'; end if;

 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_request,0));
 if exists(select 1 from public.product_checkout_requests where organization_id=p_org and request_id=p_request)
 then raise exception 'course_bag_request_changed' using errcode='23505'; end if;
 receipt:=public.settle_standalone_product_checkout(p_org,p_location,p_member,p_actor,p_request,
   jsonb_build_array(jsonb_build_object('productId',product_id,'quantity',p_quantity)),p_method,p_received);
 if not exists(select 1 from public.transactions t where t.id=receipt and t.organization_id=p_org
    and t.customer_id=p_member and t.status='COMPLETED' and t.voided_at is null and t.total_minor=p_received)
  or (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
        where p.organization_id=p_org and p.transaction_id=receipt)<>p_received
 then raise exception 'course_bag_receipt_unconfirmed'; end if;

 insert into public.special_activity_qualified_course_bag_orders(organization_id,request_id,activity_id,version,
    customer_id,booking_receipt_id,bag_receipt_id,quantity,booking_snapshot,configuration_snapshot,pool_snapshot,checkout_payload,expires_at)
 values(p_org,p_request,p_activity,p_version,p_member,p_booking_receipt,receipt,p_quantity,
   to_jsonb(booking),config,pool,payload,clock_timestamp()+make_interval(days=>valid_days));
 return receipt;
end;
$$;

create function public.special_activity_stage_course_bag_evidence_status(p_org uuid,p_request uuid)
returns text language sql stable set search_path='' as $$
 select case when (b.status='VOIDED' or t.status='VOIDED' or t.voided_at is not null) then 'review'
    when o.expires_at<=clock_timestamp() then 'expired'
    when b.status='COMPLETED' and t.status='COMPLETED' and b.customer_id=o.customer_id
       and t.customer_id=o.customer_id and b.observed_at between clock_timestamp()-interval '3 minutes' and clock_timestamp()
       and public.customer_line_membership_is_current(p_org,o.customer_id) then 'verified'
    else 'pending' end
  from public.special_activity_qualified_course_bag_orders o
  left join public.special_activity_booking_evidence b on b.transaction_id=o.booking_receipt_id and b.organization_id=o.organization_id
  left join public.transactions t on t.id=o.bag_receipt_id and t.organization_id=o.organization_id
  where o.organization_id=p_org and o.request_id=p_request;
$$;

revoke all on function public.special_activity_stage_course_bag_checkout(uuid,uuid,integer,uuid,uuid,text,uuid,uuid,integer,text,bigint),
 public.special_activity_stage_course_bag_evidence_status(uuid,uuid) from public,anon,authenticated,service_role;
commit;
