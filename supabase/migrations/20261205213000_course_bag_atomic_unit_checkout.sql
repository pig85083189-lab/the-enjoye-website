begin;

-- Private course-bag grant, called ONLY by the existing retail payment RPC.
-- No client EXECUTE.  The active rules and approved immutable release must
-- exist before any paid transaction can succeed.
create function public.course_bag_grant_paid_units(p_org uuid,p_transaction uuid)
returns integer language plpgsql security definer set search_path = '' as $unit_grant$
declare
 activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
 org constant uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
 sku constant text := '5f915847-d724-44b9-b07e-06f94b1ef813';
 receipt public.transactions%rowtype;
 rule public.special_activity_qualification_versions%rowtype;
 latest_version integer;
 release_id uuid;
 paid_units integer;
 entitlement public.special_activity_entitlements%rowtype;
 grant_id uuid := gen_random_uuid();
begin
 if p_org is distinct from org then raise exception 'course_bag_invalid_org'; end if;
 perform 1 from public.special_activity_designs a
   where a.id=activity and a.organization_id=org and a.status='published'
   for update;
 if not found then raise exception 'course_bag_release_unavailable'; end if;
 select * into receipt from public.transactions
   where id=p_transaction and organization_id=org and status='COMPLETED'
     and voided_at is null and customer_id is not null and currency='TWD'
     and completed_at<=clock_timestamp();
 if not found then raise exception 'course_bag_invalid_receipt'; end if;
 if exists(select 1 from public.special_activity_checkout_events
   where activity_id=activity and transaction_id=p_transaction)
 then raise exception 'course_bag_existing_grant_requires_review'; end if;
 select max(v.version) into latest_version
   from public.special_activity_qualification_versions v where v.activity_id=activity;
 select * into rule from public.special_activity_qualification_versions v
   where v.activity_id=activity and v.created_at<=receipt.completed_at
   order by v.version desc limit 1;
 if not found or rule.version is distinct from latest_version
   or rule.configuration->>'checkoutActive' is distinct from 'true'
   or rule.configuration->>'mode' not in ('automatic','mixed')
   or rule.configuration->>'logic' is distinct from 'AND'
   or rule.configuration->>'perGrant' is distinct from '1'
   or rule.configuration->>'validDays' is distinct from '30'
   or pg_catalog.jsonb_typeof(rule.configuration->'conditions') is distinct from 'array'
   or pg_catalog.jsonb_array_length(rule.configuration->'conditions') <> 1
   or rule.configuration->'conditions'->0->>'kind' is distinct from 'product'
   or rule.configuration->'conditions'->0->>'value' is distinct from sku
 then raise exception 'course_bag_rule_inactive_or_changed'; end if;
 if exists(select 1 from public.special_activity_designs a where a.id=activity and (
   (nullif(a.published_design->>'startsAt','') is not null
       and receipt.completed_at < ((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei'))
   or (nullif(a.published_design->>'endsAt','') is not null
       and clock_timestamp() >= ((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei'))
 )) then raise exception 'course_bag_outside_activity'; end if;
 select r.id into release_id from public.course_bag_release_versions r
   where r.activity_id=activity and r.rule_version=rule.version;
 if not found then raise exception 'course_bag_release_unavailable'; end if;
 -- The unit ledger independently checks every payment line, verified LINE
 -- identity, remaining prizes and cumulative capacity across release versions.
 paid_units:=public.course_bag_record_paid_units(p_transaction,release_id);
 insert into public.special_activity_entitlements as e(activity_id,member_id,grant_key,granted)
   values(activity,receipt.customer_id::text,grant_id,paid_units)
   on conflict(activity_id,member_id) do update
      set granted=e.granted+excluded.granted
   returning * into entitlement;
 insert into public.special_activity_grant_audit
   (request_id,activity_id,member_id,actor_id,reason,quantity)
   values(grant_id,activity,receipt.customer_id::text,'checkout-automation','Settled course bag units',paid_units);
 insert into public.special_activity_checkout_events
   (activity_id,transaction_id,version,member_id,entitlement_id,
    grant_request_id,state,reason,quantity,expires_at)
   values(activity,p_transaction,rule.version,receipt.customer_id::text,entitlement.id,
     grant_id,'granted','settled_course_bag_units',paid_units,
     receipt.completed_at+interval '720 hours');
 return paid_units;
end;
$unit_grant$;
revoke all on function public.course_bag_grant_paid_units(uuid,uuid)
  from public,anon,authenticated,service_role;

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
  if course_bag_sale and (requested_count <> 1 or (p_items->0->>'quantity')::integer not between 1 and 100
      or total <> 500 * (p_items->0->>'quantity')::integer) then
    raise exception 'course_bag_invalid_quantity' using errcode = '23514';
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
    -- Payment, sealed release, each purchased bag, and grant audit are atomic.
    perform public.course_bag_grant_paid_units(p_org,receipt_id);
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
declare receipt public.transactions%rowtype; adjustment text; refunded_units integer;
begin
  if nullif(btrim(p_actor), '') is null or nullif(btrim(p_reason), '') is null or length(p_reason) > 500
    or p_refunded_minor is null then raise exception 'Invalid retail reversal' using errcode = '22023'; end if;
  -- Course draws lock activity first. Take the same lock before the
  -- receipt's FOR UPDATE to serialize in-flight voids and paid draws.
  if exists(select 1 from public.course_bag_order_snapshots
    where transaction_id=p_transaction) then
    perform 1 from public.special_activity_designs
      where id='1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid for update;
  end if;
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
    -- Only undrawn units are returned; drawn awards remain for human review.
    refunded_units := public.course_bag_revoke_voided_units(receipt.id);
    -- A mixed drawn/undrawn receipt is sent to review by the legacy auditor.
    -- Remove only the refunded *unused* quantity from its aggregate rights,
    -- retaining the drawn entitlement and its evidence for manual review.
    if refunded_units > 0 and exists (
      select 1 from public.special_activity_checkout_events ev
      where ev.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid
        and ev.transaction_id=receipt.id and ev.state='review'
    ) then
      update public.special_activity_entitlements e
        set granted = e.granted-refunded_units
        from public.special_activity_checkout_events ev
        where ev.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid
          and ev.transaction_id=receipt.id and ev.entitlement_id=e.id
          and e.granted-refunded_units>=e.used;
      if not found then raise exception 'course_bag_reversal_rights_mismatch'; end if;
    end if;
  end if;
  return receipt.id;
end;
$function$
;


CREATE OR REPLACE FUNCTION public.course_bag_draw_unit(
  p_transaction uuid, p_position integer, p_customer uuid, p_request uuid
)
returns public.course_bag_units language plpgsql security definer set search_path = '' as $$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  unit public.course_bag_units%rowtype;
  pool jsonb;
  total bigint;
  ticket bigint;
  sample bigint;
  entropy bytea;
  prize record;
begin
  if p_request is null or p_customer is null then raise exception 'course_bag_invalid_request'; end if;
  perform 1 from public.special_activity_designs
    where id=activity and status='published' and published_design->>'drawEnabled'='true' for update;
  if not found then raise exception 'course_bag_draw_disabled'; end if;
  select * into unit from public.course_bag_units where transaction_id=p_transaction
    and position=p_position and customer_id=p_customer for update;
  if not found then raise exception 'course_bag_not_found'; end if;
  if unit.draw_request=p_request then return unit; end if;
  if unit.drawn_at is not null then raise exception 'course_bag_already_drawn'; end if;
  if unit.refunded_at is not null or unit.draw_deadline<=clock_timestamp()
  then raise exception 'course_bag_ineligible'; end if;
  -- Share-lock the paid receipt before choosing the prize. A refund must
  -- wait for this draw (or vice versa); it cannot invalidate the sale in flight.
  perform 1 from public.transactions
    where id=p_transaction and status='COMPLETED' and voided_at is null for share;
  if not found then raise exception 'course_bag_ineligible'; end if;
  select r.prize_pool_snapshot into strict pool from public.course_bag_order_snapshots s
    join public.course_bag_release_versions r on r.id=s.release_id
    where s.transaction_id=p_transaction and r.activity_id=activity;
  perform 1 from public.special_activity_prize_inventory where activity_id=activity order by id for update;
  select coalesce(sum((pool_item->>'weight')::bigint),0) into total
    from public.special_activity_prize_inventory p
    join jsonb_array_elements(pool) pool_item on pool_item->>'id'=p.id::text
    where p.activity_id=activity and p.remaining>0 and (pool_item->>'weight')::bigint>0;
  if total=0 or total>4294967296 then raise exception 'course_bag_pool_unavailable'; end if;
  loop
    entropy:=extensions.gen_random_bytes(4);
    sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536
          +get_byte(entropy,2)::bigint*256+get_byte(entropy,3)::bigint;
    exit when sample<4294967296-(4294967296%total);
  end loop;
  ticket:=sample%total;
  for prize in select p.id,p.name,(pool_item->>'weight')::bigint weight
    from public.special_activity_prize_inventory p
    join jsonb_array_elements(pool) pool_item on pool_item->>'id'=p.id::text
    where p.activity_id=activity and p.remaining>0 and (pool_item->>'weight')::bigint>0
    order by p.id loop
    if ticket<prize.weight then
      update public.special_activity_prize_inventory set remaining=remaining-1 where id=prize.id;
      update public.course_bag_units set prize_id=prize.id,prize_name=prize.name,
        draw_request=p_request,drawn_at=clock_timestamp()
        where transaction_id=p_transaction and position=p_position returning * into unit;
      -- Keep the legacy aggregate badge and refund-review logic in sync with
      -- the bag-by-bag source of truth. This is part of the same transaction.
      update public.special_activity_entitlements
        set used=used+1
        where activity_id=activity and member_id=p_customer::text and used<granted;
      if not found then raise exception 'course_bag_entitlement_conflict'; end if;
      return unit;
    end if;
    ticket:=ticket-prize.weight;
  end loop;
  raise exception 'course_bag_pool_unavailable';
end;
$$;



CREATE OR REPLACE FUNCTION public.course_bag_redeem_unit(
  p_transaction uuid, p_position integer, p_customer uuid, p_staff text
)
returns boolean language plpgsql security definer set search_path = '' as $redeem$
begin
  if nullif(btrim(p_staff),'') is null then raise exception 'course_bag_invalid_request'; end if;
  perform 1 from public.special_activity_designs
    where id='1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid for update;
  if not found then raise exception 'course_bag_release_unavailable'; end if;
  perform 1 from public.transactions where id=p_transaction
    and status='COMPLETED' and voided_at is null for share;
  if not found then return false; end if;
  update public.course_bag_units u set redeemed_at=clock_timestamp(),redeemed_by=p_staff
    where u.transaction_id=p_transaction and u.position=p_position and u.customer_id=p_customer
    and u.redeemed_at is null and u.drawn_at is not null
    and exists(select from public.transactions t where t.id=p_transaction and t.status='COMPLETED' and t.voided_at is null);
  return found;
end;
$redeem$;


-- The old aggregate draw RPC must never consume the course-bag entitlements.
-- Each paid unit has its own immutable order and one-time redemption lineage.
CREATE OR REPLACE FUNCTION public.special_activity_draw_server_only(
  p_activity uuid,p_member text,p_request uuid
) returns public.special_activity_draw_records
language plpgsql security invoker set search_path='' as $legacy_guard$
begin
  if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid then
    raise exception 'course_bag_unit_draw_required';
  end if;
  return special_activity_internal.draw_for_verified_server(p_activity,p_member,p_request);
end;
$legacy_guard$;

-- Server-only draw selector chooses an actual paid, unrefunded bag belonging
-- to the verified finance customer. A repeated UUID replays the same bag.
create function public.course_bag_draw_server_only(p_customer uuid,p_request uuid)
returns public.course_bag_units language plpgsql security definer set search_path='' as $server_draw$
declare
  claim_role text;
  selected public.course_bag_units%rowtype;
begin
  claim_role := coalesce(
    nullif(current_setting('request.jwt.claim.role',true),''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'
  );
  if claim_role is distinct from 'service_role' then
    raise exception 'course_bag_server_role_required' using errcode='42501';
  end if;
  if p_customer is null or p_request is null then raise exception 'course_bag_invalid_request'; end if;
  perform 1 from public.special_activity_designs
    where id='1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid
      and status='published' and published_design->>'drawEnabled'='true'
    for update;
  if not found then raise exception 'course_bag_draw_disabled'; end if;
  select * into selected from public.course_bag_units u
    where u.customer_id=p_customer and u.draw_request=p_request;
  if found then return selected; end if;
  select u.* into selected from public.course_bag_units u
    join public.transactions t on t.id=u.transaction_id
    where u.customer_id=p_customer and u.refunded_at is null
      and u.drawn_at is null and u.draw_deadline>clock_timestamp()
      and t.status='COMPLETED' and t.voided_at is null
    order by t.completed_at,u.transaction_id,u.position limit 1;
  if not found then raise exception 'no_entitlement'; end if;
  return public.course_bag_draw_unit(selected.transaction_id,selected.position,p_customer,p_request);
end;
$server_draw$;
revoke all on function public.special_activity_draw_server_only(uuid,text,uuid)
  from public,anon,authenticated;
revoke all on function public.course_bag_draw_server_only(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_draw_server_only(uuid,uuid) to service_role;
-- Read-only data for the server-rendered member history; never writes.
grant select (transaction_id,position,customer_id,draw_deadline,refunded_at,
  drawn_at,draw_request,prize_name,redeemed_at,redeemed_by) on public.course_bag_units to service_role;

commit;
