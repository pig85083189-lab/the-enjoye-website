create unique index if not exists member_care_event_stable_key on public.member_care_events(organization_id,kind,event_key);
create or replace function public.member_care_enqueue(p_org uuid)
returns integer language plpgsql set search_path='' as $$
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
 from identities i join public.appointments a on a.customer_id=i.id and a.organization_id=p_org join public.member_care_rules r on r.organization_id=p_org and r.kind='appointment_reminder' and r.enabled
 where a.status='BOOKED' and a.starts_at>t
 and not exists(select 1 from public.line_automation_rules l where l.organization_id='org-the-enjoye' and l.enabled and (l.automation_type='appointment_reminder' or l.automation_id='appointment_reminder'))
 union all
 select r.kind,i.h,a.id::text,a.completed_at+make_interval(hours=>r.delay_hours),r.title,r.body,r.enabled_at
 from identities i join public.treatments a on a.customer_id=i.id and a.organization_id=p_org join public.member_care_rules r on r.organization_id=p_org and r.kind='post_treatment' and r.enabled
 where a.status='COMPLETED' and a.completed_at>=r.enabled_at
 union all
 select r.kind,i.h,a.id::text,((t at time zone 'Asia/Taipei')::date+r.local_time) at time zone 'Asia/Taipei',r.title,r.body,r.enabled_at
 from identities i join lateral (select z.id,z.follow_up from public.treatments z where z.organization_id=p_org and z.customer_id=i.id and z.status='COMPLETED' and z.completed_at is not null order by z.completed_at desc,z.id limit 1) a on true
 join public.member_care_rules r on r.organization_id=p_org and r.kind='next_care' and r.enabled
 where a.follow_up->>'suggestedDate'=to_char(t at time zone 'Asia/Taipei','YYYY-MM-DD')
 and not exists(select 1 from public.appointments b where b.organization_id=p_org and b.customer_id=i.id and b.status='BOOKED' and b.starts_at>t)
 union all
 select r.kind,i.h,i.id::text||':'||extract(year from t at time zone 'Asia/Taipei')::text,((t at time zone 'Asia/Taipei')::date+r.local_time) at time zone 'Asia/Taipei',r.title,r.body,r.enabled_at
 from identities i join public.member_care_rules r on r.organization_id=p_org and r.kind='birthday' and r.enabled
 where to_char(i.birthday,'MM-DD')=to_char(t at time zone 'Asia/Taipei','MM-DD')
 )
 select c.* from candidates c where c.due<=t and c.due>=greatest(c.enabled_at,t-interval '1 hour')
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
end $$;
revoke all on function public.member_care_enqueue(uuid) from public,anon,authenticated;
grant execute on function public.member_care_enqueue(uuid) to service_role;