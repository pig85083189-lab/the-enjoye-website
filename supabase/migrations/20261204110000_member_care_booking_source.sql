begin;

create table public.member_care_booking_snapshot (
  organization_id uuid primary key references public.organizations(id),
  observed_at timestamptz not null,
  snapshot jsonb,
  check (snapshot is null or (jsonb_typeof(snapshot)='object'
    and jsonb_typeof(snapshot->'mappings')='array' and jsonb_typeof(snapshot->'appointments')='array'
    and jsonb_typeof(snapshot->'line_active')='boolean' and jsonb_typeof(snapshot->'treatments')='array'
    and snapshot ?& array['mappings','appointments','line_active','treatments']))
);
alter table public.member_care_booking_snapshot enable row level security;
revoke all on public.member_care_booking_snapshot from public,anon,authenticated;
grant select,insert,update on public.member_care_booking_snapshot to service_role;

create function public.member_care_replace_booking_snapshot(p_org uuid,p_observed_at timestamptz,p_snapshot jsonb)
returns boolean language plpgsql set search_path='' as $$
begin
  if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid or p_observed_at is null
    or p_observed_at > clock_timestamp()+interval '2 seconds' then return false; end if;
  if p_observed_at < clock_timestamp()-interval '40 seconds' then p_snapshot := null; end if;

  insert into public.member_care_booking_snapshot as current_snapshot (organization_id,observed_at,snapshot)
    values(p_org,p_observed_at,p_snapshot)
    on conflict(organization_id) do update set observed_at=excluded.observed_at,snapshot=excluded.snapshot
    where current_snapshot.observed_at < excluded.observed_at;
  return found;
end;
$$;

create function public.member_care_booking_matches(p_org uuid)
returns table(booking_id uuid,finance_id uuid,subject_hash text)
language sql stable set search_path='' as $$
  select m.booking_id,m.finance_id,m.subject_hash
  from public.member_care_booking_snapshot s
  cross join lateral jsonb_to_recordset(s.snapshot->'mappings')
    as m(booking_id uuid,finance_id uuid,subject_hash text,match_kind text)
  where s.organization_id=p_org and s.observed_at>statement_timestamp()-interval '40 seconds'
    and case m.match_kind when 'confirmed' then
      (select count(*) from public.member_booking_finance_identity_links p
       where p.organization_id=p_org and p.booking_organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
         and p.revoked_at is null and p.verified_at is not null
         and (p.booking_customer_id=m.booking_id or p.finance_customer_id=m.finance_id))=1
      and exists(select 1 from public.member_booking_finance_identity_links p
       where p.organization_id=p_org and p.booking_organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
         and p.revoked_at is null and p.verified_at is not null
         and p.booking_customer_id=m.booking_id and p.finance_customer_id=m.finance_id)
    when 'session' then
      not exists(select 1 from public.member_booking_finance_identity_links p
       where p.organization_id=p_org and p.booking_organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
         and (p.booking_customer_id=m.booking_id or p.finance_customer_id=m.finance_id))
      and (select count(*) from public.booking_source_customer_links b
       where b.organization_id=p_org and b.revoked_at is null and b.status='ACTIVE'
         and b.evidence_kind='LINE_VERIFIED_SESSION'
         and (b.source_customer_key=m.booking_id::text or b.finance_booking_customer_id=m.finance_id))=1
      and exists(select 1 from public.booking_source_customer_links b
       where b.organization_id=p_org and b.revoked_at is null and b.status='ACTIVE'
         and b.evidence_kind='LINE_VERIFIED_SESSION' and b.source_customer_key=m.booking_id::text
         and b.finance_booking_customer_id=m.finance_id)
    else false end;
$$;

create function public.member_care_booking_appointments(p_org uuid)
returns table(id uuid,finance_id uuid,subject_hash text,starts_at timestamptz)
language sql stable set search_path='' as $$
  select a.id,m.finance_id,m.subject_hash,a.starts_at
  from public.member_care_booking_snapshot s
  cross join lateral jsonb_to_recordset(s.snapshot->'appointments') as a(id uuid,customer_id uuid,starts_at timestamptz)
  join public.member_care_booking_matches(p_org) m on m.booking_id=a.customer_id
  where s.organization_id=p_org and s.observed_at>statement_timestamp()-interval '40 seconds';
$$;

