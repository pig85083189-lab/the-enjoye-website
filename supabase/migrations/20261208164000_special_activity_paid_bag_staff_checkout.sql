begin;

-- Dedicated new-course SKU. Keep the historic bag and its stock separate.
insert into public.products(organization_id,app_id,sku,name,price_minor,currency,is_active,tracks_inventory)
select org.id,'special-activity-new-course-bag','COURSE-BAG-NEW','課程自由福袋（新活動專用）',500,'TWD',false,false
from public.organizations org where org.app_id='org-the-enjoye'
  and not exists(select from public.products sku where sku.organization_id=org.id and sku.app_id='special-activity-new-course-bag');


create function public.special_activity_paid_bag_staff_options(p_org uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.activity_id,'title',a.title,'kind',r.kind,
      'productId',p.id,'price',p.price_minor) order by a.title,r.activity_id),'[]')
  from public.special_activity_free_bag_releases r
  join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=r.organization_id
  join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
  join public.products p on p.organization_id=r.organization_id and p.id::text=
    case r.kind when 'oil' then v.configuration->'oilBag'->>'productId' else v.configuration->'courseBag'->>'productId' end
  where r.organization_id=p_org and r.enabled and a.status='published'
    and a.qualification_activated_at is null and p.is_active and p.currency='TWD' and p.price_minor=500
    and p.id<>'5f915847-d724-44b9-b07e-06f94b1ef813'
    and v.configuration->>'checkoutActive'='false'
    and case when jsonb_typeof(a.draft->'prizePool')='array' then
      jsonb_array_length(a.draft->'prizePool') between 1 and 50
      and not exists(select from jsonb_array_elements(a.draft->'prizePool') prize
        where coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$' or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$'
          or prize->'policy'->>'type' is distinct from (case r.kind when 'oil' then 'percent_coupon' else 'fixed_price' end)
          or (r.kind='oil' and not coalesce(prize->'policy' ? 'oilPurchaseLimit',false)))
      else false end
    and (r.kind<>'oil' or case when jsonb_typeof(v.configuration->'oilBag'->'eligibleProducts')='array' then
      jsonb_array_length(v.configuration->'oilBag'->'eligibleProducts')>0
      and not exists(select from jsonb_array_elements_text(v.configuration->'oilBag'->'eligibleProducts') item(id)
        where not exists(select from public.products oil where oil.id::text=item.id and oil.organization_id=p_org
          and oil.id<>p.id and oil.is_active and oil.price_minor>0 and oil.currency='TWD'))
      else false end)
    and v.version=(select max(version) from public.special_activity_qualification_versions where activity_id=r.activity_id);
