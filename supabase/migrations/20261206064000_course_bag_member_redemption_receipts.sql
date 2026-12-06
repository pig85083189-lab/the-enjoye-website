begin;

create or replace function public.course_bag_member_paid_rights(p_member uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with my_units as (
    select u.*,t.status as receipt_status,t.voided_at,r.prize_pool_snapshot
      from public.course_bag_units u
      join public.transactions t on t.id=u.transaction_id
      join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
      join public.course_bag_release_versions r on r.id=s.release_id
      join public.customers c on c.id=u.customer_id
      where c.id=p_member and c.status='ACTIVE'
        and c.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
        and t.organization_id=c.organization_id and t.customer_id=c.id
        and r.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
  ), awards as (
    select u.draw_request as id, u.prize_name, u.drawn_at as created_at, u.redeemed_at,
      case when u.receipt_status='VOIDED' or u.voided_at is not null or exists (
        select from public.course_bag_refund_reviews rr
        where rr.transaction_id=u.transaction_id and rr.position=u.position
      ) then true else false end as review_required,
      null::timestamptz as expires_at,
      prize.entry->'coursePrice' as course_price,
      coalesce(prize.entry->'courses','[]'::jsonb) as courses,
      redemption.booking_receipt_id as redemption_receipt_id,
      evidence.amount as redemption_total,
      case when redemption.checkout_id is not null then (
        select c.item->>'name' from jsonb_array_elements(prize.entry->'courses') as c(item)
        where c.item->>'id'=held.course_id::text limit 1
      ) end as redeemed_course_name
    from my_units u
      left join public.course_bag_checkout_reservations held
        on (held.purchase_id,held.position)=(u.transaction_id,u.position)
      left join public.course_bag_checkout_redemptions redemption
        on redemption.checkout_id=held.checkout_id and u.redeemed_at=redemption.redeemed_at
      left join public.course_bag_booking_payment_observations evidence
        on evidence.checkout_id=redemption.checkout_id
        and evidence.booking_receipt_id=redemption.booking_receipt_id
      left join lateral (
        select entry from jsonb_array_elements(u.prize_pool_snapshot) entry
        where entry->>'id'=u.prize_id::text limit 1
      ) prize on true
    where u.drawn_at is not null
    order by u.drawn_at desc limit 100
  )
  select jsonb_build_object('remaining',(select count(*) from my_units u
    where u.receipt_status='COMPLETED' and u.voided_at is null and u.refunded_at is null
      and u.drawn_at is null and u.draw_deadline>statement_timestamp()),
    'records',coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc) from awards a),'[]'::jsonb));
$$;
commit;
