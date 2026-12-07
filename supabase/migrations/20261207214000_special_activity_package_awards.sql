begin;

-- All package and payment writes already live in Finance. A priced copy of the
-- selected plan is visible only to this transaction, preserving catalog pricing.
create table public.special_activity_package_checkout_requests (
  organization_id uuid not null,
  request_id uuid not null,
  payload jsonb not null,
  receipt_id uuid not null references public.transactions(id),
  package_id uuid not null references public.customer_packages(id),
  refund_review_at timestamptz,
  refund_requested_by text,
  refund_reason text,
  primary key(organization_id,request_id),
  unique(receipt_id)
);
alter table public.special_activity_package_checkout_requests enable row level security;
revoke all on public.special_activity_package_checkout_requests from public,anon,authenticated,service_role;

create function public.special_activity_package_award_quote(p_org uuid,p_member uuid,p_package uuid)
returns table(award_id uuid,name text,original_amount bigint,amount bigint)
language sql security definer set search_path='' as $$
  select d.id,d.prize_name,plan.price_minor,plan.price_minor-saving.amount
  from public.special_activity_draw_records d
  join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
  join public.package_definitions plan on plan.id=p_package and plan.organization_id=p_org
  cross join lateral (select public.special_activity_award_saving(
      d.award_snapshot->>'type',(d.award_snapshot->>'amount')::bigint,plan.price_minor,'package') amount) saving
  where d.member_id=p_member::text and a.id<>'1f394965-143c-4c0d-a24c-74ba09ecd90b'
    and a.qualification_activated_at is not null and plan.is_active and plan.currency='TWD'
    and d.redeemed_at is null and not d.review_required and (d.expires_at is null or d.expires_at>clock_timestamp())
    and d.award_snapshot->>'type' in ('package_price','fixed_price','cash_coupon','percent_coupon')
    and (d.award_snapshot->>'minimum')::bigint<=plan.price_minor
    and saving.amount>0 and saving.amount<plan.price_minor
    and (select count(*) from public.special_activity_award_uses u where u.draw_id=d.id)<(d.award_snapshot->>'uses')::integer
    and exists(select from jsonb_array_elements(d.award_snapshot->'items') k where k->>'kind'='package' and k->>'id'=p_package::text)
    and public.customer_line_membership_is_current(p_org,p_member)
  order by d.created_at desc,d.id limit 100;