create function public.member_care_booking_followups(p_org uuid)
returns table(id uuid,finance_id uuid,subject_hash text,suggested_date text)
language sql stable set search_path='' as $$
  select a.id,m.finance_id,m.subject_hash,a.suggested_date
  from public.member_care_booking_snapshot s
  cross join lateral jsonb_to_recordset(s.snapshot->'treatments') as a(id uuid,customer_id uuid,suggested_date text)
  join public.member_care_booking_matches(p_org) m on m.booking_id=a.customer_id
  where s.organization_id=p_org and s.observed_at>statement_timestamp()-interval '40 seconds';
$$;

create function public.member_care_booking_line_exclusive(p_org uuid)
returns boolean language sql stable set search_path='' as $$
  select coalesce((select (s.snapshot->>'line_active')::boolean from public.member_care_booking_snapshot s
    where s.organization_id=p_org and s.observed_at>statement_timestamp()-interval '40 seconds'),true);
$$;

CREATE OR REPLACE FUNCTION public.member_care_enqueue(p_org uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare x record; cid uuid; n integer:=0; t timestamptz:=now();
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return 0; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('member-care:'||p_org::text,0));
 for x in
 with identities as (
 select c.id,c.birthday,l.line_subject_hash h from public.customers c join public.member_line_customer_links l on l.organization_id=c.organization_id and l.customer_id=c.id
 where c.organization_id=p_org and c.status='ACTIVE' and l.verified_at is not null
 and (select count(*) from public.member_line_customer_links q where q.organization_id=p_org and q.customer_id=c.id)=1
 and (select count(*) from public.member_line_customer_links q where q.organization_id=p_org and q.line_subject_hash=l.line_subject_hash)=1
 and not exists(select 1 from public.line_customer_bindings b where b.organization_id='org-the-enjoye' and b.line_user_id_hash=l.line_subject_hash and (b.unbound_at is not null or b.blocked_at is not null or b.status in ('unbound','blocked') or (b.customer_uuid is not null and b.customer_uuid<>c.id)))
 and public.member_broadcast_eligible(p_org,l.line_subject_hash)
 ), candidates as (
 select r.kind,i.h,a.id::text event_key,((a.starts_at at time zone 'Asia/Taipei')::date-1+r.local_time) at time zone 'Asia/Taipei' due,r.title,r.body,r.enabled_at
 from identities i join public.member_care_booking_appointments(p_org) a on a.finance_id=i.id and a.subject_hash=i.h join public.member_care_rules r on r.organization_id=p_org and r.kind='appointment_reminder' and r.enabled
 where a.starts_at>t and public.member_care_booking_line_exclusive(p_org) is false
 and not exists(select 1 from public.line_automation_rules l where l.organization_id='org-the-enjoye' and l.enabled and (l.automation_type='appointment_reminder' or l.automation_id='appointment_reminder'))
 union all
 select r.kind,i.h,a.id::text,a.completed_at+make_interval(hours=>r.delay_hours),r.title,r.body,r.enabled_at
 from identities i join public.treatments a on a.customer_id=i.id and a.organization_id=p_org join public.member_care_rules r on r.organization_id=p_org and r.kind='post_treatment' and r.enabled
 where a.status='COMPLETED' and a.completed_at>=r.enabled_at
 union all
 select r.kind,i.h,a.id::text,((t at time zone 'Asia/Taipei')::date+r.local_time) at time zone 'Asia/Taipei',r.title,r.body,r.enabled_at
 from identities i join public.member_care_booking_followups(p_org) a on a.finance_id=i.id and a.subject_hash=i.h
 join public.member_care_rules r on r.organization_id=p_org and r.kind='next_care' and r.enabled
 where a.suggested_date=to_char(t at time zone 'Asia/Taipei','YYYY-MM-DD')
 and exists(select 1 from public.member_care_booking_matches(p_org) m where m.finance_id=i.id and m.subject_hash=i.h)
 and not exists(select 1 from public.member_care_booking_appointments(p_org) b where b.finance_id=i.id and b.subject_hash=i.h and b.starts_at>t)
 union all
 select r.kind,i.h,i.id::text||':'||extract(year from t at time zone 'Asia/Taipei')::text,((t at time zone 'Asia/Taipei')::date+r.local_time) at time zone 'Asia/Taipei',r.title,r.body,r.enabled_at
 from identities i join public.member_care_rules r on r.organization_id=p_org and r.kind='birthday' and r.enabled
 where to_char(i.birthday,'MM-DD')=to_char(t at time zone 'Asia/Taipei','MM-DD')
 )
 select c.* from candidates c where c.due<=t and c.due>=greatest(c.enabled_at,t-case when c.kind in ('appointment_reminder','next_care') then interval '2 minutes' else interval '1 hour' end)
 and not exists(select 1 from public.member_care_events e where e.organization_id=p_org and e.kind=c.kind and e.event_key=c.event_key)
 order by c.due,c.kind,c.event_key limit 20
 loop
 cid:=gen_random_uuid();
 insert into public.member_care_events(organization_id,kind,event_key,subject_hash,campaign_id) values(p_org,x.kind,x.event_key,x.h,cid) on conflict do nothing;
 if found then
 if not public.member_broadcast_create(cid,p_org,'member-care:'||x.kind,x.title,x.body,'immediate',t,array[x.h]) then raise exception 'member care enqueue rejected'; end if;
 n:=n+1;
 end if;
 end loop;
 return n;
