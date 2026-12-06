begin;

-- Written by the future enrollment transaction after reserving the entire
-- selection, before any payment is attempted.
create table public.course_bag_checkout_payment_plans (
  checkout_id uuid primary key references public.course_bag_checkout_intents(checkout_id),
  booking_customer_id uuid not null,
  expected_total bigint not null check (expected_total>0),
  award_count integer not null check (award_count between 1 and 30)
);
alter table public.course_bag_checkout_payment_plans enable row level security;
revoke all on public.course_bag_checkout_payment_plans from public,anon,authenticated,service_role;

create function public.course_bag_recover_verified_checkout(
  p_checkout uuid,p_draft uuid,p_booking_customer uuid,p_receipt uuid,
  p_amount bigint,p_settled_at timestamptz
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  intent public.course_bag_checkout_intents%rowtype;
  plan public.course_bag_checkout_payment_plans%rowtype;
begin
  select * into intent from public.course_bag_checkout_intents
    where checkout_id=p_checkout for update;
  if not found then raise exception 'course_bag_checkout_not_enrolled'; end if;
  select * into plan from public.course_bag_checkout_payment_plans where checkout_id=p_checkout;
  if not found or intent.booking_draft_id is distinct from p_draft
    or plan.booking_customer_id is distinct from p_booking_customer
    or plan.expected_total is distinct from p_amount
    or plan.award_count<>(select count(*) from public.course_bag_checkout_reservations where checkout_id=p_checkout)
  then raise exception 'course_bag_payment_plan_mismatch'; end if;

  perform public.course_bag_record_booking_payment(
    p_checkout,p_draft,intent.customer_id,p_booking_customer,p_receipt,p_amount,p_settled_at
  );
  return public.course_bag_finalize_observed_checkout(p_checkout);
end;
$$;
revoke all on function public.course_bag_recover_verified_checkout(uuid,uuid,uuid,uuid,bigint,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_recover_verified_checkout(uuid,uuid,uuid,uuid,bigint,timestamptz)
  to service_role;
commit;
