begin;

alter table public.course_bag_finance_package_checkouts
  add column refund_stage text check (refund_stage in ('reserved','review','refunded')),
  add column refund_requested_at timestamptz,
  add column refund_requested_by text,
  add column refund_request_reason text;

-- All deduction entry points in finance post a REDEMPTION ledger effect.
-- Serialize that effect with the refund on the same customer package row.
create function public.course_bag_guard_package_refund_redemption()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists (
    select 1 from public.course_bag_package_purchases p
    where p.booking_package_id=new.customer_package_id
  ) then
    perform 1 from public.customer_packages k where k.id=new.customer_package_id for update;
    if exists (
      select 1 from public.course_bag_package_purchases p
      join public.course_bag_finance_package_checkouts c on c.request_id=p.request_id
      where p.booking_package_id=new.customer_package_id and c.refund_stage is not null
    ) then raise exception '福袋套票退款中或已退款，無法扣堂'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.course_bag_guard_package_refund_redemption() from public,anon,authenticated,service_role;
create trigger course_bag_guard_package_refund_redemption
  before insert on public.package_ledger_entries
  for each row when (new.type='REDEMPTION')
  execute function public.course_bag_guard_package_refund_redemption();

create function public.course_bag_package_refund_receipts(
  p_org uuid,p_member uuid,p_locations text[],p_page integer,p_actor text
) returns table (
  id uuid, transaction_number text, status text, completed_at timestamptz,
  total_minor bigint, package_name text, refund_stage text, refund_reason text, can_record_refund boolean
)
language sql stable security definer set search_path='' as $$
  select t.id,t.transaction_number,t.status::text,t.completed_at,t.total_minor,k.name_snapshot,
    b.refund_stage,b.refund_request_reason,coalesce(b.refund_requested_by=p_actor,false)
    from public.course_bag_package_purchases p
    join public.course_bag_finance_package_checkouts b on b.request_id=p.request_id
    join public.transactions t on t.id=p.booking_receipt_id and t.checkout_draft_id=b.draft_id
      and t.customer_id=p.member_id and t.location_id=b.location_id
    join public.customer_packages k on k.id=p.booking_package_id and k.purchase_transaction_id=t.id
      and k.organization_id=t.organization_id and k.customer_id=t.customer_id and k.package_definition_id=b.definition_id
    join public.locations l on l.id=b.location_id and l.organization_id=t.organization_id
   where t.organization_id=p_org and p.member_id=p_member and l.app_id=any(p_locations)
   order by t.completed_at desc,t.id desc limit 26 offset (greatest(0,least(p_page,1000))*25);
$$;

