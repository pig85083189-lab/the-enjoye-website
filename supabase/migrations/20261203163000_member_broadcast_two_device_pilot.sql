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
    where r.campaign_id=c.id and r.organization_id=p_org and public.member_broadcast_eligible(p_org,r.subject_hash)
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
