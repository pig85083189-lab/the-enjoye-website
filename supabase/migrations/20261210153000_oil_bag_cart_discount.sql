begin;

-- A cart discount is explicit in a frozen paid sale. Existing per-product oil
-- awards retain their original quantity and usage terms.
create function public.special_activity_oil_cart_quote(
  p_org uuid,p_member uuid,p_award uuid,p_items jsonb,p_lock boolean default false
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 benefit public.special_activity_draw_records%rowtype;
 sale public.special_activity_oil_bag_sales%rowtype;
 quoted jsonb;
 eligible bigint;
 other_total bigint;
 savings bigint;
begin
 if p_org is null or p_member is null or p_award is null or jsonb_typeof(p_items) is distinct from 'array'
 then raise exception 'oil_cart_invalid'; end if;
 if jsonb_array_length(p_items) not between 1 and 30 or exists(
   select from jsonb_array_elements(p_items) t(item) where jsonb_typeof(item) is distinct from 'object'
     or item-'productId'-'quantity'<>'{}' or coalesce(item->>'productId','') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
     or jsonb_typeof(item->'quantity') is distinct from 'number' or coalesce(item->>'quantity','') !~ '^[1-9][0-9]{0,2}$'
 ) or (select count(distinct item->>'productId') from jsonb_array_elements(p_items) t(item))<>jsonb_array_length(p_items)
 then raise exception 'oil_cart_invalid'; end if;
 if not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'oil_cart_member_unverified'; end if;
 if p_lock then
   perform p.id from public.products p join jsonb_array_elements(p_items) t(item) on p.id::text=t.item->>'productId'
    where p.organization_id=p_org order by p.id for update of p;
   perform d.id from public.special_activity_draw_records d where d.id=p_award for update;
 end if;
 select d.* into benefit from public.special_activity_draw_records d
   where d.id=p_award and d.member_id=p_member::text;
 select s.* into sale from public.special_activity_oil_bag_awards a
   join public.special_activity_oil_bag_units u on u.id=a.unit_id join public.special_activity_oil_bag_sales s using(organization_id,request_id)
   where a.draw_id=p_award and s.organization_id=p_org and s.customer_id=p_member
   and s.configuration->'oilCart'='true'::jsonb;
 if not found or benefit.id is null or benefit.activity_id<>sale.activity_id
   or benefit.redeemed_at is not null or benefit.review_required
   or (benefit.expires_at is not null and benefit.expires_at<=clock_timestamp())
   or benefit.award_snapshot->>'type' is distinct from 'percent_coupon'
   or benefit.award_snapshot->>'uses' is distinct from '1'
   or benefit.award_snapshot->>'amount' not in ('20','25','30','40')
   or exists(select from public.special_activity_award_uses u where u.draw_id=p_award)
   or not public.special_activity_oil_bag_retail_source_valid(p_award,p_lock)
 then raise exception 'oil_cart_award_unavailable'; end if;
 with lines as (
  select t.ord,p.id,p.name,p.price_minor,(t.item->>'quantity')::int quantity,
   p.id::text<>sale.configuration->'oilBag'->>'productId'
    and p.category='精油'
    and sale.configuration->'oilBag'->'eligibleProducts' ? p.id::text
    and exists(select from jsonb_array_elements(benefit.award_snapshot->'items') i where i->>'kind'='product' and i->>'id'=p.id::text) eligible
  from jsonb_array_elements(p_items) with ordinality t(item,ord)
  join public.products p on p.id::text=t.item->>'productId' and p.organization_id=p_org and p.is_active and p.currency='TWD' and p.price_minor>0
  where p.id::text<>sale.configuration->'oilBag'->>'productId'
    and not exists(select from public.special_activity_free_bag_releases r join public.special_activity_qualification_versions v
      on v.activity_id=r.activity_id and v.version=r.version where r.organization_id=p_org
      and coalesce(v.configuration->'oilBag'->>'productId',v.configuration->'courseBag'->>'productId')=p.id::text)
 ), amounts as (
   select *, price_minor*quantity subtotal,
     case when lines.eligible then public.special_activity_award_saving('percent_coupon',(benefit.award_snapshot->>'amount')::int,price_minor,'product')*quantity else 0 end saving
   from lines
 )
 select jsonb_agg(jsonb_build_object('productId',id,'name',name,'ordinal',ord,'unitPrice',price_minor,'quantity',quantity,
          'eligible',coalesce(amounts.eligible,false),'subtotal',subtotal,'saving',saving) order by ord),
        coalesce(sum(subtotal) filter(where amounts.eligible),0),coalesce(sum(subtotal) filter(where amounts.eligible is not true),0),coalesce(sum(saving),0)
 into quoted,eligible,other_total,savings from amounts;
 if coalesce(jsonb_array_length(quoted),0)<>jsonb_array_length(p_items)
   or eligible<coalesce((benefit.award_snapshot->>'minimum')::bigint,0) or savings<=0
 then raise exception 'oil_cart_items_unavailable'; end if;
 return jsonb_build_object('awardId',p_award,'bagReceipt',sale.receipt_id,'rate',100-(benefit.award_snapshot->>'amount')::int,
  'lines',quoted,'eligibleSubtotal',eligible,'otherSubtotal',other_total,'savings',savings,
  'bagPaid',500,'due',eligible+other_total-savings,'totalPaid',500+eligible+other_total-savings);
end;
$$;
revoke all on function public.special_activity_oil_cart_quote(uuid,uuid,uuid,jsonb,boolean) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_cart_quote(uuid,uuid,uuid,jsonb,boolean) to service_role;

-- An award-use trigger already consumes quantity for ordinary oil checkouts.
-- Aggregate the recorded discounted lines only for the dedicated receipt.
create function public.special_activity_oil_cart_apply_quantity()
returns trigger language plpgsql security definer set search_path='' as $$
declare n int;
begin
 if new.reason is distinct from 'Oil cart checkout' then return new; end if;
 if not public.special_activity_oil_bag_retail_source_valid(new.draw_id,true)
 then raise exception 'oil_cart_award_unavailable'; end if;
 select sum(i.quantity)::int into n from public.transaction_items i
 where i.transaction_id=new.transaction_id and i.type='PRODUCT' and i.discount_amount_minor>0;
 update public.special_activity_oil_bag_awards a set units_used=a.units_used+n
 where a.draw_id=new.draw_id and a.unit_limit is null and n>0;
 if not found then raise exception 'oil_cart_quantity_invalid'; end if;
 return new;
end;
$$;
revoke all on function public.special_activity_oil_cart_apply_quantity() from public,anon,authenticated,service_role;
create trigger special_activity_oil_cart_apply_quantity before insert on public.special_activity_award_uses
 for each row execute function public.special_activity_oil_cart_apply_quantity();

CREATE OR REPLACE FUNCTION public.special_activity_consume_oil_bag_quantity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare n int;
begin
  if new.reason='Oil cart checkout' then return new; end if;
  if exists(select 1 from public.special_activity_oil_bag_awards a
      join public.special_activity_oil_bag_units u on u.id=a.unit_id
      join public.special_activity_oil_bag_sales s using(organization_id,request_id)
      where a.draw_id=new.draw_id and s.configuration->'oilCart'='true'::jsonb)
  then raise exception 'oil_cart_requires_dedicated_checkout'; end if;
  if not exists(select 1 from public.special_activity_oil_bag_awards where draw_id=new.draw_id) then return new; end if;
  if not public.special_activity_oil_bag_retail_source_valid(new.draw_id,true)
    or new.reason is distinct from 'Retail checkout' then
    raise exception 'oil_bag_source_unavailable' using errcode='23514';
  end if;
  select line.quantity into strict n from public.product_checkout_requests r
  cross join lateral jsonb_array_elements(r.payload->3) with ordinality cart(item,ord)
  join public.transaction_items line on line.transaction_id=r.transaction_id and line.organization_id=r.organization_id
    and line.sort_order=cart.ord and line.reference_id=cart.item->>'productId' and line.type='PRODUCT'
  where r.request_id=new.request_id and r.transaction_id=new.transaction_id
    and cart.item->>'awardId'=new.draw_id::text and line.discount_amount_minor>0;
  update public.special_activity_oil_bag_awards set units_used=units_used+n where draw_id=new.draw_id
    and n>0 and (unit_limit is null or units_used+n<=unit_limit);
  if not found then raise exception 'oil_bag_purchase_quantity_exceeded' using errcode='23514'; end if;
  return new;
end;
$function$;

create function public.special_activity_settle_oil_cart(
 p_org uuid,p_location uuid,p_member uuid,p_actor text,p_request uuid,p_award uuid,
 p_items jsonb,p_method text,p_received bigint
) returns uuid language plpgsql security definer set search_path='' as $$
declare
 prior public.product_checkout_requests%rowtype;
 payload jsonb;
 quote jsonb;
 receipt uuid;
 settled_at timestamptz;
begin
 if p_request is null or p_received is null or p_received<0 or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
   or not coalesce(public.is_operational_staff_id(p_actor),false)
 then raise exception 'oil_cart_payment_invalid'; end if;
 payload:=jsonb_build_array(p_location,p_member,p_actor,p_items,p_method,p_received,p_award,'oil-cart');
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('product-receipt:'||p_org||':'||p_request,0));
 select * into prior from public.product_checkout_requests where organization_id=p_org and request_id=p_request;
 if found then
  if prior.payload is distinct from payload then raise exception 'oil_cart_request_changed'; end if;
  return prior.transaction_id;
 end if;
 if not exists(select from public.locations where id=p_location and organization_id=p_org and is_active)
 then raise exception 'oil_cart_location_invalid'; end if;
 quote:=public.special_activity_oil_cart_quote(p_org,p_member,p_award,p_items,true);
 if (quote->>'due')::bigint<>p_received then raise exception 'oil_cart_amount_changed'; end if;
 settled_at:=clock_timestamp();
 insert into public.transactions(organization_id,location_id,customer_id,app_id,transaction_number,status,
  subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at)
 values(p_org,p_location,p_member,'product-sale-'||p_request,public.next_transaction_number(p_org,settled_at),'COMPLETED',
  (quote->>'eligibleSubtotal')::bigint+(quote->>'otherSubtotal')::bigint,(quote->>'savings')::bigint,p_received,'TWD',p_actor,settled_at)
 returning id into receipt;
 insert into public.product_checkout_requests values(p_org,p_request,receipt,payload);
 insert into public.transaction_items(organization_id,transaction_id,type,reference_id,name_snapshot,unit_price_minor,quantity,
  line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)
 select p_org,receipt,'PRODUCT',line->>'productId',line->>'name',(line->>'unitPrice')::bigint,(line->>'quantity')::int,
  (line->>'subtotal')::bigint,(line->>'saving')::bigint,(line->>'subtotal')::bigint-(line->>'saving')::bigint,(line->>'ordinal')::int
 from jsonb_array_elements(quote->'lines') line;
 if p_received>0 then
   insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
   values(p_org,receipt,p_method::public.payment_method,p_received,settled_at);
 end if;
 insert into public.special_activity_award_uses(draw_id,request_id,actor,reason,transaction_id)
 values(p_award,p_request,p_actor,'Oil cart checkout',receipt);
 update public.special_activity_draw_records set redeemed_at=settled_at,redeemed_by=p_actor,redemption_reason='Oil cart checkout'
 where id=p_award;
 return receipt;
end;
$$;
revoke all on function public.special_activity_settle_oil_cart(uuid,uuid,uuid,text,uuid,uuid,jsonb,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_settle_oil_cart(uuid,uuid,uuid,text,uuid,uuid,jsonb,text,bigint) to service_role;

commit;