$$;
revoke all on function public.special_activity_package_award_quote(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_package_award_quote(uuid,uuid,uuid) to service_role;

create function public.special_activity_settle_package_award(
  p_org uuid,p_member uuid,p_definition uuid,p_award uuid,p_request uuid,
  p_staff uuid,p_location_app text,p_amount bigint,p_payments jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  saved public.special_activity_package_checkout_requests%rowtype;
  plan public.package_definitions%rowtype;
  draft public.checkout_drafts%rowtype;
  definition_id uuid;
  receipt_id uuid;
  package_id uuid;
  customer_app text;
  amount bigint;
  app text:='activity-package:'||p_request;
  original_claims text:=current_setting('request.jwt.claims',true);
  original_sub text:=current_setting('request.jwt.claim.sub',true);
  payload jsonb:=jsonb_build_array(p_member,p_definition,p_award,p_staff,p_location_app,p_amount,p_payments);
  bundle jsonb;
begin
  if p_org is null or p_member is null or p_definition is null or p_award is null or p_request is null
    or p_staff is null or p_amount is null or p_amount<=0 or jsonb_typeof(p_payments) is distinct from 'array'
    then raise exception 'award_invalid_package_request' using errcode='22023'; end if;
  if jsonb_array_length(p_payments) not between 1 and 4
    or exists(select from jsonb_array_elements(p_payments) x
      where coalesce(x->>'method','') not in ('CASH','CARD','TRANSFER','OTHER')
        or coalesce(x->>'amount','') !~ '^[1-9][0-9]{0,8}$')
    or (select sum((x->>'amount')::bigint) from jsonb_array_elements(p_payments) x)<>p_amount
    then raise exception 'award_invalid_package_payments' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(app||':'||p_org,0));
  select * into saved from public.special_activity_package_checkout_requests where organization_id=p_org and request_id=p_request;
  if found then
    if saved.payload<>payload then raise exception 'award_package_request_conflict' using errcode='23505'; end if;
    return jsonb_build_object('receiptId',saved.receipt_id,'customerPackageDbId',saved.package_id);
  end if;

  select * into plan from public.package_definitions where id=p_definition and organization_id=p_org and is_active for share;
  if not found then raise exception 'award_package_unavailable' using errcode='23514'; end if;
  perform d.id from public.special_activity_draw_records d
    join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
    where d.id=p_award and d.member_id=p_member::text for update of d;
  if not found then raise exception 'award_package_unavailable' using errcode='23514'; end if;
  select q.amount into amount from public.special_activity_package_award_quote(p_org,p_member,p_definition) q where q.award_id=p_award;
  if not found or amount<>p_amount then raise exception 'award_package_amount_changed' using errcode='23514'; end if;
  select app_id into strict customer_app from public.customers where id=p_member and organization_id=p_org and status='ACTIVE';
  insert into public.package_definitions(organization_id,app_id,name,description,included_services,session_count,price_minor,currency,validity_days,is_active)
  values(p_org,app,plan.name,plan.description,plan.included_services,plan.session_count,amount,plan.currency,plan.validity_days,true)
  returning id into definition_id;
  perform public.finance_package_checkout_bridge('OPEN',p_staff,app,customer_app,p_location_app,app);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);
  select d.* into strict draft from public.checkout_drafts d
    join public.locations l on l.id=d.location_id and l.organization_id=p_org and l.app_id=p_location_app
    where d.organization_id=p_org and d.app_id=app and d.customer_id=p_member;
  perform public.finance_package_checkout_bridge('SAVE',p_staff,app,null,null,null,draft.updated_at,p_payments);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);
  select d.* into strict draft from public.checkout_drafts d where d.id=draft.id;
  bundle:=public.finance_package_checkout_bridge('SETTLE',p_staff,app,null,null,null,draft.updated_at,null,definition_id);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);

  select t.id,k.id into strict receipt_id,package_id
    from public.transactions t
    join public.customer_packages k on k.purchase_transaction_id=t.id and k.organization_id=p_org
      and k.customer_id=p_member and k.package_definition_id=definition_id and k.status='ACTIVE'
      and k.session_count_snapshot=plan.session_count and k.price_snapshot_minor=amount
    join public.package_ledger_entries e on e.transaction_id=t.id and e.customer_package_id=k.id
      and e.organization_id=p_org and e.customer_id=p_member and e.type='PURCHASE'
      and e.session_delta=plan.session_count and e.effect_key='checkout-package:'||draft.id
    where t.checkout_draft_id=draft.id and t.organization_id=p_org and t.customer_id=p_member
      and t.status='COMPLETED' and t.voided_at is null and t.total_minor=amount and t.currency='TWD'
      and k.id=(bundle->>'customerPackageDbId')::uuid
      and (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
        where p.transaction_id=t.id and p.organization_id=p_org and p.paid_at is not null)=amount;

  insert into public.special_activity_award_uses(draw_id,request_id,actor,reason,transaction_id)
    values(p_award,p_request,p_staff::text,'Package checkout',receipt_id);
  update public.special_activity_draw_records d
    set redeemed_at=clock_timestamp(),redeemed_by=p_staff::text,redemption_reason='Package checkout'
    where d.id=p_award and (select count(*) from public.special_activity_award_uses u where u.draw_id=d.id)
      >=(d.award_snapshot->>'uses')::integer;
  update public.package_definitions set is_active=false where id=definition_id;
  insert into public.special_activity_package_checkout_requests(organization_id,request_id,payload,receipt_id,package_id)
    values(p_org,p_request,payload,receipt_id,package_id);
  return jsonb_build_object('receiptId',receipt_id,'customerPackageDbId',package_id);
