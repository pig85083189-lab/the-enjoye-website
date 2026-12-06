begin;

-- This ledger implements the finance checkout invariants without a real
-- payment, receipt, package definition, entitlement, or prize-pool write.
create table public.course_bag_package_acceptance_member (
  singleton boolean primary key default true check (singleton),
  customer_id uuid not null references public.customers(id),
  binding_id uuid not null references public.member_line_customer_links(id),
  enabled boolean not null default false
);

create table public.course_bag_package_acceptance_events (
  id uuid primary key,
  sequence bigint generated always as identity unique,
  customer_id uuid not null references public.customers(id),
  actor_id text not null check (length(actor_id) between 1 and 160),
  kind text not null check (kind in ('buy','use')),
  sessions integer not null check (sessions between 1 and 20),
  package_id uuid references public.course_bag_package_acceptance_events(id),
  created_at timestamptz not null default clock_timestamp(),
  check ((kind = 'buy' and package_id is null) or (kind = 'use' and package_id is not null and sessions = 1))
);

alter table public.course_bag_package_acceptance_member enable row level security;
alter table public.course_bag_package_acceptance_events enable row level security;
revoke all on public.course_bag_package_acceptance_member, public.course_bag_package_acceptance_events
  from public, anon, authenticated, service_role;

create function public.course_bag_package_acceptance_is_current(p_customer uuid, p_binding uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.customers c
    join public.member_line_customer_links l on l.customer_id = c.id and l.organization_id = c.organization_id
    where c.id = p_customer and c.status = 'ACTIVE'
      and c.organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
      and l.id = p_binding and l.verified_at is not null
      and l.line_subject_hash ~ '^[0-9a-f]{64}$'
      and (select count(*) from public.member_line_customer_links x
        where x.organization_id = l.organization_id and x.line_subject_hash = l.line_subject_hash) = 1
      and public.customer_line_membership_is_current(c.organization_id,c.id)
  );
$$;
revoke all on function public.course_bag_package_acceptance_is_current(uuid,uuid)
  from public,anon,authenticated,service_role;

-- The server derives p_customer from the signed LINE session. Only the
-- authorized staff endpoint uses null to read the singleton enrollment.
create function public.course_bag_package_acceptance_read(p_customer uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'unitPrice',1340,
    'limit',20,
    'purchased', totals.purchased,
    'remainingQuota', 20 - totals.purchased,
    'remainingSessions', totals.remaining,
    'packages', totals.packages
  )
  from public.course_bag_package_acceptance_member m
  cross join lateral (
    select
      coalesce(sum(p.sessions),0)::integer as purchased,
      coalesce(sum(p.sessions_left),0)::integer as remaining,
      coalesce(jsonb_agg(jsonb_build_object(
        'id',p.id,'sessions',p.sessions,'remaining',p.sessions_left,'amount',p.sessions*1340
      ) order by p.sequence),'[]'::jsonb) as packages
    from (
      select e.id,e.sequence,e.sessions,e.sessions - (
        select coalesce(sum(d.sessions),0) from public.course_bag_package_acceptance_events d
        where d.kind='use' and d.customer_id=m.customer_id and d.package_id=e.id
      ) as sessions_left
      from public.course_bag_package_acceptance_events e
      where e.customer_id=m.customer_id and e.kind='buy'
    ) p
  ) totals
  where m.enabled and (p_customer is null or p_customer=m.customer_id)
    and public.course_bag_package_acceptance_is_current(m.customer_id,m.binding_id);
$$;

create function public.course_bag_package_acceptance_apply(
  p_request uuid, p_actor text, p_kind text, p_sessions integer, p_package uuid
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  target public.course_bag_package_acceptance_member%rowtype;
  prior public.course_bag_package_acceptance_events%rowtype;
  total integer;
begin
  if p_request is null or p_actor is null or length(p_actor) not between 1 and 160
    or p_kind is null or p_kind not in ('buy','use')
    or p_sessions is null or p_sessions not between 1 and 20
    or (p_kind = 'buy' and p_package is not null)
    or (p_kind = 'use' and (p_package is null or p_sessions <> 1)) then
    raise exception 'acceptance_invalid';
  end if;

  -- The same enrollment lock protects quota, replay and deductions, also
  -- serializing them against any change to the exclusive enrollment.
  select * into target from public.course_bag_package_acceptance_member where singleton for update;
  if not found or not target.enabled
    or not public.course_bag_package_acceptance_is_current(target.customer_id,target.binding_id) then
    raise exception 'acceptance_unavailable';
  end if;

  select * into prior from public.course_bag_package_acceptance_events where id=p_request;
  if found then
    if (prior.actor_id,prior.customer_id,prior.kind,prior.sessions,prior.package_id)
      is distinct from (p_actor,target.customer_id,p_kind,p_sessions,p_package) then
      raise exception 'acceptance_request_conflict';
    end if;
    return jsonb_build_object('requestId',prior.id,'replayed',true);
  end if;

  if p_kind='buy' then
    select coalesce(sum(sessions),0) into total from public.course_bag_package_acceptance_events
      where customer_id=target.customer_id and kind='buy';
    if total + p_sessions > 20 then raise exception 'acceptance_quota_exceeded'; end if;
  else
    select e.sessions - (select coalesce(sum(d.sessions),0)
      from public.course_bag_package_acceptance_events d
      where d.kind='use' and d.customer_id=target.customer_id and d.package_id=e.id)
      into total from public.course_bag_package_acceptance_events e
      where e.id=p_package and e.kind='buy' and e.customer_id=target.customer_id;
    if total is null or total < 1 then raise exception 'acceptance_package_unavailable'; end if;
  end if;

  insert into public.course_bag_package_acceptance_events(id,customer_id,actor_id,kind,sessions,package_id)
  values(p_request,target.customer_id,p_actor,p_kind,p_sessions,p_package);
  return jsonb_build_object('requestId',p_request,'replayed',false);
end;
$$;

revoke all on function public.course_bag_package_acceptance_read(uuid)
  from public,anon,authenticated,service_role;
revoke all on function public.course_bag_package_acceptance_apply(uuid,text,text,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_package_acceptance_read(uuid) to service_role;
grant execute on function public.course_bag_package_acceptance_apply(uuid,text,text,integer,uuid) to service_role;

commit;
