begin;

create table public.special_activity_oil_cart_product_intents (
 organization_id uuid not null,
 bag_request_id uuid not null,
 request_id uuid not null,
 method text not null check(method in ('CASH','CARD','TRANSFER','OTHER')),
 quote jsonb not null,
 receipt_id uuid unique references public.transactions(id),
 primary key(organization_id,request_id),
 unique(organization_id,bag_request_id),
 foreign key(organization_id,bag_request_id) references public.special_activity_oil_cart_intents(organization_id,request_id)
);
alter table public.special_activity_oil_cart_product_intents enable row level security;
revoke all on public.special_activity_oil_cart_product_intents from public,anon,authenticated,service_role;

create function public.special_activity_oil_cart_orders(p_org uuid,p_member uuid,p_location uuid default null,p_activity uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(entry)), '[]'::jsonb)
 from (
  select b.request_id as "requestId",b.activity_id as "activityId",b.version,b.cart as items,b.method,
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
  left join public.special_activity_oil_cart_product_intents p on p.organization_id=b.organization_id and p.bag_request_id=b.request_id
  left join public.transactions pt on pt.organization_id=p.organization_id and pt.id=p.receipt_id
  where b.organization_id=p_org and b.member_id=p_member
   and (p_activity is null or b.activity_id=p_activity)
   and (p_location is null or b.location_id=p_location)
   and (p_location is not null or (p_activity is not null and b.receipt_id is not null and public.customer_line_membership_is_current(p_org,p_member)))
  order by b.created_at desc,b.request_id limit 100
 ) entry;
$$;
revoke all on function public.special_activity_oil_cart_orders(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_cart_orders(uuid,uuid,uuid,uuid) to service_role;

create function public.special_activity_oil_cart_product_payment(
 p_org uuid,p_location uuid,p_member uuid,p_actor text,p_bag_request uuid,p_request uuid,
 p_method text,p_received bigint,p_confirm boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 bag public.special_activity_oil_cart_intents%rowtype;
 intent public.special_activity_oil_cart_product_intents%rowtype;
 award uuid;
 current_quote jsonb;
 receipt uuid;
begin
 if p_request is null or p_confirm is null or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'oil_cart_payment_invalid'; end if;
 select * into bag from public.special_activity_oil_cart_intents where organization_id=p_org and request_id=p_bag_request
   and location_id=p_location and member_id=p_member and receipt_id is not null for update;
 if not found or p_request=p_bag_request then raise exception 'oil_cart_bag_payment_required'; end if;
 select * into intent from public.special_activity_oil_cart_product_intents
   where organization_id=p_org and bag_request_id=p_bag_request for update;
 if found then
  if intent.request_id<>p_request or intent.method<>p_method or (intent.quote->>'due')::bigint is distinct from p_received
   then raise exception 'oil_cart_original_payment_required'; end if;
  if intent.receipt_id is not null then return jsonb_build_object('state','completed','transactionId',intent.receipt_id); end if;
 elsif p_confirm then raise exception 'oil_cart_product_intent_required';
 end if;
 select id into award from public.special_activity_oil_bag_units where organization_id=p_org and request_id=p_bag_request;
 current_quote:=public.special_activity_oil_cart_quote(p_org,p_member,award,bag.cart,true);
 if (current_quote->>'due')::bigint is distinct from p_received or (intent.request_id is not null and current_quote is distinct from intent.quote)
 then raise exception 'oil_cart_amount_changed'; end if;
 if intent.request_id is null then
  insert into public.special_activity_oil_cart_product_intents(organization_id,bag_request_id,request_id,method,quote)
  values(p_org,p_bag_request,p_request,p_method,current_quote);
 end if;
 if not p_confirm then return jsonb_build_object('state','product_pending','quote',current_quote); end if;
 receipt:=public.special_activity_settle_oil_cart(p_org,p_location,p_member,p_actor,p_request,award,bag.cart,p_method,p_received);
 update public.special_activity_oil_cart_product_intents set receipt_id=receipt where organization_id=p_org and request_id=p_request;
 return jsonb_build_object('state','completed','transactionId',receipt);
end;
$$;
revoke execute on function public.special_activity_settle_oil_cart(uuid,uuid,uuid,text,uuid,uuid,jsonb,text,bigint) from service_role;
revoke all on function public.special_activity_oil_cart_product_payment(uuid,uuid,uuid,text,uuid,uuid,text,bigint,boolean) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_cart_product_payment(uuid,uuid,uuid,text,uuid,uuid,text,bigint,boolean) to service_role;

create function public.special_activity_oil_cart_guard_void()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (new.status='VOIDED' or new.voided_at is not null) and
    exists(select from public.special_activity_oil_cart_product_intents i where i.organization_id=old.organization_id and i.receipt_id=old.id)
 then raise exception 'oil_cart_requires_refund_review'; end if;
 return new;
end;
$$;
create trigger special_activity_oil_cart_guard_void before update of status,voided_at on public.transactions
 for each row execute function public.special_activity_oil_cart_guard_void();
revoke all on function public.special_activity_oil_cart_guard_void() from public,anon,authenticated,service_role;

commit;
