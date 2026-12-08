begin;

create table public.special_activity_qualified_course_bag_units (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  request_id uuid not null,
  ordinal integer not null check(ordinal>0),
  prize_slot integer check(prize_slot>0),
  drawn_at timestamptz,
  unique(organization_id,request_id,ordinal),
  foreign key(organization_id,request_id) references public.special_activity_qualified_course_bag_orders(organization_id,request_id),
  check((prize_slot is null)=(drawn_at is null))
);
alter table public.special_activity_qualified_course_bag_units enable row level security;
revoke all on public.special_activity_qualified_course_bag_units from public,anon,authenticated,service_role;

create function public.special_activity_issue_qualified_course_bag_units()
returns trigger language plpgsql set search_path='' as $$
begin
  insert into public.special_activity_qualified_course_bag_units(organization_id,request_id,ordinal)
  select new.organization_id,new.request_id,n from generate_series(1,new.quantity) n;
  return new;
end;
$$;
revoke all on function public.special_activity_issue_qualified_course_bag_units() from public,anon,authenticated,service_role;
create trigger special_activity_issue_qualified_course_bag_units after insert
on public.special_activity_qualified_course_bag_orders for each row
execute function public.special_activity_issue_qualified_course_bag_units();

create function public.special_activity_qualified_course_bag_source_valid(p_unit uuid,p_lock boolean)
returns boolean language plpgsql set search_path='' as $$
begin
  if p_lock then
    perform b.transaction_id from public.special_activity_qualified_course_bag_units u
    join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
    join public.special_activity_booking_evidence b on b.transaction_id=o.booking_receipt_id and b.organization_id=o.organization_id
    join public.transactions t on t.id=o.bag_receipt_id and t.organization_id=o.organization_id
    where u.id=p_unit and b.customer_id=o.customer_id and t.customer_id=o.customer_id
      and b.status='COMPLETED' and b.observed_at between clock_timestamp()-interval '3 minutes' and clock_timestamp()
      and t.status='COMPLETED' and t.voided_at is null for share of b,t;
  else
    perform b.transaction_id from public.special_activity_qualified_course_bag_units u
    join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
    join public.special_activity_booking_evidence b on b.transaction_id=o.booking_receipt_id and b.organization_id=o.organization_id
    join public.transactions t on t.id=o.bag_receipt_id and t.organization_id=o.organization_id
    where u.id=p_unit and b.customer_id=o.customer_id and t.customer_id=o.customer_id
      and b.status='COMPLETED' and b.observed_at between clock_timestamp()-interval '3 minutes' and clock_timestamp()
      and t.status='COMPLETED' and t.voided_at is null;
  end if;
  return found;
end;
$$;
revoke all on function public.special_activity_qualified_course_bag_source_valid(uuid,boolean) from public,anon,authenticated,service_role;

