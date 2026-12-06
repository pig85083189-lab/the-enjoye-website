begin;

create function public.course_bag_available_checkout_awards(p_customer uuid)
returns table(purchase_id uuid, award_position integer, course_price integer, courses jsonb)
language sql stable security definer set search_path='' as $$
  select u.transaction_id,u.position,(prize->>'coursePrice')::integer,prize->'courses'
  from public.course_bag_units u
  join public.transactions t on t.id=u.transaction_id and t.customer_id=u.customer_id
  join public.course_bag_order_snapshots s on s.transaction_id=t.id
  join public.course_bag_release_versions v on v.id=s.release_id
  cross join lateral jsonb_array_elements(v.prize_pool_snapshot) prize
  where u.customer_id=p_customer
    and t.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
    and v.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    and t.status='COMPLETED' and t.voided_at is null
    and u.drawn_at is not null and u.refunded_at is null and u.redeemed_at is null
    and prize->>'id'=u.prize_id::text
    and prize->>'coursePrice' in ('1140','1240','1340','1440')
    and not exists(select 1 from public.course_bag_refund_reviews q
      where (q.transaction_id,q.position)=(u.transaction_id,u.position))
    and not exists(select 1 from public.course_bag_checkout_reservations r
      where (r.purchase_id,r.position)=(u.transaction_id,u.position))
  order by u.transaction_id,u.position;
$$;

revoke all on function public.course_bag_available_checkout_awards(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_available_checkout_awards(uuid) to service_role;
commit;
