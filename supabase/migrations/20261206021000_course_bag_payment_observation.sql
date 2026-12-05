begin;

create table public.course_bag_booking_payment_observations (
  checkout_id uuid primary key references public.course_bag_checkout_intents(checkout_id),
  booking_receipt_id uuid not null unique,
  booking_draft_id uuid not null,
  booking_customer_id uuid not null,
  amount bigint not null check(amount>0),
  settled_at timestamptz not null,
  observed_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_booking_payment_observations enable row level security;
revoke all on public.course_bag_booking_payment_observations from public,anon,authenticated,service_role;

-- A trusted reconciler must independently verify the booking RPC and the
-- cross-project customer mapping before using this private ingestion routine.
-- This evidence alone never releases or redeems a hold.
create function public.course_bag_record_booking_payment(
  p_checkout uuid,p_draft uuid,p_finance_customer uuid,p_booking_customer uuid,
  p_receipt uuid,p_amount bigint,p_settled_at timestamptz
)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  intent public.course_bag_checkout_intents%rowtype;
  prior public.course_bag_booking_payment_observations%rowtype;
begin
  select * into intent from public.course_bag_checkout_intents
    where checkout_id=p_checkout for update;
  if not found or intent.booking_draft_id is distinct from p_draft
    or intent.customer_id is distinct from p_finance_customer
    or p_booking_customer is null or p_receipt is null or p_amount is null or p_amount<=0
    or p_settled_at is null or p_settled_at>clock_timestamp()
    or not exists(select from public.course_bag_checkout_reservations where checkout_id=p_checkout)
  then raise exception 'course_bag_payment_evidence_invalid'; end if;
  select * into prior from public.course_bag_booking_payment_observations where checkout_id=p_checkout;
  if found then
    if (prior.booking_receipt_id,prior.booking_draft_id,prior.booking_customer_id,prior.amount,prior.settled_at)
      is distinct from (p_receipt,p_draft,p_booking_customer,p_amount,p_settled_at)
    then raise exception 'course_bag_payment_evidence_conflict'; end if;
    return false;
  end if;
  insert into public.course_bag_booking_payment_observations(checkout_id,booking_receipt_id,booking_draft_id,booking_customer_id,amount,settled_at)
    values(p_checkout,p_receipt,p_draft,p_booking_customer,p_amount,p_settled_at);
  return true;
end;
$$;
revoke all on function public.course_bag_record_booking_payment(uuid,uuid,uuid,uuid,uuid,bigint,timestamptz)
  from public,anon,authenticated,service_role;
commit;
