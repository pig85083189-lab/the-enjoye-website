begin;

-- The coordinator records the booking draft and the finance reservation
-- before invoking the existing atomic package purchase settlement.
create table public.course_bag_package_booking_plans (
  request_id uuid primary key,
  draft_id uuid not null unique references public.checkout_drafts(id),
  customer_id uuid not null,
  course_app_id text not null,
  sessions integer not null check(sessions>0),
  amount bigint not null check(amount>0)
);
alter table public.course_bag_package_booking_plans enable row level security;
revoke all on public.course_bag_package_booking_plans from public,anon,authenticated,service_role;

create function public.course_bag_read_package_payment(p_request uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with observed as (
    select plan.request_id,t.customer_id,t.id as receipt_id,k.id as package_id,
      plan.course_app_id,plan.sessions,plan.amount,t.completed_at
    from public.course_bag_package_booking_plans plan
    join public.transactions t on t.checkout_draft_id=plan.draft_id and t.customer_id=plan.customer_id
    join public.customer_packages k on k.purchase_transaction_id=t.id
      and k.organization_id=t.organization_id and k.customer_id=t.customer_id
    join public.package_ledger_entries e on e.transaction_id=t.id and e.customer_package_id=k.id
      and e.organization_id=t.organization_id and e.customer_id=t.customer_id and e.type='PURCHASE'
      and e.session_delta=plan.sessions
    where plan.request_id=p_request and t.organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
      and t.status='COMPLETED' and t.voided_at is null and t.currency='TWD'
      and t.total_minor=plan.amount and t.discount_total_minor=0
      and k.status='ACTIVE' and k.session_count_snapshot=plan.sessions and k.price_snapshot_minor=plan.amount
      and k.included_service_ids_snapshot=array[plan.course_app_id]
      and (select count(*) from public.transaction_items i where i.transaction_id=t.id)=1
      and exists(select from public.transaction_items i where i.transaction_id=t.id
        and i.organization_id=t.organization_id and i.type='PACKAGE_PURCHASE' and i.quantity=1
        and i.session_count_snapshot=plan.sessions and i.discount_amount_minor=0 and i.line_total_minor=plan.amount)
      and (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
        where p.transaction_id=t.id and p.organization_id=t.organization_id and p.paid_at is not null)=plan.amount
  )
  select case when count(*)=1 then (jsonb_agg(to_jsonb(observed))->0)
    else null end from observed;
$$;
revoke all on function public.course_bag_read_package_payment(uuid) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_read_package_payment(uuid) to service_role;
commit;
