begin;
create function public.special_activity_oil_refund_staff_list(
 p_org uuid,p_activity uuid,p_locations text[],p_owner boolean,p_state text,p_search text,p_day date,p_offset integer
) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(result) order by result.requested_at desc,result.id),'[]'::jsonb)
 from (
  select r.id,r.amount,r.target,r.reason,r.explanation,r.state,r.requested_by,r.requested_at,r.review_note,
   r.method,r.evidence,r.completed_at,b.request_id,b.member_id,l.app_id as location_id,
   c.full_name as member_name,bt.transaction_number as bag_number,pt.transaction_number as product_number,
   t.transaction_number as original_number,t.completed_at as sale_date,
   paid.amount as received,paid.methods,greatest(0,paid.amount-refunded.amount) as remaining,
   u.drawn_at,p.receipt_id is not null as redeemed,d.prize_name,d.award_snapshot->>'amount' as discount,
   coalesce(items.lines,'[]'::jsonb) as items
  from public.special_activity_oil_refunds r
  join public.special_activity_oil_cart_intents b on b.organization_id=r.organization_id and b.request_id=r.bag_request_id
  join public.locations l on l.organization_id=b.organization_id and l.id=b.location_id
  join public.customers c on c.organization_id=b.organization_id and c.id=b.member_id
  join public.transactions t on t.organization_id=r.organization_id and t.id=r.original_receipt_id
  join public.transactions bt on bt.organization_id=b.organization_id and bt.id=b.receipt_id
  left join public.special_activity_oil_cart_product_intents p on p.organization_id=b.organization_id and p.bag_request_id=b.request_id
  left join public.transactions pt on pt.organization_id=p.organization_id and pt.id=p.receipt_id
  left join public.special_activity_oil_bag_units u on u.organization_id=b.organization_id and u.request_id=b.request_id
  left join public.special_activity_draw_records d on d.id=u.id
  cross join lateral (
   select coalesce(sum(amount_minor),0) as amount, coalesce(string_agg(distinct method::text,'、'),'') as methods
   from public.transaction_payments where organization_id=r.organization_id and transaction_id=r.original_receipt_id
  ) paid
  cross join lateral (
   select coalesce(sum(amount),0) as amount from public.special_activity_oil_refunds
   where organization_id=r.organization_id and original_receipt_id=r.original_receipt_id and state='completed'
  ) refunded
  cross join lateral (
   select jsonb_agg(jsonb_build_object('name',name_snapshot,'quantity',quantity) order by name_snapshot,quantity) as lines
   from public.transaction_items where organization_id=b.organization_id and transaction_id=p.receipt_id and type='PRODUCT'
  ) items
  where r.organization_id=p_org and b.activity_id=p_activity and (p_owner is true or l.app_id=any(p_locations))
    and (p_state is null or p_state=r.state)
    and (p_day is null or (r.requested_at at time zone 'Asia/Taipei')::date=p_day)
    and (p_search is null or strpos(lower(c.full_name),lower(p_search))>0
     or strpos(coalesce(bt.transaction_number,''),p_search)>0 or strpos(coalesce(pt.transaction_number,''),p_search)>0
     or strpos(r.id::text,p_search)>0 or strpos(b.request_id::text,p_search)>0)
  order by r.requested_at desc,r.id limit 25 offset greatest(0,p_offset)
 ) result;
$$;
revoke all on function public.special_activity_oil_refund_staff_list(uuid,uuid,text[],boolean,text,text,date,integer) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_refund_staff_list(uuid,uuid,text[],boolean,text,text,date,integer) to service_role;
commit;
