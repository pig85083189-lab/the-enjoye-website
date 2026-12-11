begin;

create function public.member_oil_history_page(
  p_org uuid, p_member uuid, p_activity uuid,
  p_offset integer, p_page_size integer,
  p_from timestamptz default null, p_to timestamptz default null,
  p_state text default null
)
returns jsonb
language sql stable security definer set search_path = ''
as $function$
with member_access as materialized (
  select public.customer_line_membership_is_current(p_org,p_member) as allowed
), receipts as (
  select b.request_id as "requestId",b.created_at as "orderedAt",b.activity_id as "activityId",b.version,b.bag_quantity as "bagQuantity",u.ordinal as "bagOrdinal",coalesce(p.checkout_cart,b.cart) as items,b.method,
   b.receipt_id as "bagReceiptId",t.transaction_number as "bagReceiptNumber",t.completed_at as "paidAt",
   u.id as "unitId",u.expires_at as "drawExpiresAt",d.prize_name as prize,d.award_snapshot as policy,
   d.expires_at as "awardExpiresAt",p.request_id as "productRequestId",p.method as "productMethod",
   p.quote,p.receipt_id as "productReceiptId",pt.transaction_number as "productReceiptNumber",pt.completed_at as "settledAt",
   case when exists (
     select 1 from public.special_activity_oil_refunds refund
     where refund.organization_id=b.organization_id and refund.bag_request_id=b.request_id
       and refund.bag_ordinal=u.ordinal and refund.state='completed'
   ) then 'refunded'
    when exists (
     select 1 from public.special_activity_oil_refunds refund
     where refund.organization_id=b.organization_id and refund.bag_request_id=b.request_id
       and refund.bag_ordinal=u.ordinal and refund.state in ('pending','approved','exception')
   ) then 'review'
    when r.receipt_id is not null or u.review_required or d.review_required or t.voided_at is not null or pt.voided_at is not null then 'review'
    when p.receipt_id is not null then 'completed'
    when p.request_id is not null then 'product_pending'
    when u.revoked_at is not null or (d.id is null and u.expires_at<=now()) or d.expires_at<=now() then 'expired'
    when d.id is null then 'awaiting_draw'
    else 'awaiting_product' end as state
  from public.special_activity_oil_cart_intents b
  left join public.transactions t on t.organization_id=b.organization_id and t.id=b.receipt_id
  left join public.special_activity_oil_bag_units u on u.organization_id=b.organization_id and u.request_id=b.request_id
  left join public.special_activity_draw_records d on d.id=u.id
  left join public.special_activity_paid_bag_refund_reviews r on r.organization_id=b.organization_id and r.receipt_id=b.receipt_id
  left join public.special_activity_oil_cart_product_intents p on p.organization_id=b.organization_id and p.bag_request_id=b.request_id and p.bag_ordinal=u.ordinal
  left join public.transactions pt on pt.organization_id=p.organization_id and pt.id=p.receipt_id
  where b.organization_id=p_org and b.member_id=p_member
   and b.activity_id=p_activity and b.receipt_id is not null
   and (select allowed from member_access)
), page as materialized (
  select *
  from receipts
  where (p_from is null or "paidAt" >= p_from)
    and (p_to is null or "paidAt" < p_to)
    and (p_state is null or state = p_state)
  order by "orderedAt" desc, "requestId", "bagOrdinal" nulls first
  offset greatest(0,least(coalesce(p_offset,0),200000))
  limit greatest(1,least(coalesce(p_page_size,20),50))+1
)
select coalesce(jsonb_agg(
  (to_jsonb(page)-'orderedAt'-'bagReceiptId'-'productReceiptId'-'productRequestId'-'method'-'productMethod')
  || jsonb_build_object('refunds',(
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',r.id,'amount',r.amount,'target',r.target,'state',r.state,'completedAt',r.completed_at
    ) order by r.requested_at desc,r.id),'[]'::jsonb)
    from public.special_activity_oil_refunds r
    where r.organization_id=p_org and r.bag_request_id=page."requestId"
      and r.bag_ordinal=page."bagOrdinal"
  )) order by "orderedAt" desc, "requestId", "bagOrdinal" nulls first
),'[]'::jsonb) from page;
$function$;

revoke all on function public.member_oil_history_page(uuid,uuid,uuid,integer,integer,timestamptz,timestamptz,text)
from public, anon, authenticated;
grant execute on function public.member_oil_history_page(uuid,uuid,uuid,integer,integer,timestamptz,timestamptz,text)
to service_role;

commit;


