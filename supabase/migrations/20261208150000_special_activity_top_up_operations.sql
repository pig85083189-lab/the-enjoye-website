begin;

-- No release rows are created by this migration. Only the database owner
-- may admit an activity after the staged transaction tests pass.
create table public.special_activity_current_top_up_releases (
  activity_id uuid primary key,
  version integer not null,
  organization_id uuid not null references public.organizations(id),
  enabled boolean not null default false,
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version)
);
alter table public.special_activity_current_top_up_releases enable row level security;
revoke all on public.special_activity_current_top_up_releases from public,anon,authenticated,service_role;

create function public.special_activity_top_up_order_response(o public.special_activity_current_top_up_orders)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',o.id,'activityId',o.activity_id,'version',o.version,'tier',o.tier->>'name',
   'state',o.state,'planned',o.planned,'bagPrice',500,'rate',o.percent_paid,'principal',o.principal_due,
   'bagReceipt',o.bag_receipt,'principalReceipt',o.principal_receipt,
   'expiresAt',o.expires_at,'unknown',o.unknown_stage,
   'prize',o.pool->(o.prize_slot-1)->>'name')
$$;

create function public.special_activity_top_up_staff_offer(
 p_org uuid,p_member uuid,p_location uuid,p_planned bigint,p_order uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; offers jsonb;
begin
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return null; end if;
 select c.* into o from public.special_activity_current_top_up_orders c
  join public.special_activity_current_top_up_releases r on r.activity_id=c.activity_id and r.organization_id=c.organization_id
  where c.organization_id=p_org and c.customer_id=p_member and c.location_id=p_location
    and (case when p_order is not null then c.id=p_order else c.state in ('pending_bag','bag_paid','drawn','review') end)
  order by (c.state='review') desc,c.id limit 1;
 if found then return jsonb_build_object('order',public.special_activity_top_up_order_response(o)); end if;
 if p_order is not null then return null; end if;
 if p_planned is null or p_planned not between 1 and 100000000 then return null; end if;
 select jsonb_agg(jsonb_build_object('activityId',r.activity_id,'version',r.version,'title',a.title,'tier',tier->>'name','bagPrice',500))
 into offers from public.special_activity_current_top_up_releases r
 join public.special_activity_designs a on a.id=r.activity_id and a.organization_id=r.organization_id
 join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
 cross join lateral jsonb_array_elements(case when jsonb_typeof(v.configuration->'topUpTiers')='array'
   then v.configuration->'topUpTiers' else '[]'::jsonb end) tier
 where r.organization_id=p_org and r.enabled and a.status='published'
  and a.qualification_activated_at is null and v.configuration->>'checkoutActive'='false'
  and v.version=(select max(x.version) from public.special_activity_qualification_versions x where x.activity_id=a.id)
  and public.special_activity_valid_top_up_tiers(p_org,a.id,v.configuration->'topUpTiers')
  and tier->>'price'='500'
  and public.special_activity_top_up_matches(jsonb_build_object('amountMode','range',
    'value',tier->'minimum','maximum',tier->'maximum'),p_planned);
 if jsonb_array_length(offers)=1 then return jsonb_build_object('offer',offers->0); end if;
 return null;
end;
$$;

create function public.special_activity_top_up_staff_action(
 p_org uuid,p_member uuid,p_location uuid,p_actor text,p_action text,p_order uuid,
 p_activity uuid default null,p_version integer default null,p_planned bigint default null,
 p_method text default null,p_amount bigint default null,p_reason text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype; offer jsonb;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false)
   or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'top_up_scope_required' using errcode='42501'; end if;
 if p_action='open' then
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
     'current-top-up-member:'||p_org||':'||p_member,0));
 end if;
 select * into o from public.special_activity_current_top_up_orders where id=p_order
   and organization_id=p_org and customer_id=p_member and location_id=p_location;
 if p_action='open' then
   if not found then
     if exists(select 1 from public.special_activity_current_top_up_orders
       where organization_id=p_org and customer_id=p_member
         and state in ('pending_bag','bag_paid','drawn','review'))
     then raise exception 'top_up_existing_order'; end if;
     perform 1 from public.special_activity_current_top_up_releases where activity_id=p_activity
       and organization_id=p_org and version=p_version and enabled for share;
     if not found then raise exception 'top_up_release_closed'; end if;
     offer:=public.special_activity_top_up_staff_offer(p_org,p_member,p_location,p_planned);
     if offer->'offer'->>'activityId' is distinct from p_activity::text
       or offer->'offer'->>'version' is distinct from p_version::text then raise exception 'top_up_release_closed'; end if;
   end if;
   perform public.special_activity_current_top_up_open(p_order,p_org,p_activity,p_version,p_member,p_location,p_actor,p_planned);
 else
   if not found or not exists(select 1 from public.special_activity_current_top_up_releases r
       where r.activity_id=o.activity_id and r.organization_id=p_org)
   then raise exception 'top_up_scope_required' using errcode='42501'; end if;
   case p_action
    when 'bag' then
      if o.bag_receipt is null and o.unknown_stage is distinct from 'bag'
      then raise exception 'top_up_collection_not_reserved'; end if;
      perform public.special_activity_current_top_up_bag_paid(p_order,p_org,p_actor,p_method,p_amount);
    when 'principal' then
      if o.principal_receipt is null and o.unknown_stage is distinct from 'principal'
      then raise exception 'top_up_collection_not_reserved'; end if;
      perform public.special_activity_current_top_up_settle(p_order,p_org,p_actor,p_method,p_amount);
    when 'unknown-bag','unknown-principal' then
      if p_action='unknown-bag' and o.unknown_stage is null and (
        o.expires_at<=clock_timestamp() or not exists(
          select 1 from public.products p where p.id::text=o.tier->>'productId'
            and p.organization_id=p_org and p.is_active and not p.tracks_inventory
            and p.currency='TWD' and p.price_minor=500
        ) or (select count(*) from public.special_activity_current_top_up_orders c
          where c.pool_id=o.pool_id and c.customer_id=o.customer_id and c.bag_receipt is not null
        ) >= (o.tier->>'perMember')::bigint
      ) then raise exception 'top_up_collection_unavailable'; end if;
      if not coalesce(public.special_activity_current_top_up_mark_unknown(p_order,p_org,p_actor,
        case when p_action='unknown-bag' then 'bag' else 'principal' end),false)
      then raise exception 'top_up_collection_unavailable'; end if;
    when 'review' then perform public.special_activity_current_top_up_request_cancel(p_order,p_org,p_actor,p_reason);
    else raise exception 'top_up_action_invalid';
   end case;
 end if;
 select * into strict o from public.special_activity_current_top_up_orders where id=p_order;
 return public.special_activity_top_up_order_response(o);
