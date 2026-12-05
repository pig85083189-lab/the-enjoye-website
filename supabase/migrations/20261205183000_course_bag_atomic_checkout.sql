begin;

-- A new terms/rule version needs a *new* release: do not alter sold terms.
alter table public.course_bag_release_versions
  add constraint course_bag_one_release_per_rule unique (activity_id, rule_version);

create function public.course_bag_immutable_snapshot_guard()
returns trigger language plpgsql set search_path = '' as $guard$
begin
  raise exception 'course_bag_purchased_snapshot_immutable';
end;
$guard$;
create trigger course_bag_release_immutable
before update or delete on public.course_bag_release_versions
for each row execute function public.course_bag_immutable_snapshot_guard();
create trigger course_bag_order_immutable
before update or delete on public.course_bag_order_snapshots
for each row execute function public.course_bag_immutable_snapshot_guard();
revoke all on function public.course_bag_immutable_snapshot_guard()
  from public, anon, authenticated, service_role;

-- Same-statement settlement timestamps are newer than transaction-start now().
-- This one comparison must use wall clock or the atomic grant always fails.
CREATE OR REPLACE FUNCTION public.special_activity_checkout_apply(p_org uuid, p_activity uuid, p_transaction uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 a public.special_activity_designs%rowtype;
 t public.transactions%rowtype;
 v public.special_activity_qualification_versions%rowtype;
 e public.special_activity_entitlements%rowtype;
 member_key text;
 grant_id uuid:=gen_random_uuid();
 qty integer; daily integer; monthly integer; overall integer; validity integer;
 cap integer; day_start timestamptz; month_start timestamptz; expiry timestamptz;
 outcome text:='skipped'; why text:='condition_not_met';
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return 'invalid_org'; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org and status='published' for update;
 if not found then return 'inactive'; end if;
 select state into outcome from public.special_activity_checkout_events where activity_id=p_activity and transaction_id=p_transaction;
 if found then return outcome; end if;
 outcome:='skipped';
 select * into t from public.transactions where id=p_transaction and organization_id=p_org
  and status='COMPLETED' and voided_at is null and customer_id is not null and completed_at<=clock_timestamp() and currency='TWD';
 if not found then return 'unsettled'; end if;
 select * into v from public.special_activity_qualification_versions
  where activity_id=p_activity and created_at<=t.completed_at order by version desc limit 1;
 if not found or v.configuration->>'checkoutActive' is distinct from 'true'
    or v.configuration->>'mode' not in ('automatic','mixed') then return 'not_configured'; end if;
 -- A later version can pause processing; an event is never reassigned to a later rule.
 if not exists(select 1 from public.special_activity_qualification_versions latest
   where latest.activity_id=p_activity and latest.version=(select max(k.version) from public.special_activity_qualification_versions k where k.activity_id=p_activity)
     and latest.configuration->>'checkoutActive'='true' and latest.configuration->>'mode' in ('automatic','mixed')) then return 'inactive'; end if;
 if (nullif(a.published_design->>'startsAt','') is not null and t.completed_at<((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei'))
    or (nullif(a.published_design->>'endsAt','') is not null and now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei'))
 then return 'outside_activity'; end if;

 member_key:=t.customer_id::text;
 qty:=(v.configuration->>'perGrant')::integer; daily:=(v.configuration->>'dailyCap')::integer;
 monthly:=(v.configuration->>'monthlyCap')::integer; overall:=(v.configuration->>'activityCap')::integer;
 validity:=(v.configuration->>'validDays')::integer;
 if qty is null or daily is null or monthly is null or overall is null or validity is null or
    not (qty between 1 and daily and daily<=monthly and monthly<=overall and overall<=100 and validity between 1 and 3650)
 then return 'invalid_limits'; end if;
 cap:=least(overall,coalesce((a.published_design->>'maxEntries')::integer,1),100);
 day_start:=date_trunc('day',now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei';
 month_start:=date_trunc('month',now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei';
 expiry:=t.completed_at+make_interval(days=>validity);

 if not exists (
   select 1 from public.customers c join public.member_line_customer_links l on l.organization_id=c.organization_id and l.customer_id=c.id
   where c.organization_id=p_org and c.id=t.customer_id and c.status='ACTIVE' and l.verified_at is not null
     and l.line_subject_hash ~ '^[0-9a-f]{64}CREATE OR REPLACE FUNCTION public.settle_standalone_product_checkout(p_org uuid, p_location uuid, p_customer uuid, p_actor text, p_request uuid, p_items jsonb, p_method text, p_received_minor bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  payload jsonb;
  prior public.product_checkout_requests%rowtype;
  product_line record;
  receipt_id uuid;
  course_bag_sale boolean := false;
  course_bag_grant text;
  course_bag_release_id uuid;
  course_bag_release_count integer;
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

  -- Scope the additional all-or-nothing validation to the one course bag SKU.
  course_bag_sale := exists (
    select 1 from pg_catalog.jsonb_array_elements(p_items) line
    where line->>'productId' = '5f915847-d724-44b9-b07e-06f94b1ef813'
  );
  if course_bag_sale and (requested_count <> 1 or (p_items->0->>'quantity')::integer <> 1 or total <> 500) then
    raise exception 'course_bag_single_purchase_required' using errcode = '23514';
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
  -- Grant, version selection and capacity reservation share the *same* DB
  -- transaction as the receipt, line item and payment. Any failure rolls back
  -- all four, including the automated entitlement and grant audit.
  if course_bag_sale then
    course_bag_grant := public.special_activity_checkout_apply(p_org, '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid, receipt_id);
    if course_bag_grant is distinct from 'granted' then
      raise exception 'course_bag_grant_unavailable' using errcode = '23514';
    end if;
    select count(*), min(v.id) into course_bag_release_count, course_bag_release_id
      from public.course_bag_release_versions v
      join public.special_activity_checkout_events e
        on e.activity_id = v.activity_id and e.transaction_id = receipt_id
          and e.version = v.rule_version and e.state = 'granted'
      where v.activity_id = '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid;
    if course_bag_release_count <> 1 then
      raise exception 'course_bag_release_unavailable' using errcode = '23514';
    end if;
    perform public.reserve_course_bag_order_snapshot(receipt_id, course_bag_release_id);
  end if;
  return receipt_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.void_standalone_product_checkout(p_org uuid, p_transaction uuid, p_actor text, p_reason text, p_refunded_minor bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare receipt public.transactions%rowtype; adjustment text;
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
  -- Keep the refund and entitlement revocation in the same transaction.
  -- Drawn/ambiguous entitlements remain reserved for manual review.
  if exists (select 1 from public.course_bag_order_snapshots s where s.transaction_id = receipt.id) then
    adjustment := public.special_activity_checkout_adjust(p_org, '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid, receipt.id);
    if adjustment not in ('revoked','review','unchanged') then
      raise exception 'course_bag_reversal_unconfirmed' using errcode = '23514';
    end if;
  end if;
  return receipt.id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.special_activity_checkout_batch(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j record; adjusted integer:=0; evaluated integer:=0; granted integer:=0;
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return '{}'::jsonb; end if;
 if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('special-activity-commerce:'||p_org::text,0)) then
  return '{"busy":true}'::jsonb;
 end if;
 for j in select e.activity_id,e.transaction_id from public.special_activity_checkout_events e
   join public.special_activity_designs a on a.id=e.activity_id and a.organization_id=p_org
   left join public.transactions t on t.id=e.transaction_id and t.organization_id=p_org
   where e.state='granted' and (e.expires_at<=now() or t.id is null or t.status<>'COMPLETED' or t.voided_at is not null or t.customer_id::text is distinct from e.member_id)
   order by e.activity_id,e.transaction_id limit 40 loop
   perform public.special_activity_checkout_adjust(p_org,j.activity_id,j.transaction_id);
   adjusted:=adjusted+1;
 end loop;
 for j in select a.id activity_id,t.id transaction_id
   from public.special_activity_designs a
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id order by v.version desc limit 1) live
   join public.transactions t on t.organization_id=a.organization_id and t.status='COMPLETED'
      and t.voided_at is null and t.customer_id is not null and t.currency='TWD'
      and t.completed_at between now()-interval '2 days' and now()
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id and v.created_at<=t.completed_at order by v.version desc limit 1) original
   where a.organization_id=p_org and a.status='published'
     -- Course bag receipts must be created atomically by retail checkout.
     -- Never backfill historical receipts from the retired gold bag rule.
     and a.id <> '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid
     and live.configuration->>'checkoutActive'='true' and live.configuration->>'mode' in ('automatic','mixed')
     and original.configuration->>'checkoutActive'='true' and original.configuration->>'mode' in ('automatic','mixed')
     and (nullif(a.published_design->>'startsAt','') is null or t.completed_at>=((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei'))
     and (nullif(a.published_design->>'endsAt','') is null or now()<((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei'))
     and not exists(select 1 from public.special_activity_checkout_events e where e.activity_id=a.id and e.transaction_id=t.id)
   order by t.completed_at,a.id,t.id limit 40 loop
   if public.special_activity_checkout_apply(p_org,j.activity_id,j.transaction_id)='granted' then granted:=granted+1; end if;
   evaluated:=evaluated+1;
 end loop;
 return jsonb_build_object('evaluated',evaluated,'granted',granted,'adjusted',adjusted);
end;
$function$
;

commit;

     and (select count(*) from public.member_line_customer_links k where k.organization_id=p_org and k.customer_id=c.id)=1
     and (select count(*) from public.member_line_customer_links k where k.organization_id=p_org and k.line_subject_hash=l.line_subject_hash)=1
     and not exists(select 1 from public.line_customer_bindings b where b.organization_id='org-the-enjoye'
       and (b.line_user_id_hash=l.line_subject_hash or b.customer_uuid=c.id)
       and (b.unbound_at is not null or b.blocked_at is not null or b.status in ('blocked','unbound')
         or (b.customer_uuid is not null and b.customer_uuid<>c.id) or b.line_user_id_hash is distinct from l.line_subject_hash))
 ) then why:='identity_unverified';
 elsif expiry<=now() then why:='already_expired';
 elsif public.special_activity_checkout_evidence(p_org,p_transaction,v.configuration) then
   if (select coalesce(sum(g.quantity) filter(where g.created_at>=day_start),0) from public.special_activity_grant_audit g where g.activity_id=p_activity and g.member_id=member_key)+qty>daily
   or (select coalesce(sum(g.quantity) filter(where g.created_at>=month_start),0) from public.special_activity_grant_audit g where g.activity_id=p_activity and g.member_id=member_key)+qty>monthly
   or (select coalesce(sum(g.quantity),0) from public.special_activity_grant_audit g where g.activity_id=p_activity and g.member_id=member_key)+qty>overall
   or qty>cap then why:='activity_limit';
   else
     insert into public.special_activity_entitlements as rights(activity_id,member_id,grant_key,granted)
       values(p_activity,member_key,grant_id,qty)
       on conflict(activity_id,member_id) do update set granted=rights.granted+excluded.granted
       where rights.granted+excluded.granted<=cap returning * into e;
     if found then
       insert into public.special_activity_grant_audit(request_id,activity_id,member_id,actor_id,reason,quantity)
       values(grant_id,p_activity,member_key,'checkout-automation','Settled checkout',qty);
       outcome:='granted'; why:='settled_checkout';
     else why:='activity_limit'; end if;
   end if;
 end if;
 insert into public.special_activity_checkout_events(activity_id,transaction_id,version,member_id,entitlement_id,
   grant_request_id,state,reason,quantity,expires_at)
 values(p_activity,p_transaction,v.version,member_key,e.id,
   case when outcome='granted' then grant_id end,outcome,why,case when outcome='granted' then qty else 0 end,
   case when outcome='granted' then expiry end);
 return outcome;
end;
$function$
;

-- Preserve the existing SECURITY DEFINER entrypoint grants and other SKU flow.
CREATE OR REPLACE FUNCTION public.settle_standalone_product_checkout(p_org uuid, p_location uuid, p_customer uuid, p_actor text, p_request uuid, p_items jsonb, p_method text, p_received_minor bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  payload jsonb;
  prior public.product_checkout_requests%rowtype;
  product_line record;
  receipt_id uuid;
  course_bag_sale boolean := false;
  course_bag_grant text;
  course_bag_release_id uuid;
  course_bag_release_count integer;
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

  -- Scope the additional all-or-nothing validation to the one course bag SKU.
  course_bag_sale := exists (
    select 1 from pg_catalog.jsonb_array_elements(p_items) line
    where line->>'productId' = '5f915847-d724-44b9-b07e-06f94b1ef813'
  );
  if course_bag_sale and (requested_count <> 1 or (p_items->0->>'quantity')::integer <> 1 or total <> 500) then
    raise exception 'course_bag_single_purchase_required' using errcode = '23514';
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
  -- Grant, version selection and capacity reservation share the *same* DB
  -- transaction as the receipt, line item and payment. Any failure rolls back
  -- all four, including the automated entitlement and grant audit.
  if course_bag_sale then
    course_bag_grant := public.special_activity_checkout_apply(p_org, '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid, receipt_id);
    if course_bag_grant is distinct from 'granted' then
      raise exception 'course_bag_grant_unavailable' using errcode = '23514';
    end if;
    select count(*), min(v.id) into course_bag_release_count, course_bag_release_id
      from public.course_bag_release_versions v
      join public.special_activity_checkout_events e
        on e.activity_id = v.activity_id and e.transaction_id = receipt_id
          and e.version = v.rule_version and e.state = 'granted'
      where v.activity_id = '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid;
    if course_bag_release_count <> 1 then
      raise exception 'course_bag_release_unavailable' using errcode = '23514';
    end if;
    perform public.reserve_course_bag_order_snapshot(receipt_id, course_bag_release_id);
  end if;
  return receipt_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.void_standalone_product_checkout(p_org uuid, p_transaction uuid, p_actor text, p_reason text, p_refunded_minor bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare receipt public.transactions%rowtype; adjustment text;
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
  -- Keep the refund and entitlement revocation in the same transaction.
  -- Drawn/ambiguous entitlements remain reserved for manual review.
  if exists (select 1 from public.course_bag_order_snapshots s where s.transaction_id = receipt.id) then
    adjustment := public.special_activity_checkout_adjust(p_org, '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid, receipt.id);
    if adjustment not in ('revoked','review','unchanged') then
      raise exception 'course_bag_reversal_unconfirmed' using errcode = '23514';
    end if;
  end if;
  return receipt.id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.special_activity_checkout_batch(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j record; adjusted integer:=0; evaluated integer:=0; granted integer:=0;
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return '{}'::jsonb; end if;
 if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('special-activity-commerce:'||p_org::text,0)) then
  return '{"busy":true}'::jsonb;
 end if;
 for j in select e.activity_id,e.transaction_id from public.special_activity_checkout_events e
   join public.special_activity_designs a on a.id=e.activity_id and a.organization_id=p_org
   left join public.transactions t on t.id=e.transaction_id and t.organization_id=p_org
   where e.state='granted' and (e.expires_at<=now() or t.id is null or t.status<>'COMPLETED' or t.voided_at is not null or t.customer_id::text is distinct from e.member_id)
   order by e.activity_id,e.transaction_id limit 40 loop
   perform public.special_activity_checkout_adjust(p_org,j.activity_id,j.transaction_id);
   adjusted:=adjusted+1;
 end loop;
 for j in select a.id activity_id,t.id transaction_id
   from public.special_activity_designs a
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id order by v.version desc limit 1) live
   join public.transactions t on t.organization_id=a.organization_id and t.status='COMPLETED'
      and t.voided_at is null and t.customer_id is not null and t.currency='TWD'
      and t.completed_at between now()-interval '2 days' and now()
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id and v.created_at<=t.completed_at order by v.version desc limit 1) original
   where a.organization_id=p_org and a.status='published'
     -- Course bag receipts must be created atomically by retail checkout.
     -- Never backfill historical receipts from the retired gold bag rule.
     and a.id <> '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid
     and live.configuration->>'checkoutActive'='true' and live.configuration->>'mode' in ('automatic','mixed')
     and original.configuration->>'checkoutActive'='true' and original.configuration->>'mode' in ('automatic','mixed')
     and (nullif(a.published_design->>'startsAt','') is null or t.completed_at>=((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei'))
     and (nullif(a.published_design->>'endsAt','') is null or now()<((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei'))
     and not exists(select 1 from public.special_activity_checkout_events e where e.activity_id=a.id and e.transaction_id=t.id)
   order by t.completed_at,a.id,t.id limit 40 loop
   if public.special_activity_checkout_apply(p_org,j.activity_id,j.transaction_id)='granted' then granted:=granted+1; end if;
   evaluated:=evaluated+1;
 end loop;
 return jsonb_build_object('evaluated',evaluated,'granted',granted,'adjusted',adjusted);
end;
$function$
;

commit;
