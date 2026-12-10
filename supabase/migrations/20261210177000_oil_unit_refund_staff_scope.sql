begin;
create or replace function public.special_activity_oil_refund_staff_list(
 p_org uuid,p_activity uuid,p_locations text[],p_owner boolean,p_state text,p_search text,p_day date,p_offset integer
) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(result) order by result.requested_at desc,result.id),'[]'::jsonb)
 from (
  select r.id,r.amount,r.target,r.reason,r.explanation,r.state,r.requested_by,r.requested_at,r.review_note,
   r.method,r.evidence,r.completed_at,b.request_id,r.bag_ordinal,u.id as unit_id,b.member_id,l.app_id as location_id,
   c.full_name as member_name,bt.transaction_number as bag_number,pt.transaction_number as product_number,
   t.transaction_number as original_number,t.completed_at as sale_date,
   paid.amount as received,paid.methods,case when r.target='bag' and b.bag_quantity>1 then
     case when r.state='completed' then 0 else least(500,greatest(0,paid.amount-refunded.amount)) end
    else greatest(0,paid.amount-refunded.amount) end as remaining,
   u.drawn_at,p.receipt_id is not null as redeemed,d.prize_name,d.award_snapshot->>'amount' as discount,
   coalesce(items.lines,'[]'::jsonb) as items
  from public.special_activity_oil_refunds r
  join public.special_activity_oil_cart_intents b on b.organization_id=r.organization_id and b.request_id=r.bag_request_id
  join public.locations l on l.organization_id=b.organization_id and l.id=b.location_id
  join public.customers c on c.organization_id=b.organization_id and c.id=b.member_id
  join public.transactions t on t.organization_id=r.organization_id and t.id=r.original_receipt_id
  join public.transactions bt on bt.organization_id=b.organization_id and bt.id=b.receipt_id
  left join public.special_activity_oil_cart_product_intents p on p.organization_id=b.organization_id and p.bag_request_id=b.request_id and p.bag_ordinal=r.bag_ordinal
  left join public.transactions pt on pt.organization_id=p.organization_id and pt.id=p.receipt_id
  left join public.special_activity_oil_bag_units u on u.organization_id=b.organization_id and u.request_id=b.request_id and u.ordinal=r.bag_ordinal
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
-- A legacy receipt-level refund review must never freeze all units of a batch.
create function public.special_activity_oil_guard_batch_refund_review()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.special_activity_oil_cart_intents i
   where i.organization_id=new.organization_id and i.receipt_id=new.receipt_id and i.bag_quantity>1)
 then raise exception 'oil_refund_unit_required'; end if;
 return new;
end;
$$;
create trigger special_activity_oil_guard_batch_refund_review before insert on public.special_activity_paid_bag_refund_reviews
 for each row execute function public.special_activity_oil_guard_batch_refund_review();
revoke all on function public.special_activity_oil_guard_batch_refund_review() from public,anon,authenticated,service_role;

grant execute on function public.special_activity_oil_cart_batch_payment(uuid,uuid,uuid,uuid,text,uuid,integer,text,boolean,bigint) to service_role;
grant execute on function public.special_activity_oil_cart_product_payment(uuid,uuid,uuid,text,uuid,uuid,text,bigint,boolean,jsonb,uuid) to service_role;
grant execute on function public.special_activity_oil_refund_action(uuid,uuid,uuid,uuid,text,text,uuid,text,bigint,text,text,text,text,uuid) to service_role;
commit;