$$;
revoke all on function public.special_activity_paid_bag_staff_options(uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_paid_bag_staff_options(uuid) to service_role;

-- These records exist only within the enclosing checkout transaction.
create table public.special_activity_paid_bag_checkout_scopes (
  organization_id uuid not null references public.organizations(id),
  request_id uuid not null,
  product_id uuid not null references public.products(id),
  primary key(organization_id,request_id)
);
alter table public.special_activity_paid_bag_checkout_scopes enable row level security;
revoke all on public.special_activity_paid_bag_checkout_scopes from public,anon,authenticated,service_role;

-- A product attached to a release, even a stopped one, cannot be sold as an
-- ordinary product in Finance. The protected historic bag has its own flow.
create function public.special_activity_guard_paid_bag_receipt()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.type='PRODUCT' and (
    exists(select from public.products sku where sku.id::text=new.reference_id and sku.organization_id=new.organization_id
      and sku.app_id='special-activity-new-course-bag')
    or exists(
    select from public.special_activity_free_bag_releases r
    join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
    where r.organization_id=new.organization_id and
      coalesce(v.configuration->'oilBag'->>'productId',v.configuration->'courseBag'->>'productId')=new.reference_id
  )) and not exists(
    select from public.special_activity_paid_bag_checkout_scopes permit
    join public.product_checkout_requests req on req.organization_id=permit.organization_id and req.request_id=permit.request_id
    where req.transaction_id=new.transaction_id and permit.organization_id=new.organization_id and permit.product_id::text=new.reference_id
  ) then raise exception 'paid_bag_requires_dedicated_checkout' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_paid_bag_receipt()
from public,anon,authenticated,service_role;
create trigger special_activity_guard_paid_bag_receipt before insert on public.transaction_items
for each row execute function public.special_activity_guard_paid_bag_receipt();

create function public.special_activity_staff_paid_bag_checkout(
 p_org uuid,p_activity uuid,p_location uuid,p_member uuid,p_actor text,p_request uuid,
 p_items jsonb,p_booking_receipt uuid,p_method text,p_received bigint
) returns uuid language plpgsql security definer set search_path='' as $$
declare r public.special_activity_free_bag_releases%rowtype; opts jsonb; sku uuid; receipt uuid; paid_version integer;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or p_request is null
    or not coalesce(public.is_operational_staff_id(p_actor),false)
    or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then
    raise exception 'paid_bag_invalid_scope' using errcode='23514';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('paid-bag-entry:'||p_org||':'||p_request,0));
  select * into r from public.special_activity_free_bag_releases
    where activity_id=p_activity and organization_id=p_org for share;
  if not found then raise exception 'paid_bag_release_closed' using errcode='23514'; end if;

  if r.kind='course' then
    select s.version into paid_version from public.special_activity_qualified_course_bag_orders s
      where s.organization_id=p_org and s.request_id=p_request and s.activity_id=p_activity
        and s.customer_id=p_member and s.configuration_snapshot->'courseBag'->>'productId'=p_items->0->>'productId';
  else
    select s.version into paid_version from public.special_activity_oil_bag_sales s
      where s.organization_id=p_org and s.request_id=p_request and s.activity_id=p_activity and s.customer_id=p_member;
  end if;
  if paid_version is null then
    select value into opts from jsonb_array_elements(public.special_activity_paid_bag_staff_options(p_org))
      where value->>'id'=p_activity::text;
    if not found then raise exception 'paid_bag_release_closed' using errcode='23514'; end if;
    sku:=(opts->>'productId')::uuid;
    insert into public.special_activity_paid_bag_checkout_scopes values(p_org,p_request,sku);
  end if;

  if r.kind='oil' and p_booking_receipt is null then
    receipt:=public.special_activity_stage_oil_bag_checkout(p_org,p_activity,coalesce(paid_version,r.version),
      p_location,p_member,p_actor,p_request,p_items,p_method,p_received);
  elsif r.kind='course' and p_booking_receipt is not null and jsonb_array_length(p_items)=1
    and (paid_version is not null or p_items->0->>'productId'=sku::text)
    and coalesce(p_items->0->>'quantity','') ~ '^[1-9][0-9]{0,2}$' then
    receipt:=public.special_activity_stage_course_bag_checkout(p_org,p_activity,coalesce(paid_version,r.version),
      p_location,p_member,p_actor,p_request,p_booking_receipt,(p_items->0->>'quantity')::int,p_method,p_received);
  else raise exception 'paid_bag_invalid_cart' using errcode='23514';
  end if;
  delete from public.special_activity_paid_bag_checkout_scopes where organization_id=p_org and request_id=p_request;
  return receipt;
end;
$$;
revoke all on function public.special_activity_staff_paid_bag_checkout(uuid,uuid,uuid,uuid,text,uuid,jsonb,uuid,text,bigint)
from public,anon,authenticated,service_role;
grant execute on function public.special_activity_staff_paid_bag_checkout(uuid,uuid,uuid,uuid,text,uuid,jsonb,uuid,text,bigint) to service_role;

-- Paid bags enter review before reversing money or inventory.
create function public.special_activity_guard_drawn_paid_bag_void()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.special_activity_oil_bag_sales s join public.special_activity_oil_bag_units u
    using(organization_id,request_id) where s.receipt_id=new.id)
    or exists(select from public.special_activity_qualified_course_bag_orders s
      join public.special_activity_qualified_course_bag_units u using(organization_id,request_id)
      where s.bag_receipt_id=new.id)
  then raise exception 'paid_bag_refund_requires_review' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_drawn_paid_bag_void()
from public,anon,authenticated,service_role;
create trigger special_activity_guard_drawn_paid_bag_void before update of status on public.transactions
for each row when(old.status='COMPLETED' and new.status='VOIDED')
execute function public.special_activity_guard_drawn_paid_bag_void();

create table public.special_activity_paid_bag_refund_reviews (
  organization_id uuid not null references public.organizations(id),
  receipt_id uuid primary key references public.transactions(id),
  requested_by text not null,
  reason text not null,
  requested_at timestamptz not null default clock_timestamp()
);
alter table public.special_activity_paid_bag_refund_reviews enable row level security;
revoke all on public.special_activity_paid_bag_refund_reviews from public,anon,authenticated,service_role;

create function public.special_activity_paid_bag_refund_status(p_org uuid,p_receipts uuid[])
returns table(receipt_id uuid,stage text) language sql stable security definer set search_path='' as $$
  select s.id,case when review.receipt_id is not null then 'review' else 'available' end
  from (select receipt_id id from public.special_activity_oil_bag_sales where organization_id=p_org and receipt_id=any(p_receipts)
    union all select bag_receipt_id from public.special_activity_qualified_course_bag_orders where organization_id=p_org and bag_receipt_id=any(p_receipts)) s
  left join public.special_activity_paid_bag_refund_reviews review on review.receipt_id=s.id and review.organization_id=p_org;
