create or replace function public.member_care_send_eligible(p_org uuid,p_campaign uuid,p_hash text) returns boolean language sql set search_path='' as $$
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
when 'appointment_reminder' then exists(select 1 from public.appointments a where a.organization_id=p_org and a.customer_id=c.id and a.id::text=e.event_key and a.status='BOOKED' and a.starts_at>now() and (a.starts_at at time zone 'Asia/Taipei')::date=(now() at time zone 'Asia/Taipei')::date+1) and not exists(select 1 from public.line_automation_rules z where z.organization_id='org-the-enjoye' and z.enabled and (z.automation_type='appointment_reminder' or z.automation_id='appointment_reminder'))
when 'post_treatment' then exists(select 1 from public.treatments a where a.organization_id=p_org and a.customer_id=c.id and a.id::text=e.event_key and a.status='COMPLETED' and a.completed_at>=r.enabled_at and a.completed_at+make_interval(hours=>r.delay_hours)<=now())
when 'next_care' then exists(select 1 from public.treatments a where a.organization_id=p_org and a.customer_id=c.id and a.id::text=e.event_key and a.status='COMPLETED' and a.follow_up->>'suggestedDate'=to_char(now() at time zone 'Asia/Taipei','YYYY-MM-DD') and a.id=(select z.id from public.treatments z where z.organization_id=p_org and z.customer_id=c.id and z.status='COMPLETED' and z.completed_at is not null order by z.completed_at desc,z.id limit 1)) and not exists(select 1 from public.appointments a where a.organization_id=p_org and a.customer_id=c.id and a.status='BOOKED' and a.starts_at>now())
when 'birthday' then e.event_key=c.id::text||':'||extract(year from now() at time zone 'Asia/Taipei')::text and to_char(c.birthday,'MM-DD')=to_char(now() at time zone 'Asia/Taipei','MM-DD')
else false end) end
$$;
revoke all on function public.member_care_send_eligible(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.member_care_send_eligible(uuid,uuid,text) to service_role;
CREATE OR REPLACE FUNCTION public.member_broadcast_claim(p_org uuid, p_id uuid, p_schedule boolean, p_pilot boolean)
 RETURNS TABLE(delivery_id uuid, claim_token uuid, endpoint text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare j public.member_broadcast_deliveries%rowtype;
begin
  select d.* into j from public.member_broadcast_deliveries d
  join public.member_broadcast_campaigns c on c.id=d.campaign_id and c.organization_id=d.organization_id
  where d.organization_id=p_org and c.status='running' and (p_id is null or c.id=p_id)
    and (c.mode='immediate' and not p_pilot or c.mode='scheduled' and p_schedule and not p_pilot
      or c.mode='pilot' and p_pilot and p_id is not null)
    and d.status in ('pending','retry') and d.due_at<=now()
  order by d.due_at,d.id limit 1 for update of d skip locked;
  if not found then return; end if;
  select s.endpoint into endpoint from public.member_broadcast_push_subscriptions s
    where s.id=j.subscription_id and s.organization_id=p_org and s.line_subject_hash=j.subject_hash;
  if endpoint is null or not public.member_care_send_eligible(p_org,j.campaign_id,j.subject_hash) or (case when p_pilot then public.member_broadcast_pilot_eligible(p_org,j.subject_hash) and exists(select 1 from public.member_broadcast_campaigns c where c.id=j.campaign_id and c.mode='pilot' and c.title='手機推播測試' and c.body='這是您指定的 THE ENJOYE 推播測試。') else public.member_broadcast_eligible(p_org,j.subject_hash) end) is not true then
    update public.member_broadcast_deliveries set status='expired',processed_at=now() where id=j.id;
    return;
  end if;
  claim_token:=gen_random_uuid();
  delivery_id:=j.id;
  update public.member_broadcast_deliveries set status='sending',lease=claim_token,attempts=attempts+1,
    due_at=clock_timestamp()+interval '2 minutes' where id=j.id;
  return next;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.member_broadcast_start(p_org uuid, p_id uuid, p_schedule boolean, p_pilot boolean, p_push boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare c public.member_broadcast_campaigns%rowtype;
begin
  select * into c from public.member_broadcast_campaigns b
    where b.organization_id=p_org and b.status='pending' and b.scheduled_at<=now()
      and (p_id is null or b.id=p_id)
      and (b.mode='immediate' and not p_pilot or b.mode='scheduled' and p_schedule and not p_pilot
           or b.mode='pilot' and p_pilot and p_id is not null)
    order by b.scheduled_at,b.id limit 1 for update skip locked;
  if not found then return null; end if;
  insert into public.member_broadcast_inbox(organization_id,line_subject_hash,campaign_id,title,body)
    select p_org,r.subject_hash,c.id,c.title,c.body from public.member_broadcast_recipients r
    where r.campaign_id=c.id and r.organization_id=p_org and public.member_care_send_eligible(p_org,c.id,r.subject_hash) and (case when p_pilot then public.member_broadcast_pilot_eligible(p_org,r.subject_hash) and c.title='手機推播測試' and c.body='這是您指定的 THE ENJOYE 推播測試。' else public.member_broadcast_eligible(p_org,r.subject_hash) end)
    on conflict(organization_id,line_subject_hash,campaign_id) do nothing;
  if p_push then
    insert into public.member_broadcast_deliveries(campaign_id,organization_id,subject_hash,subscription_id)
      select c.id,p_org,r.subject_hash,s.id from public.member_broadcast_inbox r0
      join public.member_broadcast_recipients r on r.campaign_id=r0.campaign_id and r.subject_hash=r0.line_subject_hash
      join public.member_broadcast_push_subscriptions s on s.organization_id=p_org and s.line_subject_hash=r.subject_hash
      where r.campaign_id=c.id and r.organization_id=p_org and r0.organization_id=p_org
       and (not p_pilot or 2>=(select count(*) from public.member_broadcast_push_subscriptions d0
          where d0.organization_id=p_org and d0.line_subject_hash=r.subject_hash))
      on conflict(campaign_id,subscription_id) do nothing;
  end if;
  update public.member_broadcast_campaigns b set
    status=case when exists(select 1 from public.member_broadcast_deliveries d where d.campaign_id=c.id) then 'running' else 'completed' end,
    started_at=now(),
    completed_at=case when not exists(select 1 from public.member_broadcast_deliveries d where d.campaign_id=c.id) then now() end,
    inbox_count=(select count(*) from public.member_broadcast_inbox i where i.campaign_id=c.id and i.organization_id=p_org),
    no_device_count=(select count(*) from public.member_broadcast_inbox i where i.campaign_id=c.id and i.organization_id=p_org
      and not exists(select 1 from public.member_broadcast_push_subscriptions s where s.organization_id=p_org and s.line_subject_hash=i.line_subject_hash))
    where b.id=c.id;
  return c.id;
end;
$function$
;
