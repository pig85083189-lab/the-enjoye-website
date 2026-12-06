begin;

-- Internal transaction records only. A trusted cross-project coordinator must
-- bind the booking enrollment and persist verified receipt evidence first.
create table public.course_bag_checkout_redemptions (
  checkout_id uuid primary key references public.course_bag_checkout_intents(checkout_id),
  booking_receipt_id uuid not null unique,
  redeemed_at timestamptz not null,
  award_count integer not null check (award_count > 0)
);
alter table public.course_bag_checkout_redemptions enable row level security;
revoke all on public.course_bag_checkout_redemptions from public, anon, authenticated, service_role;

create function public.course_bag_finalize_observed_checkout(p_checkout uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  intent public.course_bag_checkout_intents%rowtype;
  evidence public.course_bag_booking_payment_observations%rowtype;
  prior public.course_bag_checkout_redemptions%rowtype;
  awards integer;
  updated integer;
  redeemed timestamptz := clock_timestamp();
begin
  select * into strict intent from public.course_bag_checkout_intents
    where checkout_id=p_checkout for update;
  select * into prior from public.course_bag_checkout_redemptions where checkout_id=p_checkout;
  if found then return prior.booking_receipt_id; end if;

  select * into evidence from public.course_bag_booking_payment_observations
    where checkout_id=p_checkout and booking_draft_id=intent.booking_draft_id
      and settled_at>=intent.created_at;
  if not found then raise exception 'course_bag_payment_not_confirmed'; end if;

  perform 1 from public.course_bag_units u
    join public.course_bag_checkout_reservations r
      on (u.transaction_id,u.position)=(r.purchase_id,r.position)
    where r.checkout_id=p_checkout order by u.transaction_id,u.position for update of u;
  select count(*) into awards from public.course_bag_checkout_reservations
    where checkout_id=p_checkout;
  if awards=0 then raise exception 'course_bag_award_unavailable'; end if;

  update public.course_bag_units u set redeemed_at=redeemed,redeemed_by=intent.staff_id
  from public.course_bag_checkout_reservations r, public.transactions t
  where r.checkout_id=p_checkout and (u.transaction_id,u.position)=(r.purchase_id,r.position)
    and u.customer_id=intent.customer_id and u.drawn_at is not null
    and u.redeemed_at is null and u.refunded_at is null
    and t.id=u.transaction_id and t.customer_id=intent.customer_id
    and t.status='COMPLETED' and t.voided_at is null
    and not exists(select 1 from public.course_bag_refund_reviews q
      where (q.transaction_id,q.position)=(u.transaction_id,u.position));
  get diagnostics updated = row_count;
  if updated<>awards then raise exception 'course_bag_award_unavailable'; end if;

  insert into public.course_bag_checkout_redemptions(checkout_id,booking_receipt_id,redeemed_at,award_count)
  values(p_checkout,evidence.booking_receipt_id,redeemed,awards);
  return evidence.booking_receipt_id;
end;
$$;
revoke all on function public.course_bag_finalize_observed_checkout(uuid)
  from public, anon, authenticated, service_role;
commit;
