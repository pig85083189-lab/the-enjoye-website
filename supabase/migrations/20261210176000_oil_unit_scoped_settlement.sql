begin;
alter table public.special_activity_oil_cart_product_intents add column bag_ordinal integer not null default 1;
alter table public.special_activity_oil_refunds add column bag_ordinal integer not null default 1;
alter table public.special_activity_oil_cart_product_intents
 drop constraint special_activity_oil_cart_pro_organization_id_bag_request_i_key,
 add unique(organization_id,bag_request_id,bag_ordinal),
 add foreign key(organization_id,bag_request_id,bag_ordinal)
 references public.special_activity_oil_bag_units(organization_id,request_id,ordinal);
alter table public.special_activity_oil_refunds
 add foreign key(organization_id,bag_request_id,bag_ordinal)
 references public.special_activity_oil_bag_units(organization_id,request_id,ordinal);
drop index public.special_activity_oil_refunds_active;
create unique index special_activity_oil_refunds_active
 on public.special_activity_oil_refunds(organization_id,bag_request_id,bag_ordinal) where state in ('pending','approved','exception');

create or replace function public.special_activity_oil_cart_orders(p_org uuid,p_member uuid,p_location uuid default null,p_activity uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(entry)), '[]'::jsonb)
 from (
  select b.request_id as "requestId",b.activity_id as "activityId",b.version,b.bag_quantity as "bagQuantity",u.ordinal as "bagOrdinal",coalesce(p.checkout_cart,b.cart) as items,b.method,
   b.receipt_id as "bagReceiptId",t.transaction_number as "bagReceiptNumber",t.completed_at as "paidAt",
   u.id as "unitId",u.expires_at as "drawExpiresAt",d.prize_name as prize,d.award_snapshot as policy,
   d.expires_at as "awardExpiresAt",p.request_id as "productRequestId",p.method as "productMethod",
   p.quote,p.receipt_id as "productReceiptId",pt.transaction_number as "productReceiptNumber",pt.completed_at as "settledAt",
   case when r.receipt_id is not null or u.review_required or d.review_required or t.voided_at is not null or pt.voided_at is not null then 'review'
    when p.receipt_id is not null then 'completed'
    when b.receipt_id is null then 'bag_pending'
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
   and (p_activity is null or b.activity_id=p_activity)
   and (p_location is null or b.location_id=p_location)
   and (p_location is not null or (p_activity is not null and b.receipt_id is not null and public.customer_line_membership_is_current(p_org,p_member)))
  order by b.created_at desc,b.request_id limit 100
 ) entry;
$$;


create or replace function public.special_activity_oil_refund_orders(p_org uuid,p_member uuid,p_location uuid default null,p_activity uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(o || jsonb_build_object('refunds',(
   select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'amount',r.amount,'target',r.target,
     'state',r.state,'completedAt',r.completed_at) order by r.requested_at desc,r.id),'[]'::jsonb)
   from public.special_activity_oil_refunds r where r.organization_id=p_org and r.bag_request_id::text=o->>'requestId' and r.bag_ordinal=(o->>'bagOrdinal')::integer
 ))),'[]'::jsonb)
 from jsonb_array_elements(public.special_activity_oil_cart_orders(p_org,p_member,p_location,p_activity)) o;
$$;

