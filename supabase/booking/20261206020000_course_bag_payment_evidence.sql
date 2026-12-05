begin;

-- The booking side owns receipts. An enrollment freezes the expected total
-- and every item line before a receipt exists. No caller can assert "paid".
create table public.course_bag_booking_evidence_intents (
  checkout_id uuid primary key,
  draft_id uuid not null unique references public.checkout_drafts(id),
  organization_id uuid not null,
  customer_id uuid not null,
  expected_total bigint not null check(expected_total > 0),
  expected_items jsonb not null check(jsonb_typeof(expected_items)='array' and jsonb_array_length(expected_items)>0),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_booking_evidence_intents enable row level security;
revoke all on public.course_bag_booking_evidence_intents from public,anon,authenticated,service_role;

-- Read a committed receipt and its tenders from one database snapshot; a
-- missing receipt is inconclusive and must never release a held award.
create function public.course_bag_read_booking_payment_evidence(p_checkout uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with intent as (
    select * from public.course_bag_booking_evidence_intents
    where checkout_id=p_checkout and organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
  ), receipts as (
    select t.* from intent i join public.transactions t on t.checkout_draft_id=i.draft_id
      and t.organization_id=i.organization_id and t.customer_id=i.customer_id
  ), confirmed as (
    select t.id, t.completed_at,t.total_minor
    from receipts t join intent i on true
    where (select count(*) from receipts)=1
      and t.status='COMPLETED' and t.voided_at is null and t.completed_at>=i.created_at
      and t.currency='TWD' and t.total_minor=i.expected_total
      and t.discount_total_minor=0 and t.package_redemption is null
      and (select coalesce(sum(p.amount_minor),0) from public.transaction_payments p
        where p.transaction_id=t.id and p.organization_id=i.organization_id)=t.total_minor
      and not exists(select from public.transaction_payments p where p.transaction_id=t.id
        and (p.organization_id<>i.organization_id or p.method::text not in ('CASH','CARD','TRANSFER','OTHER')
          or p.amount_minor<=0 or p.paid_at is null))
      and i.expected_items=(
        select jsonb_agg(jsonb_build_object('lineId',l.app_id,'type',l.type::text,'courseId',l.reference_id,
          'quantity',l.quantity,'price',l.unit_price_minor,'total',l.line_total_minor)
          order by l.app_id)
        from public.transaction_items l where l.transaction_id=t.id and l.organization_id=i.organization_id
      )
      and not exists(select from public.transaction_items l where l.transaction_id=t.id
        and (l.organization_id<>i.organization_id or l.discount_amount_minor<>0
          or l.app_id is null or l.quantity<=0 or l.line_total_minor<>l.unit_price_minor*l.quantity))
      and (select coalesce(sum(l.line_total_minor),0) from public.transaction_items l
        where l.transaction_id=t.id and l.organization_id=i.organization_id)=t.total_minor
  )
  select case
    when not exists(select from intent) then jsonb_build_object('state','not_enrolled')
    when exists(select from confirmed) then
      (select jsonb_build_object('state','confirmed','checkoutId',p_checkout,'receiptId',c.id,
        'bookingCustomerId',i.customer_id,'bookingDraftId',i.draft_id,'amount',c.total_minor,
        'completedAt',c.completed_at) from confirmed c cross join intent i)
    when exists(select from receipts) then jsonb_build_object('state','review','checkoutId',p_checkout)
    else jsonb_build_object('state','unknown','checkoutId',p_checkout)
  end;
$$;
revoke all on function public.course_bag_read_booking_payment_evidence(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_read_booking_payment_evidence(uuid) to service_role;
commit;
