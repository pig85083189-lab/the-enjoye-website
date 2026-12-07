begin;

alter table public.special_activity_prize_inventory add column award_snapshot jsonb;
alter table public.special_activity_draw_records add column award_snapshot jsonb;

-- The draw ledger remains the one member ticket per winning request.
create table public.special_activity_award_uses (
  draw_id uuid not null references public.special_activity_draw_records(id),
  request_id uuid not null,
  actor text not null,
  reason text not null,
  used_at timestamptz not null default clock_timestamp(),
  primary key(draw_id,request_id)
);
alter table public.special_activity_award_uses enable row level security;
revoke all on public.special_activity_award_uses from public,anon,authenticated,service_role;

create or replace function public.special_activity_initialize_pool_review(p_org uuid,p_activity uuid,p_version timestamptz)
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
      -- Checkout-dependent rights require a verified payment adapter before activation.
      if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' or jsonb_typeof(policy) is distinct from 'object'
        or coalesce(policy->>'type','') not in ('pickup','points')
        or policy->>'transferable' is distinct from 'false'
        or policy->>'stackable' is distinct from 'false' or policy->>'addons' is distinct from 'false'
        or policy->>'minimum' is distinct from '0' or policy->'items' is distinct from '[]'::jsonb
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

create function public.special_activity_issue_award()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  policy jsonb;
  org uuid;
  current_balance bigint;
  points integer;
begin
  if new.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b' then return new; end if;
  select p.award_snapshot,a.organization_id into policy,org
    from public.special_activity_prize_inventory p join public.special_activity_designs a on a.id=p.activity_id
    where p.id=new.prize_id and a.id=new.activity_id;
  if policy is null then return new; end if;
  new.award_snapshot:=policy;
  new.expires_at:=case policy->>'expiry'
    when 'days' then new.created_at+make_interval(days=>(policy->>'expiryDays')::integer)
    when 'activity_end' then (policy->>'activityEndsAt')::timestamp at time zone 'Asia/Taipei'
    when 'date' then (policy->>'expiryDate')::timestamp at time zone 'Asia/Taipei'
    else null end;
  if new.expires_at<=clock_timestamp() then raise exception 'award_expired'; end if;

  if policy->>'type'='points' then
    if not coalesce(public.customer_line_membership_is_current(org,new.member_id::uuid),false) then
      raise exception 'invalid_award_member';
    end if;
    points:=(policy->>'amount')::integer;
    insert into public.member_points_accounts(organization_id,customer_id) values(org,new.member_id::uuid)
      on conflict do nothing;
    update public.member_points_accounts set balance=balance+points
      where organization_id=org and customer_id=new.member_id::uuid returning balance into strict current_balance;
    insert into public.member_points_entries(organization_id,customer_id,source_key,kind,delta,balance_after,spend_amount,spend_per_point)
      values(org,new.member_id::uuid,'special-activity:'||new.id,'task_reward',points,current_balance,0,1);
    new.redeemed_at:=clock_timestamp();
    new.redeemed_by:='special-activity-points';
    new.redemption_reason:='Automatic member points award';
  end if;
  return new;
end;
$$;
create trigger special_activity_issue_award before insert on public.special_activity_draw_records
  for each row execute function public.special_activity_issue_award();
revoke all on function public.special_activity_issue_award() from public,anon,authenticated,service_role;