create function public.special_activity_stage_draw_qualified_course_bag(p_org uuid,p_member uuid,p_unit uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  o public.special_activity_qualified_course_bag_orders%rowtype;
  slot int; picked jsonb; policy jsonb; course_ids jsonb; grant_id uuid; prize_id uuid;
  available jsonb; total bigint; sample bigint; entropy bytea; ticket bigint; entry jsonb;
begin
  select orders.* into o from public.special_activity_qualified_course_bag_units units
    join public.special_activity_qualified_course_bag_orders orders using(organization_id,request_id)
    where units.id=p_unit and orders.organization_id=p_org and orders.customer_id=p_member;
  if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
  then raise exception 'course_bag_draw_unavailable' using errcode='23514'; end if;
  perform 1 from public.special_activity_designs a where a.id=o.activity_id and a.organization_id=p_org
    and a.status='draft' and a.qualification_activated_at is null for update;
  if not found then raise exception 'course_bag_draw_unavailable' using errcode='23514'; end if;
  select prize_slot into strict slot from public.special_activity_qualified_course_bag_units where id=p_unit for update;
  if slot is not null then return jsonb_build_object('id',p_unit,'prize',o.pool_snapshot->(slot-1)->>'name'); end if;
  if o.expires_at<=clock_timestamp() or not public.special_activity_qualified_course_bag_source_valid(p_unit,true)
  then raise exception 'course_bag_draw_pending_receipt' using errcode='23514'; end if;

  select sum((p.prize->>'weight')::bigint),jsonb_agg(jsonb_build_object('slot',p.pos,'prize',p.prize) order by p.pos)
  into total,available
  from jsonb_array_elements(o.pool_snapshot) with ordinality p(prize,pos)
  where (p.prize->>'stock')::int>(select count(*) from public.special_activity_qualified_course_bag_units u
    join public.special_activity_qualified_course_bag_orders b using(organization_id,request_id)
    where b.activity_id=o.activity_id and u.prize_slot=p.pos);
  if coalesce(total,0)=0 then raise exception 'course_bag_pool_sold_out' using errcode='23514'; end if;
  loop
    entropy:=extensions.gen_random_bytes(4);
    sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3);
    exit when sample<4294967296::bigint-(4294967296::bigint%total);
  end loop;
  ticket:=sample%total;
  for entry in select value from jsonb_array_elements(available) loop
    picked:=entry->'prize';
    if ticket<(picked->>'weight')::bigint then slot:=(entry->>'slot')::int; exit; end if;
    ticket:=ticket-(picked->>'weight')::bigint;
  end loop;
  policy:=picked->'policy';

  -- Only catalog IDs or aliases proven by the same immutable qualification
  -- rules AND by the paid Booking receipt can resolve an applicable course.
  select jsonb_agg(distinct to_jsonb(s.app_id)) into course_ids
    from public.services s join jsonb_array_elements(policy->'items') i on i->>'kind'='service'
    and (i->>'id'=s.id::text or exists(select 1 from jsonb_array_elements(o.configuration_snapshot->'conditions') c
      where c->>'kind'='service' and c->>'value'=i->>'id' and c->>'reference'=s.app_id
        and (o.booking_snapshot->'service_keys' ? s.app_id)))
    where s.organization_id=p_org and s.app_id is not null and s.is_active and s.currency='TWD';
  if course_ids is null then raise exception 'course_bag_course_mapping_unavailable' using errcode='23514'; end if;
  if policy ? 'uses' and coalesce(policy->>'uses','') !~ '^[1-9][0-9]?$|^100$'
  then raise exception 'course_bag_policy_unavailable' using errcode='23514'; end if;
  policy:=jsonb_build_object('minimum',0,'uses',1,'stackable',false)||policy||
    jsonb_build_object('qualifiedCourseAppIds',course_ids);
  insert into public.special_activity_entitlements(activity_id,member_id,grant_key,granted,used)
  values(o.activity_id,p_member::text,p_unit,0,0) on conflict (activity_id,member_id) do nothing;
  select id into strict grant_id from public.special_activity_entitlements
    where activity_id=o.activity_id and member_id=p_member::text and granted=0 and used=0;
  insert into public.special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining,award_snapshot)
  values(o.activity_id,picked->>'name',1,0,0,policy) returning id into prize_id;
  insert into public.special_activity_draw_records(id,activity_id,member_id,entitlement_id,prize_id,request_id,prize_name)
  values(p_unit,o.activity_id,p_member::text,grant_id,prize_id,p_unit,picked->>'name');
  update public.special_activity_qualified_course_bag_units set prize_slot=slot,drawn_at=clock_timestamp() where id=p_unit;
  return jsonb_build_object('id',p_unit,'prize',picked->>'name');
end;
$$;
revoke all on function public.special_activity_stage_draw_qualified_course_bag(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.special_activity_qualified_course_bag_package_amount(p_draw uuid,p_plan uuid)
returns bigint language sql stable set search_path='' as $$
  select (d.award_snapshot->>'amount')::bigint*plan.session_count
  from public.special_activity_qualified_course_bag_units unit
  join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
  join public.special_activity_draw_records d on d.id=unit.id and d.activity_id=o.activity_id and d.member_id=o.customer_id::text
  join public.package_definitions plan on plan.id=p_plan and plan.organization_id=o.organization_id
  join public.services s on s.organization_id=plan.organization_id and s.app_id=plan.included_services->0->>'serviceId'
  where unit.id=p_draw and unit.drawn_at is not null and d.award_snapshot->>'type'='fixed_price'
    and s.is_active and s.currency='TWD' and plan.is_active and plan.currency='TWD'
    and jsonb_typeof(plan.included_services)='array' and jsonb_array_length(plan.included_services)=1
    and plan.included_services->0->>'sessionsPerRedemption'='1'
    and d.award_snapshot->'qualifiedCourseAppIds' ? s.app_id
    and (d.award_snapshot->>'amount')::bigint between 1 and s.price_minor
    and public.special_activity_qualified_course_bag_source_valid(p_draw,false);
$$;
revoke all on function public.special_activity_qualified_course_bag_package_amount(uuid,uuid) from public,anon,authenticated,service_role;

create function public.special_activity_guard_qualified_course_bag_use()
returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.special_activity_qualified_course_bag_units where id=new.draw_id)
    and (new.reason is distinct from 'Package checkout' or new.transaction_id is null
      or not public.special_activity_qualified_course_bag_source_valid(new.draw_id,true))
  then raise exception 'course_bag_source_unavailable' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_qualified_course_bag_use() from public,anon,authenticated,service_role;
