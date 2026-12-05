begin;

create table public.course_bag_award_drafts (
  activity_id uuid primary key references public.special_activity_designs(id)
    check(activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b'),
  courses jsonb not null check(jsonb_typeof(courses)='array' and jsonb_array_length(courses) between 1 and 100),
  updated_by text not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_award_drafts enable row level security;
revoke all on public.course_bag_award_drafts from public,anon,authenticated,service_role;
grant select, insert, update on public.course_bag_award_drafts to service_role;

-- The existing unit is the only source of paid rights. A release snapshot
-- entry supplies its own immutable price and course list when available.
create function public.course_bag_member_paid_rights(p_member uuid)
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
      coalesce(prize.entry->'courses','[]'::jsonb) as courses
    from my_units u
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

-- Only the member server can call this bridge after checking the LINE session.
-- The transaction/unit is chosen here by owner; no client-supplied unit ID.
create function public.course_bag_member_paid_draw(p_member uuid,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  unit public.course_bag_units%rowtype;
  draft public.special_activity_designs%rowtype;
  rights jsonb;
begin
  if p_member is null or p_request is null then raise exception 'course_bag_invalid_request'; end if;
  select * into draft from public.special_activity_designs
   where id='1f394965-143c-4c0d-a24c-74ba09ecd90b'
     and organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
     and status='published' and published_design->>'drawEnabled'='true' for update;
  if not found then raise exception 'course_bag_draw_disabled'; end if;
  if not exists(select from public.customers where id=p_member and organization_id=draft.organization_id and status='ACTIVE')
  then raise exception 'course_bag_ineligible'; end if;
  select * into unit from public.course_bag_units where draw_request=p_request;
  if found and unit.customer_id<>p_member then raise exception 'course_bag_ineligible'; end if;
  if not found then
    select u.* into unit from public.course_bag_units u
      join public.transactions t on t.id=u.transaction_id
      join public.course_bag_order_snapshots s on s.transaction_id=u.transaction_id
      join public.course_bag_release_versions r on r.id=s.release_id and r.activity_id=draft.id
      where u.customer_id=p_member and u.drawn_at is null and u.refunded_at is null
        and u.draw_deadline>clock_timestamp() and t.organization_id=draft.organization_id
        and t.customer_id=p_member and t.status='COMPLETED' and t.voided_at is null
        and not exists(select from public.course_bag_refund_reviews rr
          where rr.transaction_id=u.transaction_id and rr.position=u.position)
      order by u.draw_deadline,u.transaction_id,u.position limit 1;
    if not found then raise exception 'course_bag_ineligible'; end if;
    if exists (
      select from public.course_bag_order_snapshots s
      join public.course_bag_release_versions r on r.id=s.release_id
      cross join lateral jsonb_array_elements(r.prize_pool_snapshot) p
      where s.transaction_id=unit.transaction_id and (
        jsonb_typeof(p->'coursePrice') is distinct from 'number'
        or coalesce(p->>'coursePrice','') not in ('1140','1240','1340','1440')
        or case when jsonb_typeof(p->'courses')='array' then jsonb_array_length(p->'courses')=0 else true end
      )
    ) then raise exception 'course_bag_pool_unavailable'; end if;
    unit:=public.course_bag_draw_unit(unit.transaction_id,unit.position,p_member,p_request);
  end if;
  rights:=public.course_bag_member_paid_rights(p_member);
  return jsonb_build_object('prize',unit.prize_name,'id',unit.draw_request,'createdAt',unit.drawn_at,'remaining',rights->'remaining');
end;
$$;
revoke all on function public.course_bag_member_paid_rights(uuid),public.course_bag_member_paid_draw(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_member_paid_rights(uuid),public.course_bag_member_paid_draw(uuid,uuid)
  to service_role;
commit;