$$;
revoke all on function public.special_activity_paid_bag_refund_status(uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_paid_bag_refund_status(uuid,uuid[]) to service_role;

create function public.special_activity_request_paid_bag_refund_review(
 p_org uuid,p_receipt uuid,p_locations text[],p_actor text,p_reason text
) returns boolean language plpgsql security definer set search_path='' as $$
declare aid uuid; order_id uuid; oil boolean;
begin
  if not coalesce(public.is_operational_staff_id(p_actor),false) or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then return false; end if;
  select a.activity_id,a.request_id,true into aid,order_id,oil from public.special_activity_oil_bag_sales a
    where a.organization_id=p_org and a.receipt_id=p_receipt;
  if not found then
    select a.activity_id,a.request_id,false into aid,order_id,oil from public.special_activity_qualified_course_bag_orders a
      where a.organization_id=p_org and a.bag_receipt_id=p_receipt;
  end if;
  if aid is null then return false; end if;
  perform 1 from public.special_activity_designs where id=aid and organization_id=p_org for update;
  -- Lock awards before the receipt, matching award settlement order.
  perform d.id from public.special_activity_draw_records d where d.activity_id=aid
    and (exists(select from public.special_activity_oil_bag_units u where oil and u.id=d.id and u.organization_id=p_org and u.request_id=order_id)
      or exists(select from public.special_activity_qualified_course_bag_units u where not oil and u.id=d.id and u.organization_id=p_org and u.request_id=order_id))
    order by d.id for update;
  perform t.id from public.transactions t join public.locations l on l.id=t.location_id and l.organization_id=p_org
    where t.id=p_receipt and t.organization_id=p_org and t.status='COMPLETED' and t.voided_at is null
      and l.app_id=any(p_locations) for update of t;
  if not found then return false; end if;
  insert into public.special_activity_paid_bag_refund_reviews(organization_id,receipt_id,requested_by,reason)
    values(p_org,p_receipt,p_actor,btrim(p_reason)) on conflict do nothing;
  if oil then
    update public.special_activity_oil_bag_units set review_required=true where organization_id=p_org and request_id=order_id;
  end if;
  update public.special_activity_draw_records d set review_required=true where d.activity_id=aid
    and (exists(select from public.special_activity_oil_bag_units u where oil and u.id=d.id and u.organization_id=p_org and u.request_id=order_id)
      or exists(select from public.special_activity_qualified_course_bag_units u where not oil and u.id=d.id and u.organization_id=p_org and u.request_id=order_id));
  return true;
end;
$$;
revoke all on function public.special_activity_request_paid_bag_refund_review(uuid,uuid,text[],text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_request_paid_bag_refund_review(uuid,uuid,text[],text,text) to service_role;

create function public.special_activity_guard_paid_course_bag_draw_review()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.special_activity_qualified_course_bag_orders o
    join public.special_activity_paid_bag_refund_reviews r on r.receipt_id=o.bag_receipt_id and r.organization_id=o.organization_id
    where o.organization_id=new.organization_id and o.request_id=new.request_id)
  then raise exception 'paid_bag_refund_requires_review' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_paid_course_bag_draw_review() from public,anon,authenticated,service_role;
create trigger special_activity_guard_paid_course_bag_draw_review before update of drawn_at
on public.special_activity_qualified_course_bag_units for each row
when(old.drawn_at is null and new.drawn_at is not null)
execute function public.special_activity_guard_paid_course_bag_draw_review();

create or replace function public.special_activity_qualified_course_bag_package_amount(p_draw uuid,p_plan uuid)
returns bigint language sql stable set search_path='' as $$
  select (d.award_snapshot->>'amount')::bigint*plan.session_count
  from public.special_activity_qualified_course_bag_units unit
  join public.special_activity_qualified_course_bag_orders o using(organization_id,request_id)
  join public.special_activity_draw_records d on d.id=unit.id and d.activity_id=o.activity_id and d.member_id=o.customer_id::text
  join public.package_definitions plan on plan.id=p_plan and plan.organization_id=o.organization_id
  join public.services s on s.organization_id=plan.organization_id and (s.app_id=plan.included_services->0->>'serviceId' or s.id::text=plan.included_services->0->>'serviceId')
  where unit.id=p_draw and unit.drawn_at is not null and d.award_snapshot->>'type'='fixed_price'
    and not exists(select from public.services other where other.organization_id=s.organization_id and other.id<>s.id
      and (other.app_id=plan.included_services->0->>'serviceId' or other.id::text=plan.included_services->0->>'serviceId'))
    and s.is_active and s.currency='TWD' and plan.is_active and plan.currency='TWD'
    and jsonb_typeof(plan.included_services)='array' and jsonb_array_length(plan.included_services)=1
    and plan.included_services->0->>'sessionsPerRedemption'='1'
    and d.award_snapshot->'qualifiedCourseAppIds' ? s.app_id
    and (d.award_snapshot->>'amount')::bigint between 1 and s.price_minor
    and public.special_activity_qualified_course_bag_source_valid(p_draw,false);
$$;

create or replace function public.special_activity_course_bag_package_refresh_targets(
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
      and exists(select from public.services s where s.organization_id=p_org and s.is_active
        and (s.app_id=plan.included_services->0->>'serviceId' or s.id::text=plan.included_services->0->>'serviceId')
        and d.award_snapshot->'qualifiedCourseAppIds' ? s.app_id)
      and ((p_draw is not null and u.id=p_draw)
        or (p_draw is null and d.redeemed_at is null and not d.review_required))
      and not exists(select from public.special_activity_package_checkout_requests r
        where r.organization_id=p_org and r.request_id=p_request)
    order by o.booking_receipt_id limit 20
  ) candidates;
$$;

create function public.special_activity_paid_course_bag_has_receipt(p_org uuid,p_activity uuid,p_member uuid,p_request uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.special_activity_qualified_course_bag_orders o
   where o.organization_id=p_org and o.activity_id=p_activity and o.customer_id=p_member and o.request_id=p_request);
$$;
revoke all on function public.special_activity_paid_course_bag_has_receipt(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_paid_course_bag_has_receipt(uuid,uuid,uuid,uuid) to service_role;

create or replace function public.special_activity_free_bag_member_rights(p_org uuid,p_activity uuid,p_member uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with release as (
    select r.* from public.special_activity_free_bag_releases r
    join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=p_org and a.status='published'
      and a.qualification_activated_at is null
    where r.activity_id=p_activity and r.organization_id=p_org and r.enabled
      and public.customer_line_membership_is_current(p_org,p_member)
  ), units as (
    select u.id,s.receipt_id,s.version,u.expires_at,case
      when u.review_required or t.status='VOIDED' then 'review'
      when u.revoked_at is not null then 'revoked'
      when u.drawn_at is not null then 'drawn'
      when u.expires_at<=now() then 'expired'
      when t.status='COMPLETED' and t.voided_at is null then 'ready' else 'pending' end as state
    from release r
    join public.special_activity_oil_bag_sales s on r.kind='oil' and s.activity_id=r.activity_id and s.version=r.version
      and s.customer_id=p_member and s.organization_id=r.organization_id
    join public.special_activity_oil_bag_units u on u.organization_id=s.organization_id and u.request_id=s.request_id
    join public.transactions t on t.id=s.receipt_id and t.organization_id=r.organization_id
    union all
    select u.id,o.bag_receipt_id,o.version,o.expires_at,case
      when exists(select from public.special_activity_paid_bag_refund_reviews rvr where rvr.receipt_id=t.id and rvr.organization_id=o.organization_id) or b.status='VOIDED' or t.status='VOIDED' or t.voided_at is not null then 'review'
      when u.drawn_at is not null then 'drawn'
      when o.expires_at<=now() then 'expired'
      when t.status='COMPLETED' and t.voided_at is null then 'ready' else 'pending' end
    from release r
    join public.special_activity_qualified_course_bag_orders o on r.kind='course' and o.activity_id=r.activity_id and o.version=r.version
      and o.customer_id=p_member and o.organization_id=r.organization_id
    join public.special_activity_qualified_course_bag_units u on u.organization_id=o.organization_id and u.request_id=o.request_id
    join public.transactions t on t.id=o.bag_receipt_id and t.organization_id=r.organization_id
    left join public.special_activity_booking_evidence b on b.transaction_id=o.booking_receipt_id and b.organization_id=r.organization_id
  ), awards as (
    select d.id,d.prize_name,d.created_at,d.redeemed_at,d.expires_at,d.review_required or u.state='review' as review_required,
      d.award_snapshot as policy, (select count(*) from public.special_activity_award_uses x where x.draw_id=d.id) as used,
      oil.unit_limit as "oilPurchaseLimit",oil.units_used as "oilPurchasedQuantity",
      (select coalesce(jsonb_agg(to_jsonb(h)),'[]'::jsonb)
        from public.special_activity_award_receipt_history(p_org,p_activity,p_member) h where h.draw_id=d.id) as redemptions
    from units u join public.special_activity_draw_records d on d.id=u.id and d.activity_id=p_activity and d.member_id=p_member::text
    left join public.special_activity_oil_bag_awards oil on oil.draw_id=d.id
    order by d.created_at desc,d.id limit 100
  )
  select jsonb_build_object(
    'remaining',(select count(*) from units where state='ready'),
    'nextUnitId',(select id from units where state='ready' order by expires_at,id limit 1),
    'records',(select coalesce(jsonb_agg(to_jsonb(a)),'[]'::jsonb) from awards a))
  from release;
$$;

commit;