end $function$;
CREATE OR REPLACE FUNCTION public.member_care_send_eligible(p_org uuid, p_campaign uuid, p_hash text)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
select case when not exists(select 1 from public.member_care_events where campaign_id=p_campaign) then true else exists(
select 1 from public.member_care_events e join public.member_care_rules r on r.organization_id=e.organization_id and r.kind=e.kind
join public.member_line_customer_links l on l.organization_id=e.organization_id and l.line_subject_hash=e.subject_hash
join public.customers c on c.id=l.customer_id and c.organization_id=l.organization_id
where e.campaign_id=p_campaign and e.organization_id=p_org and e.subject_hash=p_hash and r.enabled and e.created_at>=r.enabled_at
and c.status='ACTIVE' and l.verified_at is not null
and (select count(*) from public.member_line_customer_links q where q.organization_id=p_org and q.customer_id=c.id)=1
and (select count(*) from public.member_line_customer_links q where q.organization_id=p_org and q.line_subject_hash=p_hash)=1
and not exists(select 1 from public.line_customer_bindings b where b.organization_id='org-the-enjoye' and b.line_user_id_hash=p_hash and (b.unbound_at is not null or b.blocked_at is not null or b.status in ('unbound','blocked') or (b.customer_uuid is not null and b.customer_uuid<>c.id)))
and case e.kind
when 'appointment_reminder' then public.member_care_booking_line_exclusive(p_org) is false and exists(select 1 from public.member_care_booking_appointments(p_org) a where a.finance_id=c.id and a.subject_hash=p_hash and a.id::text=e.event_key and a.starts_at>now() and (a.starts_at at time zone 'Asia/Taipei')::date=(now() at time zone 'Asia/Taipei')::date+1) and not exists(select 1 from public.line_automation_rules z where z.organization_id='org-the-enjoye' and z.enabled and (z.automation_type='appointment_reminder' or z.automation_id='appointment_reminder'))
when 'post_treatment' then exists(select 1 from public.treatments a where a.organization_id=p_org and a.customer_id=c.id and a.id::text=e.event_key and a.status='COMPLETED' and a.completed_at>=r.enabled_at and a.completed_at+make_interval(hours=>r.delay_hours)<=now())
when 'next_care' then exists(select 1 from public.member_care_booking_followups(p_org) a where a.finance_id=c.id and a.subject_hash=p_hash and a.id::text=e.event_key and a.suggested_date=to_char(now() at time zone 'Asia/Taipei','YYYY-MM-DD')) and not exists(select 1 from public.member_care_booking_appointments(p_org) a where a.finance_id=c.id and a.subject_hash=p_hash and a.starts_at>now())
when 'birthday' then e.event_key=c.id::text||':'||extract(year from now() at time zone 'Asia/Taipei')::text and to_char(c.birthday,'MM-DD')=to_char(now() at time zone 'Asia/Taipei','MM-DD')
else false end) end
$function$;

revoke all on function public.member_care_replace_booking_snapshot(uuid,timestamptz,jsonb),
 public.member_care_booking_matches(uuid),public.member_care_booking_appointments(uuid),public.member_care_booking_followups(uuid),
 public.member_care_booking_line_exclusive(uuid),public.member_care_enqueue(uuid),
 public.member_care_send_eligible(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.member_care_replace_booking_snapshot(uuid,timestamptz,jsonb),
 public.member_care_booking_matches(uuid),public.member_care_booking_appointments(uuid),public.member_care_booking_followups(uuid),
 public.member_care_booking_line_exclusive(uuid),public.member_care_enqueue(uuid),
 public.member_care_send_eligible(uuid,uuid,text) to service_role;

commit;