end;
$$;

create function public.special_activity_top_up_member_order(p_org uuid,p_member uuid,p_activity uuid,p_order uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype;
begin
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return null; end if;
 select c.* into o from public.special_activity_current_top_up_orders c join public.special_activity_current_top_up_releases r
    on r.activity_id=c.activity_id and r.organization_id=c.organization_id
   where c.organization_id=p_org and c.customer_id=p_member and c.activity_id=p_activity
     and (p_order is null or c.id=p_order)
     and c.bag_receipt is not null and c.state<>'cancelled'
   order by (c.state in ('bag_paid','drawn','review')) desc, c.settled_at desc nulls last,c.id limit 1;
 if not found then return null; end if;
 if p_order is not null then
   perform public.special_activity_current_top_up_draw(o.id,p_org,p_member);
   select * into strict o from public.special_activity_current_top_up_orders where id=o.id;
 end if;
 return public.special_activity_top_up_order_response(o);
end;
$$;

revoke all on function public.special_activity_top_up_order_response(public.special_activity_current_top_up_orders),
  public.special_activity_top_up_staff_offer(uuid,uuid,uuid,bigint,uuid),
  public.special_activity_top_up_staff_action(uuid,uuid,uuid,text,text,uuid,uuid,integer,bigint,text,bigint,text),
  public.special_activity_top_up_member_order(uuid,uuid,uuid,uuid)
from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_staff_offer(uuid,uuid,uuid,bigint,uuid),
  public.special_activity_top_up_staff_action(uuid,uuid,uuid,text,text,uuid,uuid,integer,bigint,text,bigint,text),
  public.special_activity_top_up_member_order(uuid,uuid,uuid,uuid) to service_role;
commit;