create function public.special_activity_oil_cart_product_payment(
 p_org uuid,p_location uuid,p_member uuid,p_actor text,p_bag_request uuid,p_request uuid,
 p_method text,p_received bigint,p_confirm boolean,p_cart jsonb,p_unit uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 bag public.special_activity_oil_cart_intents%rowtype;
 intent public.special_activity_oil_cart_product_intents%rowtype;
 unit public.special_activity_oil_bag_units%rowtype;
 current_quote jsonb;
 checkout_items jsonb;
 receipt uuid;
begin
 if p_request is null or p_confirm is null or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'oil_cart_payment_invalid'; end if;
 select * into bag from public.special_activity_oil_cart_intents where organization_id=p_org and request_id=p_bag_request
   and location_id=p_location and member_id=p_member and receipt_id is not null for update;
 if not found or p_request=p_bag_request then raise exception 'oil_cart_bag_payment_required'; end if;
 if p_unit is null and bag.bag_quantity<>1 then raise exception 'oil_cart_unit_required'; end if;
 select * into unit from public.special_activity_oil_bag_units
 where organization_id=p_org and request_id=p_bag_request
   and (id=p_unit or (p_unit is null and ordinal=1)) for update;
 if not found then raise exception 'oil_cart_unit_unavailable'; end if;
 select * into intent from public.special_activity_oil_cart_product_intents
   where organization_id=p_org and bag_request_id=p_bag_request and bag_ordinal=unit.ordinal for update;
 if found then
  if intent.request_id<>p_request or intent.method<>p_method or (intent.quote->>'due')::bigint is distinct from p_received
   then raise exception 'oil_cart_original_payment_required'; end if;
  if p_cart is not null and p_cart is distinct from coalesce(intent.checkout_cart,bag.cart) then
   raise exception 'oil_cart_original_payment_required'; end if;
  if intent.receipt_id is not null then return jsonb_build_object('state','completed','transactionId',intent.receipt_id); end if;
 elsif p_confirm then raise exception 'oil_cart_product_intent_required';
 end if;
 checkout_items:=coalesce(intent.checkout_cart,p_cart,bag.cart);
 current_quote:=public.special_activity_oil_cart_quote(p_org,p_member,unit.id,checkout_items,true);
 if p_cart is not null and (current_quote->>'otherSubtotal')::bigint is distinct from 0 then
  raise exception 'oil_cart_product_not_in_award_snapshot'; end if;
 if (current_quote->>'due')::bigint is distinct from p_received or (intent.request_id is not null and current_quote is distinct from intent.quote)
 then raise exception 'oil_cart_amount_changed'; end if;
 if intent.request_id is null then
  insert into public.special_activity_oil_cart_product_intents(organization_id,bag_request_id,request_id,method,quote,checkout_cart,bag_ordinal)
  values(p_org,p_bag_request,p_request,p_method,current_quote,checkout_items,unit.ordinal);
 end if;
 if not p_confirm then return jsonb_build_object('state','product_pending','quote',current_quote); end if;
 receipt:=public.special_activity_settle_oil_cart(p_org,p_location,p_member,p_actor,p_request,unit.id,checkout_items,p_method,p_received);
 update public.special_activity_oil_cart_product_intents set receipt_id=receipt where organization_id=p_org and request_id=p_request;
 return jsonb_build_object('state','completed','transactionId',receipt);
end;
$$;


create function public.special_activity_oil_refund_action(
 p_org uuid,p_location uuid,p_member uuid,p_bag uuid,p_actor text,p_action text,
 p_refund uuid,p_target text,p_amount bigint,p_reason text,p_note text,p_method text,p_evidence text,p_unit uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 bag public.special_activity_oil_cart_intents%rowtype;
 product public.special_activity_oil_cart_product_intents%rowtype;
 unit public.special_activity_oil_bag_units%rowtype;
 entry public.special_activity_oil_refunds%rowtype;
 receipt uuid;
 collected bigint;
 refunded bigint;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false)
 or coalesce(p_action,'') not in ('request','approve','reject','complete','exception')
 or coalesce(length(btrim(p_note)),0) not between 1 and 500 then raise exception 'oil_refund_invalid'; end if;

 select * into bag from public.special_activity_oil_cart_intents where organization_id=p_org and request_id=p_bag
 and location_id=p_location and member_id=p_member and receipt_id is not null for update;
 if not found then raise exception 'oil_refund_receipt_required'; end if;
 perform 1 from public.special_activity_designs where id=bag.activity_id for update;
 if p_unit is null and bag.bag_quantity<>1 then raise exception 'oil_refund_unit_required'; end if;
 select * into unit from public.special_activity_oil_bag_units
 where organization_id=p_org and request_id=p_bag
 and (id=p_unit or (p_unit is null and ordinal=1)) for update;
 if not found then raise exception 'oil_refund_unit_unavailable'; end if;
 perform 1 from public.special_activity_draw_records where id=unit.id for update;
 select * into product from public.special_activity_oil_cart_product_intents where organization_id=p_org and bag_request_id=p_bag and bag_ordinal=unit.ordinal;
 if product.request_id is not null and product.receipt_id is null then raise exception 'oil_refund_payment_unresolved'; end if;

 if p_action='request' then
  if coalesce(p_target,'') not in ('bag','product') or coalesce(p_reason,'') not in ('ordinary','operator_error','legal_exception')
   or coalesce(p_amount,0)<=0 or unit.review_required or unit.revoked_at is not null then raise exception 'oil_refund_request_unavailable'; end if;
  if bag.bag_quantity>1 and (p_target<>'bag' or p_reason<>'ordinary' or p_amount<>500
    or unit.drawn_at is not null or product.request_id is not null)
   then raise exception 'oil_refund_batch_policy_unsupported'; end if;
  if p_reason='ordinary' and (unit.drawn_at is not null or product.receipt_id is not null)
   then raise exception 'oil_refund_exception_required'; end if;
  receipt:=case when p_target='bag' then bag.receipt_id else product.receipt_id end;
 else
  select * into entry from public.special_activity_oil_refunds where organization_id=p_org and bag_request_id=p_bag and bag_ordinal=unit.ordinal and id=p_refund for update;
  if not found then raise exception 'oil_refund_not_found'; end if;
  if p_action='complete' and entry.state='completed' then
   if (entry.amount,entry.method,entry.evidence) is distinct from (p_amount,p_method,btrim(p_evidence))
    then raise exception 'oil_refund_confirmation_changed'; end if;
   return jsonb_build_object('id',entry.id,'state',entry.state);
  end if;
  if not ((p_action in ('approve','reject') and entry.state='pending')
   or (p_action='complete' and entry.state in ('approved','exception'))
   or (p_action='exception' and entry.state='approved')) then raise exception 'oil_refund_transition_invalid'; end if;
  receipt:=entry.original_receipt_id;
 end if;

 perform 1 from public.transactions where id=receipt and organization_id=p_org and customer_id=p_member
  and location_id=p_location and status='COMPLETED' and voided_at is null for update;
 if not found then raise exception 'oil_refund_receipt_required'; end if;
 select coalesce(sum(amount_minor),0) into collected from public.transaction_payments
  where organization_id=p_org and transaction_id=receipt;
 select coalesce(sum(amount),0) into refunded from public.special_activity_oil_refunds
  where organization_id=p_org and original_receipt_id=receipt and state='completed';

 if p_action='request' then
  if p_amount>collected-refunded then raise exception 'oil_refund_exceeds_receipt'; end if;
  insert into public.special_activity_oil_refunds(organization_id,bag_request_id,target,original_receipt_id,amount,reason,explanation,requested_by,bag_ordinal)
   values(p_org,p_bag,p_target,receipt,p_amount,p_reason,btrim(p_note),p_actor,unit.ordinal) returning * into entry;
  update public.special_activity_oil_bag_units set review_required=true where id=unit.id;
  update public.special_activity_draw_records set review_required=true where id=unit.id;
 elsif p_action in ('approve','reject','exception') then
  update public.special_activity_oil_refunds set
   state=case p_action when 'approve' then 'approved' when 'reject' then 'rejected' else 'exception' end,
   approved_by=case when p_action='approve' then p_actor else approved_by end,
   approved_at=case when p_action='approve' then clock_timestamp() else approved_at end,
   review_note=btrim(p_note) where id=p_refund returning * into entry;
  if p_action='reject' then
   update public.special_activity_oil_bag_units set review_required=false where id=unit.id;
   update public.special_activity_draw_records set review_required=false where id=unit.id;
  end if;
 else
  if p_amount is distinct from entry.amount or p_amount>collected-refunded
   or coalesce(p_method,'') not in ('CASH','CARD','TRANSFER','OTHER')
   or coalesce(length(btrim(p_evidence)),0) not between 1 and 200 then raise exception 'oil_refund_completion_invalid'; end if;
  update public.special_activity_oil_refunds set state='completed',completed_by=p_actor,completed_at=clock_timestamp(),
   method=p_method,evidence=btrim(p_evidence) where id=p_refund returning * into entry;
  update public.special_activity_oil_bag_units
   set review_required=drawn_at is not null,
       revoked_at=case when drawn_at is null then coalesce(revoked_at,clock_timestamp()) else revoked_at end
   where id=unit.id;
  update public.special_activity_draw_records set review_required=true where id=unit.id;
 end if;
 return jsonb_build_object('id',entry.id,'state',entry.state);
end;
$$;

revoke all on function public.special_activity_oil_cart_product_payment(uuid,uuid,uuid,text,uuid,uuid,text,bigint,boolean,jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.special_activity_oil_refund_action(uuid,uuid,uuid,uuid,text,text,uuid,text,bigint,text,text,text,text,uuid) from public,anon,authenticated,service_role;

create or replace function public.special_activity_oil_cart_product_payment(
 p_org uuid,p_location uuid,p_member uuid,p_actor text,p_bag_request uuid,p_request uuid,
 p_method text,p_received bigint,p_confirm boolean,p_cart jsonb
) returns jsonb language sql security definer set search_path='' as $$
 select public.special_activity_oil_cart_product_payment(
  p_org,p_location,p_member,p_actor,p_bag_request,p_request,p_method,p_received,p_confirm,p_cart,null::uuid);
$$;
create or replace function public.special_activity_oil_refund_action(
 p_org uuid,p_location uuid,p_member uuid,p_bag uuid,p_actor text,p_action text,
 p_refund uuid,p_target text,p_amount bigint,p_reason text,p_note text,p_method text,p_evidence text
) returns jsonb language sql security definer set search_path='' as $$
 select public.special_activity_oil_refund_action(
  p_org,p_location,p_member,p_bag,p_actor,p_action,p_refund,p_target,p_amount,p_reason,p_note,p_method,p_evidence,null::uuid);
$$;
commit;