create trigger special_activity_guard_qualified_course_bag_use before insert on public.special_activity_award_uses
for each row execute function public.special_activity_guard_qualified_course_bag_use();

create or replace function public.special_activity_package_award_quote(p_org uuid,p_member uuid,p_package uuid)
returns table(award_id uuid,name text,original_amount bigint,amount bigint)
language sql security definer set search_path='' as $$
  select d.id,d.prize_name,plan.price_minor,plan.price_minor-saving.amount
  from public.special_activity_draw_records d
  join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
  join public.package_definitions plan on plan.id=p_package and plan.organization_id=p_org
  left join public.special_activity_qualified_course_bag_units course_bag on course_bag.id=d.id
  cross join lateral (select case when course_bag.id is not null then
      plan.price_minor-public.special_activity_qualified_course_bag_package_amount(d.id,plan.id)
    else public.special_activity_award_saving(
      d.award_snapshot->>'type',(d.award_snapshot->>'amount')::bigint,plan.price_minor,'package') end amount) saving
  where d.member_id=p_member::text and a.id<>'1f394965-143c-4c0d-a24c-74ba09ecd90b'
    and ((course_bag.id is null and a.qualification_activated_at is not null)
      or (course_bag.id is not null and a.qualification_activated_at is null)) and plan.is_active and plan.currency='TWD'
    and d.redeemed_at is null and not d.review_required and (d.expires_at is null or d.expires_at>clock_timestamp())
    and d.award_snapshot->>'type' in ('package_price','fixed_price','cash_coupon','percent_coupon')
    and (d.award_snapshot->>'minimum')::bigint<=plan.price_minor
    and saving.amount>0 and saving.amount<plan.price_minor
    and (select count(*) from public.special_activity_award_uses u where u.draw_id=d.id)<(d.award_snapshot->>'uses')::integer
    and (course_bag.id is not null or exists(select from jsonb_array_elements(d.award_snapshot->'items') k
      where k->>'kind'='package' and k->>'id'=p_package::text))
    and public.customer_line_membership_is_current(p_org,p_member)
  order by d.created_at desc,d.id limit 100;
$$;

-- Scope each refresh to the authorized member's saved relation. A successful
-- settlement replay is answered by the immutable Finance receipt even if Booking
-- cannot be reached. Settlement still compares the entire replay payload.
create function public.special_activity_course_bag_package_refresh_targets(
  p_org uuid,p_member uuid,p_plan uuid,p_draw uuid default null,p_request uuid default null
) returns uuid[] language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(distinct candidates.booking_receipt_id),array[]::uuid[])
  from (
    select o.booking_receipt_id from public.special_activity_qualified_course_bag_units u
    join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
    join public.special_activity_draw_records d on d.id=u.id and d.member_id=o.customer_id::text
    join public.package_definitions plan on plan.id=p_plan and plan.organization_id=p_org
    where o.organization_id=p_org and o.customer_id=p_member
      and public.customer_line_membership_is_current(p_org,p_member)
      and d.award_snapshot->'qualifiedCourseAppIds' ? (plan.included_services->0->>'serviceId')
      and ((p_draw is not null and u.id=p_draw)
        or (p_draw is null and d.redeemed_at is null and not d.review_required))
      and not exists(select from public.special_activity_package_checkout_requests r
        where r.organization_id=p_org and r.request_id=p_request)
    order by o.booking_receipt_id limit 20
  ) candidates;
$$;
revoke all on function public.special_activity_course_bag_package_refresh_targets(uuid,uuid,uuid,uuid,uuid)
from public,anon,authenticated,service_role;
grant execute on function public.special_activity_course_bag_package_refresh_targets(uuid,uuid,uuid,uuid,uuid) to service_role;

commit;
