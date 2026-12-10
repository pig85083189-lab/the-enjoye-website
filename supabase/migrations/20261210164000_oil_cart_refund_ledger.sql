begin;

create table public.special_activity_oil_refunds (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 bag_request_id uuid not null,
 target text not null check (target in ('bag','product')),
 original_receipt_id uuid not null references public.transactions(id),
 amount bigint not null check (amount > 0),
 reason text not null check (reason in ('ordinary','operator_error','legal_exception')),
 explanation text not null check (length(explanation) between 1 and 500),
 state text not null default 'pending' check (state in ('pending','approved','rejected','completed','exception')),
 requested_by text not null,
 requested_at timestamptz not null default now(),
 approved_by text,
 approved_at timestamptz,
 review_note text,
 completed_by text,
 completed_at timestamptz,
 method text,
 evidence text,
 foreign key (organization_id,bag_request_id) references public.special_activity_oil_cart_intents(organization_id,request_id)
);
create unique index special_activity_oil_refunds_active
 on public.special_activity_oil_refunds(organization_id,bag_request_id) where state in ('pending','approved','exception');
create unique index special_activity_oil_refunds_evidence
 on public.special_activity_oil_refunds(organization_id,method,evidence) where state='completed';
alter table public.special_activity_oil_refunds enable row level security;
revoke all on public.special_activity_oil_refunds from public,anon,authenticated,service_role;

create function public.special_activity_oil_refund_action(
 p_org uuid,p_location uuid,p_member uuid,p_bag uuid,p_actor text,p_action text,
 p_refund uuid,p_target text,p_amount bigint,p_reason text,p_note text,p_method text,p_evidence text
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
 select * into strict unit from public.special_activity_oil_bag_units where organization_id=p_org and request_id=p_bag for update;
 perform 1 from public.special_activity_draw_records where id=unit.id for update;
 select * into product from public.special_activity_oil_cart_product_intents where organization_id=p_org and bag_request_id=p_bag;
 if product.request_id is not null and product.receipt_id is null then raise exception 'oil_refund_payment_unresolved'; end if;

 if p_action='request' then
  if coalesce(p_target,'') not in ('bag','product') or coalesce(p_reason,'') not in ('ordinary','operator_error','legal_exception')
   or coalesce(p_amount,0)<=0 or unit.review_required then raise exception 'oil_refund_request_unavailable'; end if;
  if p_reason='ordinary' and (unit.drawn_at is not null or product.receipt_id is not null)
   then raise exception 'oil_refund_exception_required'; end if;
  receipt:=case when p_target='bag' then bag.receipt_id else product.receipt_id end;
 else
  select * into entry from public.special_activity_oil_refunds where organization_id=p_org and bag_request_id=p_bag and id=p_refund for update;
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
  insert into public.special_activity_oil_refunds(organization_id,bag_request_id,target,original_receipt_id,amount,reason,explanation,requested_by)
   values(p_org,p_bag,p_target,receipt,p_amount,p_reason,btrim(p_note),p_actor) returning * into entry;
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
revoke all on function public.special_activity_oil_refund_action(uuid,uuid,uuid,uuid,text,text,uuid,text,bigint,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_refund_action(uuid,uuid,uuid,uuid,text,text,uuid,text,bigint,text,text,text,text) to service_role;

create function public.special_activity_oil_refund_orders(p_org uuid,p_member uuid,p_location uuid default null,p_activity uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(o || jsonb_build_object('refunds',(
   select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'amount',r.amount,'target',r.target,
     'state',r.state,'completedAt',r.completed_at) order by r.requested_at desc,r.id),'[]'::jsonb)
   from public.special_activity_oil_refunds r where r.organization_id=p_org and r.bag_request_id::text=o->>'requestId'
 ))),'[]'::jsonb)
 from jsonb_array_elements(public.special_activity_oil_cart_orders(p_org,p_member,p_location,p_activity)) o;
$$;
revoke all on function public.special_activity_oil_refund_orders(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_refund_orders(uuid,uuid,uuid,uuid) to service_role;

commit;
