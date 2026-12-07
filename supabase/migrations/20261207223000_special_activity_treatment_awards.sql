begin;

create table public.special_activity_treatment_checkout (
  id uuid primary key,
  organization_id uuid not null,
  member_id uuid not null,
  booking_draft uuid not null,
  booking_customer uuid not null,
  request jsonb not null,
  expected_lines jsonb,
  expected_total bigint,
  state text not null check(state in ('held','rejected','completed','review')),
  wallet_effect text unique,
  booking_receipt uuid unique,
  booking_number text,
  paid_at timestamptz,
  updated_at timestamptz not null default clock_timestamp()
);
create table public.special_activity_treatment_holds (
  checkout_id uuid not null references public.special_activity_treatment_checkout(id),
  draw_id uuid not null references public.special_activity_draw_records(id),
  primary key(checkout_id,draw_id)
);
create index special_activity_treatment_holds_draw on public.special_activity_treatment_holds(draw_id);
alter table public.special_activity_treatment_checkout enable row level security;
alter table public.special_activity_treatment_holds enable row level security;
revoke all on public.special_activity_treatment_checkout,public.special_activity_treatment_holds from public,anon,authenticated,service_role;

create function public.special_activity_treatment_uses_available(p_draw uuid,p_max integer)
returns boolean language sql stable set search_path='' as $$
  select (select count(*) from public.special_activity_award_uses where draw_id=p_draw)
       + (select count(*) from public.special_activity_treatment_holds h
          join public.special_activity_treatment_checkout c on c.id=h.checkout_id
          where h.draw_id=p_draw and c.state='held') < p_max
$$;
revoke all on function public.special_activity_treatment_uses_available(uuid,integer) from public,anon,authenticated,service_role;

-- Retail and package writes consume the same award ledger. A held treatment
-- use counts against the lifetime limit even before a Booking receipt exists.
create function public.special_activity_guard_held_award_use()
returns trigger language plpgsql security definer set search_path='' as $$
declare snapshot jsonb;
begin
  select award_snapshot into snapshot from public.special_activity_draw_records where id=new.draw_id for update;
  if snapshot is not null and not public.special_activity_treatment_uses_available(new.draw_id,(snapshot->>'uses')::integer) then
    raise exception 'award_capacity_held' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_held_award_use() from public,anon,authenticated,service_role;
create trigger special_activity_guard_held_award_use before insert on public.special_activity_award_uses
  for each row execute function public.special_activity_guard_held_award_use();

create function public.special_activity_treatment_award_options(p_org uuid,p_member uuid,p_lines jsonb)
returns table(line_id uuid,award_id uuid,name text,saving bigint,stackable boolean)
language sql security definer set search_path='' as $$
  with lines as (
    select * from jsonb_to_recordset(p_lines) line(id uuid, scope uuid, kind text, regular bigint)
  ), subtotal as (select sum(regular) amount from lines)
  select line.id,d.id,d.prize_name,saved.amount,(d.award_snapshot->>'stackable')='true'
  from lines line cross join subtotal total
  join public.special_activity_draw_records d on d.member_id=p_member::text
  join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
  cross join lateral(select public.special_activity_award_saving(d.award_snapshot->>'type',
    (d.award_snapshot->>'amount')::bigint,line.regular,'service') amount) saved
  where a.id<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and a.qualification_activated_at is not null
    and d.award_snapshot->>'type' in ('fixed_price','cash_coupon','percent_coupon','free_service')
    and d.redeemed_at is null and not d.review_required and (d.expires_at is null or d.expires_at>clock_timestamp())
    and (d.award_snapshot->>'minimum')::bigint<=total.amount
    and public.special_activity_treatment_uses_available(d.id,(d.award_snapshot->>'uses')::integer)
    and (line.kind='SERVICE' or (line.kind='CUSTOM' and d.award_snapshot->>'addons'='true'))
    and exists(select from jsonb_array_elements(d.award_snapshot->'items') i
      where i->>'kind'=case when line.kind='CUSTOM' then 'addon' else 'service' end and i->>'id'=line.scope::text)
    and public.customer_line_membership_is_current(p_org,p_member)
    and saved.amount>0
  order by line.id,d.id