create function public.course_bag_package_refund(
  p_org uuid,p_transaction uuid,p_locations text[],p_actor text,p_reason text,p_amount bigint,p_confirm boolean
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  receipt public.transactions%rowtype;
  pack public.customer_packages%rowtype;
  checkout public.course_bag_finance_package_checkouts%rowtype;
  charge public.course_bag_package_purchases%rowtype;
  original public.package_ledger_entries%rowtype;
  unused boolean;
begin
  if nullif(btrim(p_actor),'') is null or nullif(btrim(p_reason),'') is null
    or length(p_reason)>500 or p_amount is null or p_amount<=0 or p_confirm is null
  then raise exception 'course_bag_refund_invalid'; end if;

  select t.* into receipt from public.transactions t
    join public.locations l on l.id=t.location_id and l.organization_id=t.organization_id
    where t.id=p_transaction and t.organization_id=p_org and l.app_id=any(p_locations) for update of t;
  if not found or receipt.total_minor<>p_amount or receipt.currency<>'TWD'
    then raise exception 'course_bag_refund_invalid_receipt'; end if;

  select p.* into strict charge from public.course_bag_package_purchases p
    where p.booking_receipt_id=receipt.id and p.member_id=receipt.customer_id;
  select c.* into strict checkout from public.course_bag_finance_package_checkouts c
    where c.request_id=charge.request_id and c.draft_id=receipt.checkout_draft_id and c.location_id=receipt.location_id for update;
  select k.* into strict pack from public.customer_packages k
    where k.id=charge.booking_package_id and k.organization_id=p_org and k.customer_id=charge.member_id
      and k.purchase_transaction_id=receipt.id and k.package_definition_id=checkout.definition_id for update;
  select e.* into strict original from public.package_ledger_entries e
    where e.type='PURCHASE' and e.transaction_id=receipt.id and e.organization_id=p_org
      and e.customer_id=pack.customer_id and e.customer_package_id=pack.id and e.session_delta=charge.sessions;

  if checkout.refund_stage='refunded' and receipt.status='VOIDED' and pack.status='VOIDED'
    and exists (select 1 from public.package_ledger_entries e
      where e.organization_id=p_org and e.customer_package_id=pack.id and e.type='REVERSAL'
        and e.reverses_entry_id=original.id and e.transaction_id=receipt.id and e.session_delta=-charge.sessions) then
    return jsonb_build_object('stage','refunded','transactionId',receipt.id);
  end if;

  if receipt.status<>'COMPLETED' or receipt.voided_at is not null or pack.status='VOIDED'
    or p_amount<>charge.unit_price::bigint*charge.sessions or p_amount<>pack.price_snapshot_minor
    or (select coalesce(sum(t.amount_minor),0) from public.transaction_payments t
      where t.transaction_id=receipt.id and t.organization_id=p_org and t.paid_at is not null)<>p_amount
    then raise exception 'course_bag_refund_invalid_receipt'; end if;

  -- Any posting other than the original purchase requires case review,
  -- including redemption that was later restored.
  unused := not exists (select 1 from public.package_ledger_entries e
    where e.customer_package_id=pack.id and e.id<>original.id);

  if checkout.refund_stage='reserved' and checkout.refund_requested_by is distinct from p_actor
    then raise exception 'course_bag_refund_assigned'; end if;
  if not p_confirm then
    if checkout.refund_stage is null then
      checkout.refund_stage := case when unused then 'reserved' else 'review' end;
      update public.course_bag_finance_package_checkouts
        set refund_stage=checkout.refund_stage,refund_requested_at=now(),
          refund_requested_by=p_actor,refund_request_reason=btrim(p_reason)
        where request_id=checkout.request_id;
      -- Version the package under the same mutex, including for callers at
      -- repeatable-read isolation that began before refund reservation.
      update public.customer_packages set updated_at=now() where id=pack.id;
    end if;
    return jsonb_build_object('stage',checkout.refund_stage,'transactionId',receipt.id);
  end if;

  -- As in existing merchandise refunds, staff attest that money has been
  -- returned through the original payment channel before posting the void.
  if checkout.refund_stage is distinct from 'reserved' or not unused
    then raise exception 'course_bag_refund_requires_review'; end if;
  insert into public.package_ledger_entries (
    organization_id,customer_package_id,customer_id,app_id,type,session_delta,
    transaction_id,location_id,reason,effect_key,reverses_entry_id,created_by_staff_id
  ) values (p_org,pack.id,pack.customer_id,'course-bag-package-refund-'||receipt.id::text,
    'REVERSAL',-charge.sessions,receipt.id,receipt.location_id,btrim(p_reason),
    'refund-course-bag-package:'||receipt.id::text,original.id,p_actor);
  update public.customer_packages set status='VOIDED' where id=pack.id;
  update public.checkout_drafts set status='VOIDED',updated_at=now()
    where id=checkout.draft_id and organization_id=p_org and status='COMPLETED';
  if not found then raise exception 'course_bag_refund_invalid_receipt'; end if;
  update public.transactions set status='VOIDED',voided_at=clock_timestamp(),voided_by=p_actor,void_reason=btrim(p_reason)
    where id=receipt.id;
  update public.course_bag_finance_package_checkouts set refund_stage='refunded' where request_id=checkout.request_id;
  -- Keep the purchase quota allocation and original payment evidence intact.
  return jsonb_build_object('stage','refunded','transactionId',receipt.id);
end;
$$;
revoke all on function public.course_bag_package_refund_receipts(uuid,uuid,text[],integer,text),
  public.course_bag_package_refund(uuid,uuid,text[],text,text,bigint,boolean) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_package_refund_receipts(uuid,uuid,text[],integer,text),
  public.course_bag_package_refund(uuid,uuid,text[],text,text,bigint,boolean) to service_role;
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
          'status',case when ch.refund_stage='refunded' then 'refunded'
            when ch.refund_stage in ('reserved','review') then 'refund_review'
            when x.booking_receipt_id is not null and x.booking_package_id is not null
            then 'paid' else 'held' end,
          'receiptId',x.booking_receipt_id,
          'packageId',x.booking_package_id,
          'packageName',k.name_snapshot,
          'remainingPackageSessions',case
            when k.id is null then null
            when ch.refund_stage is not null then 0
            when k.status <> 'ACTIVE' or (k.expires_at is not null and k.expires_at <= now()) then 0
            else greatest(0,coalesce((select sum(e.session_delta)
              from public.package_ledger_entries e
              where e.customer_package_id=k.id and e.customer_id=k.customer_id
                and e.organization_id=k.organization_id),0))
          end,
          'createdAt',x.created_at
        ) order by x.created_at,x.request_id) as history
      from public.course_bag_package_purchases x
      left join public.course_bag_finance_package_checkouts ch on ch.request_id=x.request_id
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