create function public.special_activity_claim_pickup(p_org uuid,p_draw uuid,p_request uuid,p_expected_uses integer,
  p_actor text,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  award public.special_activity_draw_records%rowtype;
  old_use public.special_activity_award_uses%rowtype;
  used integer;
begin
  if p_request is null or p_expected_uses is null or p_expected_uses<0
    or coalesce(length(btrim(p_actor)),0) not between 1 and 200
    or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then return false; end if;
  select d.* into award from public.special_activity_draw_records d join public.special_activity_designs a on a.id=d.activity_id
    where d.id=p_draw and a.organization_id=p_org for update of d;
  if not found or award.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    or award.award_snapshot->>'type' is distinct from 'pickup' then return false; end if;
  select * into old_use from public.special_activity_award_uses where draw_id=p_draw and request_id=p_request;
  if found then return old_use.actor=btrim(p_actor) and old_use.reason=btrim(p_reason); end if;
  if award.redeemed_at is not null or award.review_required or award.expires_at<=clock_timestamp()
    or not coalesce(public.customer_line_membership_is_current(p_org,award.member_id::uuid),false)
    then return false; end if;
  select count(*) into used from public.special_activity_award_uses where draw_id=p_draw;
  if used<>p_expected_uses or used >= (award.award_snapshot->>'uses')::integer then return false; end if;
  insert into public.special_activity_award_uses(draw_id,request_id,actor,reason) values(p_draw,p_request,btrim(p_actor),btrim(p_reason));
  if used+1=(award.award_snapshot->>'uses')::integer then
    update public.special_activity_draw_records set redeemed_at=clock_timestamp(),redeemed_by=btrim(p_actor),redemption_reason=btrim(p_reason)
      where id=p_draw;
  end if;
  return true;
end;
$$;
revoke all on function public.special_activity_claim_pickup(uuid,uuid,uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_claim_pickup(uuid,uuid,uuid,integer,text,text) to service_role;

-- Prevent the old single-use entrypoint from bypassing a snapshot's use count or type.
create or replace function public.special_activity_redeem_manual_review(p_org uuid,p_draw uuid,p_actor text,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(length(btrim(p_actor)),0) not between 1 and 200
     or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then return false; end if;
  update public.special_activity_draw_records d set
    redeemed_at=clock_timestamp(),redeemed_by=btrim(p_actor),redemption_reason=btrim(p_reason)
  from public.special_activity_designs a
  where a.id=d.activity_id and a.organization_id=p_org and d.id=p_draw and d.redeemed_at is null
    and d.award_snapshot is null and not d.review_required and (d.expires_at is null or d.expires_at>clock_timestamp())
    and exists(select 1 from public.customers c where c.organization_id=p_org and c.id::text=d.member_id);
  return found;
end;
$$;

create function public.special_activity_award_details(p_org uuid,p_activity uuid,p_member uuid default null)
returns table(id uuid, award_snapshot jsonb, uses_used integer, last_request uuid)
language sql stable security definer set search_path='' as $$
  select d.id,d.award_snapshot,
    case when d.redeemed_at is not null then (d.award_snapshot->>'uses')::integer else consumed.total end,
    consumed.latest
  from public.special_activity_draw_records d
  join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
  cross join lateral (
    select count(*)::integer as total,(array_agg(u.request_id order by u.used_at desc))[1] as latest
    from public.special_activity_award_uses u where u.draw_id=d.id
  ) consumed
  where d.activity_id=p_activity and d.award_snapshot is not null
    and (p_member is null or (d.member_id=p_member::text and public.customer_line_membership_is_current(p_org,p_member)))
  order by d.created_at desc,d.id desc limit 100;
$$;
revoke all on function public.special_activity_award_details(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_award_details(uuid,uuid,uuid) to service_role;

create or replace function public.special_activity_verified_checkout_evidence(p_org uuid,p_transaction uuid,p_rule jsonb)
returns boolean language sql stable set search_path='' as $$
 with receipt as (
   select * from public.special_activity_qualification_receipts
   where id=p_transaction and organization_id=p_org and status='COMPLETED' and voided_at is null
     and currency='TWD' and completed_at<=now()
 ), facts as (
   select exists (
     select from jsonb_array_elements(jsonb_build_array(c)||coalesce(c->'alternatives','[]'::jsonb)) alt
     where case c->>'kind'
    when 'product' then not t.is_booking and exists (
      select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='PRODUCT'
       and (i.reference_id::text=alt->>'value' or i.reference_id::text=alt->>'reference'))
    when 'package' then not t.is_booking and exists (
      select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='PACKAGE_PURCHASE'
       and (i.reference_id::text=alt->>'value' or i.reference_id::text=alt->>'reference'))
    when 'service' then t.is_booking and (alt->>'value'=any(t.service_keys) or alt->>'reference'=any(t.service_keys))
    when 'single_spend' then case when alt->>'value' ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then
      (t.is_booking or exists(select from public.transaction_items i where i.transaction_id=t.id
        and i.organization_id=p_org and i.type in ('PRODUCT','PACKAGE_PURCHASE')))
      and not exists(select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='STORED_VALUE_TOP_UP')
      and t.total_minor >= (alt->>'value')::numeric else false end
    when 'member' then t.customer_id::text=alt->>'value'
    when 'line_member' then true
    else false end) matched
   from receipt t cross join lateral jsonb_array_elements(p_rule->'conditions') c
 )
 select case p_rule->>'logic' when 'AND' then count(*)>0 and bool_and(coalesce(matched,false))
    when 'OR' then coalesce(bool_or(matched),false) else false end from facts;
$$;

create function public.special_activity_confirm_activation(p_org uuid,p_activity uuid,p_version timestamptz,p_rule_version integer)
returns integer language plpgsql security definer set search_path='' as $$
declare latest integer;
begin
  perform id from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
  if not found then raise exception 'activity_not_found'; end if;
  select max(version) into latest from public.special_activity_qualification_versions where activity_id=p_activity;
  if latest is null or latest is distinct from p_rule_version then raise exception 'version_conflict'; end if;
  return public.special_activity_enable_qualification(p_org,p_activity,p_version);
end;
$$;
revoke all on function public.special_activity_confirm_activation(uuid,uuid,timestamptz,integer) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_confirm_activation(uuid,uuid,timestamptz,integer) to service_role;

commit;