$$;
revoke all on function public.special_activity_treatment_award_options(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_treatment_award_options(uuid,uuid,jsonb) to service_role;

create function public.special_activity_hold_treatment_awards(p_org uuid,p_checkout uuid,p_member uuid,
  p_draft uuid,p_booking_customer uuid,p_lines jsonb,p_selections jsonb,p_total bigint,p_tenders jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  previous public.special_activity_treatment_checkout%rowtype;
  payload jsonb:=jsonb_build_array(p_lines,p_selections,p_total,p_tenders);
  selected integer;
  found_count integer;
  matches jsonb;
  priced jsonb;
  payable bigint;
  stackable boolean;
begin
  if p_checkout is null or p_org is null or p_draft is null or p_member is null or p_booking_customer is null
    or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_typeof(p_selections) is distinct from 'array'
    or jsonb_typeof(p_tenders) is distinct from 'array' or p_total is null or p_total<0
    then raise exception 'award_invalid_treatment_request' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('activity-treatment:'||p_checkout,0));
  select * into previous from public.special_activity_treatment_checkout where id=p_checkout;
  if found then
    if (previous.organization_id,previous.member_id,previous.booking_draft,previous.booking_customer,previous.request)
      is distinct from (p_org,p_member,p_draft,p_booking_customer,payload) then raise exception 'award_treatment_request_conflict'; end if;
    return jsonb_build_object('state',previous.state,'lines',previous.expected_lines,'total',previous.expected_total);
  end if;

  begin
    if jsonb_array_length(p_lines) not between 1 and 100 or jsonb_array_length(p_selections) not between 1 and 30 then
      raise exception 'award_treatment_rejected' using errcode='23514';
    end if;
    if not exists(select from public.member_booking_finance_identity_links l where l.organization_id=p_org
      and l.booking_organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
      and l.booking_customer_id=p_booking_customer and l.finance_customer_id=p_member and l.revoked_at is null) then
      raise exception 'award_treatment_rejected' using errcode='23514';
    end if;
    select count(*) into selected from jsonb_to_recordset(p_selections) s(line_id uuid,award_id uuid);
    if selected<>(select count(distinct line_id) from jsonb_to_recordset(p_selections) s(line_id uuid,award_id uuid))
      or selected<>(select count(distinct award_id) from jsonb_to_recordset(p_selections) s(line_id uuid,award_id uuid))
      then raise exception 'award_treatment_rejected' using errcode='23514'; end if;
    perform d.id from public.special_activity_draw_records d
      join jsonb_to_recordset(p_selections) s(line_id uuid,award_id uuid) on s.award_id=d.id
      where d.member_id=p_member::text order by d.id for update of d;
    select count(*),jsonb_agg(jsonb_build_object('id',q.line_id,'saving',q.saving)),bool_and(q.stackable)
      into found_count,matches,stackable
      from public.special_activity_treatment_award_options(p_org,p_member,p_lines) q
      join jsonb_to_recordset(p_selections) s(line_id uuid,award_id uuid) using(line_id,award_id);
    if found_count<>selected or (selected>1 and not stackable) then raise exception 'award_treatment_rejected' using errcode='23514'; end if;
    select jsonb_agg(jsonb_build_object('id',line.id,'app',line.app,'kind',line.kind,'reference',line.reference,
        'quantity',line.quantity,'unit',line.unit,'regular',line.regular,'saving',coalesce(m.saving,0)) order by line.id),
      sum(line.regular-coalesce(m.saving,0))
    into priced,payable
    from jsonb_to_recordset(p_lines) line(id uuid,app text,kind text,reference text,quantity int,unit bigint,regular bigint)
    left join jsonb_to_recordset(matches) m(id uuid,saving bigint) on m.id=line.id;
    if payable is distinct from p_total then raise exception 'award_treatment_rejected' using errcode='23514'; end if;
    insert into public.special_activity_treatment_checkout(id,organization_id,member_id,booking_draft,booking_customer,request,expected_lines,expected_total,state)
      values(p_checkout,p_org,p_member,p_draft,p_booking_customer,payload,priced,payable,'held');
    insert into public.special_activity_treatment_holds(checkout_id,draw_id)
      select p_checkout,s.award_id from jsonb_to_recordset(p_selections) s(line_id uuid,award_id uuid);
  exception when check_violation then
    insert into public.special_activity_treatment_checkout(id,organization_id,member_id,booking_draft,booking_customer,request,state)
      values(p_checkout,p_org,p_member,p_draft,p_booking_customer,payload,'rejected');
    return jsonb_build_object('state','rejected');
  end;
  return jsonb_build_object('state','held','lines',priced,'total',payable);
end;
$$;
revoke all on function public.special_activity_hold_treatment_awards(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,bigint,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.special_activity_hold_treatment_awards(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,bigint,jsonb) to service_role;

create function public.special_activity_debit_treatment_wallet(p_checkout uuid,p_app text,p_source text,p_location text,p_staff text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare plan public.special_activity_treatment_checkout%rowtype;
  amount bigint;
  source_customer uuid;
  wallet_customer uuid;
  result jsonb;
  effect text:='booking-checkout:'||p_app;
begin
  select * into plan from public.special_activity_treatment_checkout where id=p_checkout for update;
  if not found or plan.state<>'held' then raise exception 'award_treatment_not_held'; end if;
  select sum((x->>'amount')::bigint) into amount from jsonb_array_elements(plan.request->3) x
    where x->>'method'='STORED_VALUE';
  if amount is null or amount<=0 then raise exception 'award_treatment_wallet_amount'; end if;
  if plan.wallet_effect is not null then
    if plan.wallet_effect is distinct from effect then raise exception 'award_treatment_wallet_key_changed'; end if;
    return jsonb_build_object('effect',effect,'amount',amount);
  end if;
  if plan.organization_id<>'62bd49b6-a4c3-4da1-b53e-4746923685f1' then
    raise exception 'award_treatment_wallet_scope'; end if;
  source_customer:=public.resolve_booking_source_customer(plan.organization_id,p_source);
  select wallet_customer_id into wallet_customer from public.customer_wallet_identities
    where organization_id=plan.organization_id and booking_customer_id=source_customer and status='ACTIVE' for update;
  if wallet_customer is distinct from plan.member_id then raise exception 'award_treatment_wallet_scope'; end if;
  result:=public.settle_booking_source_checkout('org-the-enjoye',p_source,p_app,p_location,amount,p_staff);
  if result->>'effectKey' is distinct from effect or not exists (
    select from public.stored_value_ledger_entries where organization_id=plan.organization_id
      and customer_id=wallet_customer and effect_key=effect and type='PAYMENT' and amount_delta_minor=-amount
  ) then raise exception 'award_treatment_wallet_unconfirmed'; end if;
  update public.special_activity_treatment_checkout set wallet_effect=effect,updated_at=clock_timestamp() where id=p_checkout;
  return jsonb_build_object('effect',effect,'amount',amount);
end;
$$;
revoke all on function public.special_activity_debit_treatment_wallet(uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_debit_treatment_wallet(uuid,text,text,text,text) to service_role;

-- Only the server may forward evidence read from the Booking database.
create function public.special_activity_finalize_treatment_awards(p_checkout uuid,p_evidence jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare plan public.special_activity_treatment_checkout%rowtype;
  receipt uuid;
  number text;
  paid timestamptz;
begin
  select * into plan from public.special_activity_treatment_checkout where id=p_checkout for update;
  if not found or plan.state='rejected' then raise exception 'award_treatment_not_held'; end if;
  if coalesce(p_evidence->>'state','') not in ('completed','voided') then return 'pending'; end if;
  receipt:=(p_evidence->>'receipt')::uuid;
  number:=p_evidence->>'number';
  paid:=(p_evidence->>'paidAt')::timestamptz;
  if receipt is null or nullif(number,'') is null or paid is null
    or (p_evidence->>'draft')::uuid is distinct from plan.booking_draft
    or (p_evidence->>'customer')::uuid is distinct from plan.booking_customer
    or p_evidence->'lines' is distinct from plan.expected_lines
    or p_evidence->'total' is distinct from to_jsonb(plan.expected_total)
    or p_evidence->'tenders' is distinct from plan.request->3
    or (exists(select from jsonb_array_elements(plan.request->3) x where x->>'method'='STORED_VALUE')
      and plan.wallet_effect is null)
    or (plan.booking_receipt is not null and plan.booking_receipt<>receipt) then
    raise exception 'award_treatment_evidence_mismatch';
  end if;
  perform d.id from public.special_activity_draw_records d join public.special_activity_treatment_holds h on h.draw_id=d.id
    where h.checkout_id=p_checkout order by d.id for update of d;
  if plan.state='held' then
    update public.special_activity_treatment_checkout set state='completed',booking_receipt=receipt,
      booking_number=number,paid_at=paid,updated_at=clock_timestamp() where id=p_checkout;
    insert into public.special_activity_award_uses(draw_id,request_id,actor,reason,used_at)
      select draw_id,p_checkout,'booking-treatment','Verified Booking receipt',paid
      from public.special_activity_treatment_holds where checkout_id=p_checkout;
    update public.special_activity_draw_records d set redeemed_at=paid,redeemed_by='booking-treatment',
      redemption_reason='Verified Booking receipt'
      from public.special_activity_treatment_holds h where h.checkout_id=p_checkout and h.draw_id=d.id
      and (select count(*) from public.special_activity_award_uses where draw_id=d.id)>=(d.award_snapshot->>'uses')::integer;
  end if;
  if p_evidence->>'state'='voided' then
    update public.special_activity_treatment_checkout set state='review',updated_at=clock_timestamp() where id=p_checkout;
    update public.special_activity_draw_records d set review_required=true from public.special_activity_treatment_holds h
      where h.checkout_id=p_checkout and h.draw_id=d.id;
    return 'review';
  end if;
  return case when plan.state='review' then 'review' else 'completed' end;
end;
$$;
revoke all on function public.special_activity_finalize_treatment_awards(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_finalize_treatment_awards(uuid,jsonb) to service_role;

create function public.special_activity_treatment_recovery_queue(p_limit int)
returns table(checkout_id uuid)
language sql security definer set search_path='' as $$
  with work as (
    select c.id from public.special_activity_treatment_checkout c where c.state in ('held','completed')
    order by c.updated_at,c.id limit greatest(0,least(p_limit,40)) for update skip locked
  ), tick as (
    update public.special_activity_treatment_checkout c set updated_at=clock_timestamp()
      from work where c.id=work.id returning c.id
  )
  select id from tick
$$;
revoke all on function public.special_activity_treatment_recovery_queue(integer) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_treatment_recovery_queue(integer) to service_role;

create function public.special_activity_treatment_receipts(p_org uuid,p_activity uuid,p_member uuid)
returns table(draw_id uuid,number text,used_at timestamptz,status text)
language sql stable security definer set search_path='' as $$
  select d.id,c.booking_number,c.paid_at,case when c.state='review' then 'VOIDED' else 'COMPLETED' end
  from public.special_activity_treatment_checkout c
  join public.special_activity_treatment_holds h on h.checkout_id=c.id
  join public.special_activity_draw_records d on d.id=h.draw_id and d.activity_id=p_activity
  where c.organization_id=p_org and c.member_id=p_member and d.member_id=p_member::text and c.state in ('completed','review')
    and public.customer_line_membership_is_current(p_org,p_member)
  order by c.paid_at desc,c.id limit 200
$$;
revoke all on function public.special_activity_treatment_receipts(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_treatment_receipts(uuid,uuid,uuid) to service_role;

create function public.special_activity_initialize_transaction_award_pool(p_org uuid,p_activity uuid,p_version timestamptz)
returns integer language plpgsql security invoker set search_path='' as $$
declare
  activity public.special_activity_designs%rowtype;
  item jsonb;
  policy jsonb;
  count_prizes integer;
begin
  select * into activity from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
  if not found then raise exception 'activity_not_found'; end if;
  if activity.status<>'published' or activity.updated_at is distinct from p_version then raise exception 'version_conflict'; end if;
  if activity.published_design->>'drawEnabled'='true' then raise exception 'draw_already_enabled'; end if;
  if exists(select from public.special_activity_prize_inventory where activity_id=p_activity) then raise exception 'pool_already_initialized'; end if;
  if jsonb_typeof(activity.published_design->'prizePool') is distinct from 'array' then raise exception 'invalid_pool'; end if;
  count_prizes:=jsonb_array_length(activity.published_design->'prizePool');
  if count_prizes not between 1 and 50 then raise exception 'invalid_pool_size'; end if;
  for item in select value from jsonb_array_elements(activity.published_design->'prizePool') loop
    if jsonb_typeof(item->'name') is distinct from 'string' or jsonb_typeof(item->'weight') is distinct from 'number'
      or jsonb_typeof(item->'stock') is distinct from 'number' then raise exception 'invalid_prize'; end if;
    policy:=item->'policy';
    if policy is not null then
      -- Lock a validated policy snapshot for each initialized inventory row.
      if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' or jsonb_typeof(policy) is distinct from 'object'
        or coalesce(policy->>'type','') not in ('pickup','points','fixed_price','cash_coupon','percent_coupon','free_service','free_product','package_price')
        or policy->>'transferable' is distinct from 'false'
        or jsonb_typeof(policy->'stackable') is distinct from 'boolean' or jsonb_typeof(policy->'addons') is distinct from 'boolean'
        or coalesce(policy->>'minimum','') !~ '^(0|[1-9][0-9]{0,5}|1000000)$'
        or jsonb_typeof(policy->'items') is distinct from 'array'
        or (policy->>'type' in ('pickup','points') and (policy->>'stackable'<>'false' or policy->>'addons'<>'false'
          or policy->>'minimum'<>'0' or policy->'items'<>'[]'::jsonb))
        or (policy->>'type' not in ('pickup','points') and (jsonb_array_length(policy->'items') not between 1 and 24
          or exists(select from jsonb_array_elements(policy->'items') scope
            where coalesce(scope->>'id','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
              or coalesce(scope->>'kind','') not in ('product','service','package','addon')
              or (scope->>'kind'='addon' and policy->>'addons'<>'true')
              or (policy->>'type'='free_service' and scope->>'kind' not in ('service','addon'))
              or (policy->>'type'='free_product' and scope->>'kind'<>'product')
              or (policy->>'type'='package_price' and scope->>'kind'<>'package'))))
        or (policy->>'type' in ('fixed_price','cash_coupon','package_price') and
          coalesce(policy->>'amount','') !~ '^([1-9][0-9]{0,4}|100000)$')
        or (policy->>'type'='percent_coupon' and coalesce(policy->>'amount','') !~ '^([1-9][0-9]?|100)$')
        or (policy->>'type' in ('free_service','free_product','pickup') and policy->>'amount' is distinct from '0')
        or coalesce(policy->>'uses','') !~ '^([1-9][0-9]?|100)$'
        or coalesce(policy->>'expiry','') not in ('never','days','activity_end','date')
        or (policy->>'expiry'='days' and (coalesce(policy->>'expiryDays','') !~ '^[0-9]{1,4}$'
          or (policy->>'expiryDays')::integer not between 1 and 3650))
        or (policy->>'expiry'='activity_end' and
          coalesce(nullif(activity.published_design->>'endsAt','')::timestamp at time zone 'Asia/Taipei','-infinity')<=now())
        or (policy->>'expiry'='date' and
          coalesce(nullif(policy->>'expiryDate','')::timestamp at time zone 'Asia/Taipei','-infinity')<=now())
        or (policy->>'type'='points' and (policy->>'uses'<>'1' or policy->>'expiry'<>'never'
          or coalesce(policy->>'amount','') !~ '^([1-9][0-9]{0,4}|100000)$'))
        then raise exception 'award_policy_not_ready'; end if;
      policy:=policy||jsonb_build_object('activityEndsAt',activity.published_design->>'endsAt');
    end if;
    insert into public.special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining,award_snapshot)
    values(p_activity,btrim(item->>'name'),(item->>'weight')::integer,(item->>'stock')::integer,(item->>'stock')::integer,policy);
  end loop;
  if not exists(select from public.special_activity_prize_inventory where activity_id=p_activity and remaining>0)
    then raise exception 'empty_stock'; end if;
  return count_prizes;
end;
$$;

revoke all on function public.special_activity_initialize_transaction_award_pool(uuid,uuid,timestamptz)
 from public,anon,authenticated,service_role;

create function public.special_activity_confirm_transaction_award_activation(
  p_org uuid,p_activity uuid,p_version timestamptz,p_rule_version integer)
returns integer language plpgsql security definer set search_path='' as $$
declare settings public.special_activity_qualification_versions%rowtype;
  count_prizes integer;
begin
  if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'protected_course_bag'; end if;
  perform id from public.special_activity_designs where id=p_activity and organization_id=p_org
    and qualification_activated_at is null for update;
  if not found then raise exception 'version_conflict'; end if;
  select * into settings from public.special_activity_qualification_versions where activity_id=p_activity order by version desc limit 1;
  if settings.version is distinct from p_rule_version or settings.configuration->>'runtimeVersion' is distinct from '2'
    then raise exception 'version_conflict'; end if;
  count_prizes:=public.special_activity_initialize_transaction_award_pool(p_org,p_activity,p_version);
  update public.special_activity_designs set
    published_design=jsonb_set(published_design,'{drawEnabled}','true'::jsonb),
    qualification_activated_at=clock_timestamp(),updated_at=clock_timestamp()
    where id=p_activity and organization_id=p_org;
  return count_prizes;
end;
$$;
revoke all on function public.special_activity_confirm_transaction_award_activation(uuid,uuid,timestamptz,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.special_activity_confirm_transaction_award_activation(uuid,uuid,timestamptz,integer) to service_role;

commit;
