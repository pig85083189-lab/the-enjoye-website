begin;

-- Keep purchase quota and usable paid package balances separate.
create or replace function public.course_bag_member_package_rights(p_member uuid)
returns jsonb
language sql stable security definer set search_path='' as $$
  with awards as (
    select u.transaction_id as purchase_id, u.position as award_position,
      u.draw_request as award_id, u.drawn_at, u.redeemed_at,
      prize->>'name' as prize_name,
      (prize->>'coursePrice')::integer as unit_price,
      coalesce(prize->'courses','[]'::jsonb) as courses,
      case when coalesce(prize->'purchaseRule'->>'limit','') ~ '^[1-9][0-9]{0,8}$'
        and prize->'purchaseRule'->>'mode' in ('once','cumulative')
        then (prize->'purchaseRule'->>'limit')::integer else null end as purchase_limit,
      case when prize->'purchaseRule'->>'mode' in ('once','cumulative')
        then prize->'purchaseRule'->>'mode' else null end as purchase_mode,
      (t.status <> 'COMPLETED' or t.voided_at is not null
        or u.refunded_at is not null
        or exists (select 1 from public.course_bag_refund_reviews rr
          where rr.transaction_id=u.transaction_id and rr.position=u.position)) as review_required
    from public.course_bag_units u
    join public.customers c on c.id=u.customer_id
      and c.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' and c.status='ACTIVE'
    join public.transactions t on t.id=u.transaction_id
      and t.organization_id=c.organization_id and t.customer_id=c.id
    join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
    join public.course_bag_release_versions v on v.id=s.release_id
      and v.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
    cross join lateral jsonb_array_elements(v.prize_pool_snapshot) prize
    where u.customer_id=p_member and u.drawn_at is not null
      and prize->>'id'=u.prize_id::text
      and prize->>'coursePrice' in ('1140','1240','1340','1440')
  ), summed as (
    select a.*, coalesce(p.paid_sessions,0) as paid_sessions,
      coalesce(p.held_sessions,0) as held_sessions,
      coalesce(p.history,'[]'::jsonb) as purchase_history
    from awards a
    left join lateral (
      select
        coalesce(sum(x.sessions) filter (where x.booking_receipt_id is not null
          and x.booking_package_id is not null),0)::bigint as paid_sessions,
        coalesce(sum(x.sessions) filter (where x.booking_receipt_id is null),0)::bigint as held_sessions,
        jsonb_agg(jsonb_build_object(
          'requestId',x.request_id,
          'courseId',x.course_id,
          'sessions',x.sessions,
          'unitPrice',x.unit_price,
          'amount',x.unit_price::bigint*x.sessions,
          'status',case when x.booking_receipt_id is not null and x.booking_package_id is not null
            then 'paid' else 'held' end,
          'receiptId',x.booking_receipt_id,
          'packageId',x.booking_package_id,
          'packageName',k.name_snapshot,
          'remainingPackageSessions',case
            when k.id is null then null
            when k.status <> 'ACTIVE' or (k.expires_at is not null and k.expires_at <= now()) then 0
            else greatest(0,coalesce((select sum(e.session_delta)
              from public.package_ledger_entries e
              where e.customer_package_id=k.id and e.customer_id=k.customer_id
                and e.organization_id=k.organization_id),0))
          end,
          'createdAt',x.created_at
        ) order by x.created_at,x.request_id) as history
      from public.course_bag_package_purchases x
      left join public.customer_packages k on k.id=x.booking_package_id
        and k.customer_id=x.member_id and k.purchase_transaction_id=x.booking_receipt_id
        and k.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
      where x.purchase_id=a.purchase_id and x.award_position=a.award_position
        and x.member_id=p_member
    ) p on true
  )
  select jsonb_build_object('records',coalesce(jsonb_agg(jsonb_build_object(
    'awardId',a.award_id,
    'purchaseId',a.purchase_id,
    'awardPosition',a.award_position,
    'prizeName',a.prize_name,
    'unitPrice',a.unit_price,
    'courses',a.courses,
    'purchaseLimit',a.purchase_limit,
    'purchaseMode',a.purchase_mode,
    'paidSessions',a.paid_sessions,
    'heldSessions',a.held_sessions,
    'remainingPurchaseSessions',case
      when a.purchase_limit is null or a.purchase_mode is null then null
      when a.review_required or a.redeemed_at is not null then 0
      when a.purchase_mode='once' and a.paid_sessions+a.held_sessions>0 then 0
      else greatest(0,a.purchase_limit::bigint-a.paid_sessions-a.held_sessions)
    end,
    'reviewRequired',a.review_required,
    'legacyRedeemed',a.redeemed_at is not null,
    'purchaseHistory',a.purchase_history
  ) order by a.drawn_at desc,a.purchase_id,a.award_position),'[]'::jsonb))
  from summed a;
$$;

revoke all on function public.course_bag_member_package_rights(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_member_package_rights(uuid) to service_role;

comment on function public.course_bag_member_package_rights(uuid)
is 'Server-only LINE-member-scoped read of per-award paid/held/remaining bag purchase quota; never confirms payment or issues packages.';

commit;
