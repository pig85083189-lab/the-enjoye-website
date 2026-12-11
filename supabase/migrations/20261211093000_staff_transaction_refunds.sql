begin;

-- Read refund status attached to one verified Finance receipt. The caller is
-- the authenticated Booking staff server; Finance independently checks its
-- active staff mirror and intersects both branch assignments.
create function public.staff_transaction_refunds(
  p_org uuid, p_actor text, p_role text, p_locations text[],
  p_receipt uuid, p_member uuid
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare
  staff_id text;
  authorized_receipt_id uuid;
  result jsonb;
begin
  if p_role is null or p_role not in ('OWNER','MANAGER') or
     p_actor is null or p_receipt is null or p_member is null then
    raise exception 'refund history forbidden' using errcode='42501';
  end if;
  select m.id into staff_id
    from public.staff_auth_memberships m
    join public.organizations o on o.app_id=m.organization_id
    where o.id=p_org and m.user_id=p_actor and m.role=p_role and m.is_active;
  if staff_id is null then
    raise exception 'refund history forbidden' using errcode='42501';
  end if;

  select t.id into authorized_receipt_id
    from public.transactions t
    join public.locations l on l.id=t.location_id and l.organization_id=t.organization_id
    join public.customers c on c.id=t.customer_id and c.organization_id=t.organization_id
    where t.organization_id=p_org and t.id=p_receipt and t.customer_id=p_member
      and (p_role='OWNER' or (
        l.app_id=any(coalesce(p_locations,array[]::text[])) and exists(
          select 1 from public.staff_auth_membership_locations a
          where a.membership_id=staff_id and a.location_id=l.app_id
        )
      ));
  if authorized_receipt_id is null then
    raise exception 'refund history forbidden' using errcode='42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(events) order by events."recordedAt" desc nulls last, events.source, events."bagOrdinal"), '[]'::jsonb)
    into result
    from (
      select 'oil'::text source, r.state status, r.amount,
        coalesce(r.completed_at,r.requested_at) "recordedAt", r.bag_ordinal "bagOrdinal"
      from public.special_activity_oil_refunds r
      where r.organization_id=p_org and r.original_receipt_id=authorized_receipt_id
      union all
      select 'course', r.stage, null::bigint, r.created_at, null::integer
      from public.course_bag_retail_refund_intents r where r.transaction_id=authorized_receipt_id
      union all
      select 'package', r.stage, null::bigint, coalesce(r.confirmed_at,r.requested_at), null::integer
      from public.package_purchase_refunds r where r.receipt_id=authorized_receipt_id
      union all
      select 'top_up', 'recorded', null::bigint, r.recorded_at, null::integer
      from public.special_activity_top_up_bag_refunds r where r.receipt_id=authorized_receipt_id
    ) events;
  return result;
end;
$function$;

revoke all on function public.staff_transaction_refunds(uuid,text,text,text[],uuid,uuid)
from public, anon, authenticated;
grant execute on function public.staff_transaction_refunds(uuid,text,text,text[],uuid,uuid)
to service_role;
commit;
