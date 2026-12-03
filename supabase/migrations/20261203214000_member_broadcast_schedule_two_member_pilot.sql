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
  if endpoint is null or (exists(select 1 from public.member_broadcast_campaigns c where c.id=j.campaign_id and c.mode='scheduled') and not exists(select 1 from public.line_member_profiles p where p.id in ('50d5d03a-853c-43ba-8735-5dd3f323e2c9'::uuid,'14df58c7-41f8-470e-a2d4-b69e1b785573'::uuid) and p.line_subject_hash=j.subject_hash)) or (case when p_pilot then public.member_broadcast_pilot_eligible(p_org,j.subject_hash) and exists(select 1 from public.member_broadcast_campaigns c where c.id=j.campaign_id and c.mode='pilot' and c.title='手機推播測試' and c.body='這是您指定的 THE ENJOYE 推播測試。') else public.member_broadcast_eligible(p_org,j.subject_hash) end) is not true then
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
CREATE OR REPLACE FUNCTION public.member_broadcast_create(p_id uuid, p_org uuid, p_actor text, p_title text, p_body text, p_mode text, p_at timestamp with time zone, p_subjects text[])
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare recipient_count integer;
begin
  if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid or
     coalesce(cardinality(p_subjects),0) not between 1 and 500 or
     p_mode not in ('immediate','scheduled','pilot') or
     (p_mode='pilot' and cardinality(p_subjects)<>1) then return false; end if;
  if exists(select 1 from unnest(p_subjects) h where (case when p_mode='pilot' then public.member_broadcast_pilot_eligible(p_org,h) and p_title='手機推播測試' and p_body='這是您指定的 THE ENJOYE 推播測試。' else public.member_broadcast_eligible(p_org,h) end) is not true) then return false; end if;
  if p_mode='scheduled' and (cardinality(p_subjects) not between 1 and 2 or exists(select 1 from unnest(p_subjects) h where not exists(select 1 from public.line_member_profiles p where p.id in ('50d5d03a-853c-43ba-8735-5dd3f323e2c9'::uuid,'14df58c7-41f8-470e-a2d4-b69e1b785573'::uuid) and p.line_subject_hash=h))) then return false; end if;
  if p_mode='pilot' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('member_broadcast_pilot:'||p_org::text,0));
    if exists(select 1 from public.member_broadcast_campaigns
      where organization_id=p_org and mode='pilot' and created_at>clock_timestamp()-interval '1 minute' and id<>p_id) then
      return false;
    end if;
  end if;
  select count(distinct h) into recipient_count from unnest(p_subjects) h;
  insert into public.member_broadcast_campaigns(id,organization_id,created_by,title,body,mode,scheduled_at,expected_count)
  values(p_id,p_org,p_actor,p_title,p_body,p_mode,
    case when p_mode='scheduled' then p_at when p_mode='pilot' then date_trunc('minute',now()) else now() end,recipient_count)
  on conflict do nothing;
  if not found then return exists(select 1 from public.member_broadcast_campaigns c where c.id=p_id and c.organization_id=p_org and c.created_by=p_actor); end if;
  insert into public.member_broadcast_recipients(campaign_id,organization_id,subject_hash)
    select distinct p_id,p_org,h from unnest(p_subjects) h;
  return true;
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
    where r.campaign_id=c.id and r.organization_id=p_org and (c.mode<>'scheduled' or exists(select 1 from public.line_member_profiles p where p.id in ('50d5d03a-853c-43ba-8735-5dd3f323e2c9'::uuid,'14df58c7-41f8-470e-a2d4-b69e1b785573'::uuid) and p.line_subject_hash=r.subject_hash)) and (case when p_pilot then public.member_broadcast_pilot_eligible(p_org,r.subject_hash) and c.title='手機推播測試' and c.body='這是您指定的 THE ENJOYE 推播測試。' else public.member_broadcast_eligible(p_org,r.subject_hash) end)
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