end;
$$;
revoke all on function public.special_activity_settle_package_award(uuid,uuid,uuid,uuid,uuid,uuid,text,bigint,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.special_activity_settle_package_award(uuid,uuid,uuid,uuid,uuid,uuid,text,bigint,jsonb) to service_role;
-- Freeze new uses of both the purchased package and its originating award
-- while a manager reviews a refund. This operation records no disbursement.
create function public.special_activity_request_package_refund_review(p_org uuid,p_receipt uuid,p_actor text,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare sale public.special_activity_package_checkout_requests%rowtype;
begin
  if coalesce(length(btrim(p_actor)),0) not between 1 and 200
    or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then return false; end if;
  perform id from public.transactions where id=p_receipt and organization_id=p_org and status='COMPLETED' for update;
  if not found then return false; end if;
  select * into sale from public.special_activity_package_checkout_requests
    where organization_id=p_org and receipt_id=p_receipt for update;
  if not found then return false; end if;
  if sale.refund_review_at is not null then
    return sale.refund_requested_by=btrim(p_actor) and sale.refund_reason=btrim(p_reason);
  end if;
  perform id from public.customer_packages where id=sale.package_id and organization_id=p_org for update;
  if not found then return false; end if;
  update public.special_activity_package_checkout_requests set refund_review_at=clock_timestamp(),
    refund_requested_by=btrim(p_actor),refund_reason=btrim(p_reason)
    where organization_id=p_org and receipt_id=p_receipt;
  update public.customer_packages set updated_at=clock_timestamp() where id=sale.package_id;
  update public.special_activity_draw_records d set review_required=true
    from public.special_activity_award_uses u where u.transaction_id=p_receipt and u.draw_id=d.id;
  return found;
end;
$$;
revoke all on function public.special_activity_request_package_refund_review(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_request_package_refund_review(uuid,uuid,text,text) to service_role;

create function public.special_activity_guard_package_award_review()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.special_activity_package_checkout_requests where package_id=new.customer_package_id) then
    perform id from public.customer_packages where id=new.customer_package_id for update;
    if exists(select from public.special_activity_package_checkout_requests
      where package_id=new.customer_package_id and refund_review_at is not null) then
      raise exception 'award_package_refund_under_review' using errcode='23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_package_award_review() from public,anon,authenticated,service_role;
create trigger special_activity_guard_package_award_review before insert on public.package_ledger_entries
for each row when(new.type='REDEMPTION') execute function public.special_activity_guard_package_award_review();

create function public.special_activity_guard_package_award_void()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.special_activity_package_checkout_requests s
    join public.customer_packages k on k.id=s.package_id
    where s.receipt_id=new.id and (s.refund_review_at is null or k.status<>'VOIDED' or not exists(
      select from public.package_ledger_entries p join public.package_ledger_entries r on r.reverses_entry_id=p.id
      where p.customer_package_id=k.id and p.transaction_id=new.id and p.type='PURCHASE'
        and r.customer_package_id=k.id and r.transaction_id=new.id and r.type='REVERSAL'
        and r.session_delta=-p.session_delta))) then
    raise exception 'award_package_refund_requires_audited_reversal' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_package_award_void() from public,anon,authenticated,service_role;
create trigger special_activity_guard_package_award_void before update of status on public.transactions
for each row when(old.status='COMPLETED' and new.status='VOIDED') execute function public.special_activity_guard_package_award_void();

create function public.special_activity_package_review_receipts(p_org uuid,p_member uuid,p_locations text[],p_offset integer)
returns table(id uuid,transaction_number text,status text,completed_at timestamptz,total_minor bigint,
  name_snapshot text,refund_review_at timestamptz,refund_reason text)
language sql stable security definer set search_path='' as $$
  select t.id,t.transaction_number,t.status::text,t.completed_at,t.total_minor,k.name_snapshot,s.refund_review_at,s.refund_reason
  from public.special_activity_package_checkout_requests s
  join public.transactions t on t.id=s.receipt_id and t.organization_id=s.organization_id
  join public.customer_packages k on k.id=s.package_id and k.customer_id=t.customer_id and k.organization_id=t.organization_id
  join public.locations l on l.id=t.location_id and l.organization_id=t.organization_id
  where s.organization_id=p_org and t.customer_id=p_member
    and (p_locations='{}'::text[] or l.app_id=any(p_locations))
  order by t.completed_at desc,t.id desc limit 26 offset greatest(0,least(p_offset,25000));
$$;
revoke all on function public.special_activity_package_review_receipts(uuid,uuid,text[],integer) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_package_review_receipts(uuid,uuid,text[],integer) to service_role;
commit;
