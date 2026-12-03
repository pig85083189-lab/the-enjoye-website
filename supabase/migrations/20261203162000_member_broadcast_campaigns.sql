begin;

create table public.member_broadcast_campaigns (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  created_by text not null,
  title text not null check (char_length(title) between 1 and 80),
  body text not null check (char_length(body) between 1 and 500),
  mode text not null check (mode in ('immediate','scheduled','pilot')),
  status text not null default 'pending' check (status in ('pending','running','completed','cancelled')),
  scheduled_at timestamptz not null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  expected_count integer not null check (expected_count between 1 and 500),
  inbox_count integer not null default 0,
  no_device_count integer not null default 0,
  unique(id,organization_id)
);
create index member_broadcast_campaigns_due on public.member_broadcast_campaigns(organization_id,status,scheduled_at);
create unique index member_broadcast_pilot_minute on public.member_broadcast_campaigns
  (organization_id,scheduled_at) where mode='pilot';
create table public.member_broadcast_recipients (
  campaign_id uuid not null,
  organization_id uuid not null,
  subject_hash text not null check(subject_hash ~ '^[0-9a-f]{64}$'),
  primary key(campaign_id,subject_hash),
  foreign key(campaign_id,organization_id) references public.member_broadcast_campaigns(id,organization_id)
);
create table public.member_broadcast_deliveries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null,
  organization_id uuid not null,
  subject_hash text not null,
  subscription_id uuid not null,
  status text not null default 'pending' check(status in ('pending','sending','retry','accepted','failed','expired','uncertain')),
  attempts integer not null default 0,
  due_at timestamptz not null default now(),
  lease uuid,
  processed_at timestamptz,
  unique(campaign_id,subscription_id),
  foreign key(campaign_id,organization_id) references public.member_broadcast_campaigns(id,organization_id),
  foreign key(campaign_id,subject_hash) references public.member_broadcast_recipients(campaign_id,subject_hash)
);
create index member_broadcast_deliveries_due on public.member_broadcast_deliveries(organization_id,status,due_at);

alter table public.member_broadcast_campaigns enable row level security;
alter table public.member_broadcast_recipients enable row level security;
alter table public.member_broadcast_deliveries enable row level security;
revoke all on public.member_broadcast_campaigns,public.member_broadcast_recipients,public.member_broadcast_deliveries from public,anon,authenticated;
grant select,insert,update on public.member_broadcast_campaigns,public.member_broadcast_recipients,public.member_broadcast_deliveries to service_role;

create function public.member_broadcast_eligible(p_org uuid,p_hash text)
returns boolean language sql stable set search_path='' as $$
 select p_org='62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid
   and p_hash ~ '^[0-9a-f]{64}$'
   and not exists(select 1 from public.line_customer_bindings b
     where b.organization_id='org-the-enjoye' and b.line_user_id_hash=p_hash
       and (b.status in ('blocked','unbound') or b.blocked_at is not null or b.unbound_at is not null));
$$;

create function public.member_broadcast_audience(p_org uuid,p_subjects text[])
returns table(subject_hash text, has_device boolean)
language sql stable set search_path='' as $$
 select distinct h, exists(select 1 from public.member_broadcast_push_subscriptions s
   where s.organization_id=p_org and s.line_subject_hash=h)
 from unnest(p_subjects) h where public.member_broadcast_eligible(p_org,h);
$$;

create function public.member_broadcast_create(p_id uuid,p_org uuid,p_actor text,p_title text,p_body text,
 p_mode text,p_at timestamptz,p_subjects text[])
returns boolean language plpgsql set search_path='' as $$
declare recipient_count integer;
begin
  if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid or
     coalesce(cardinality(p_subjects),0) not between 1 and 500 or
     p_mode not in ('immediate','scheduled','pilot') or
     (p_mode='pilot' and cardinality(p_subjects)<>1) then return false; end if;
  if exists(select 1 from unnest(p_subjects) h where public.member_broadcast_eligible(p_org,h) is not true) then return false; end if;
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
$$;

create function public.member_broadcast_start(p_org uuid,p_id uuid,p_schedule boolean,p_pilot boolean,p_push boolean)
returns uuid language plpgsql set search_path='' as $$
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
       and (not p_pilot or 1=(select count(*) from public.member_broadcast_push_subscriptions d0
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
$$;

create function public.member_broadcast_cancel(p_org uuid,p_id uuid)
returns boolean language plpgsql set search_path='' as $$
begin
  update public.member_broadcast_campaigns set status='cancelled',completed_at=now()
    where id=p_id and organization_id=p_org and status='pending' and mode='scheduled';
  return found;
end;
$$;

create function public.member_broadcast_claim(p_org uuid,p_id uuid,p_schedule boolean,p_pilot boolean)
returns table(delivery_id uuid, claim_token uuid, endpoint text)
language plpgsql set search_path='' as $$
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
  if endpoint is null or public.member_broadcast_eligible(p_org,j.subject_hash) is not true then
    update public.member_broadcast_deliveries set status='expired',processed_at=now() where id=j.id;
    return;
  end if;
  claim_token:=gen_random_uuid();
  delivery_id:=j.id;
  update public.member_broadcast_deliveries set status='sending',lease=claim_token,attempts=attempts+1,
    due_at=clock_timestamp()+interval '2 minutes' where id=j.id;
  return next;
end;
$$;

create function public.member_broadcast_finish(p_org uuid,p_delivery uuid,p_lease uuid,p_result text)
returns boolean language plpgsql set search_path='' as $$
declare j public.member_broadcast_deliveries%rowtype;
begin
  if p_result is null or p_result not in ('accepted','expired','retry','failed','uncertain') then return false; end if;
  update public.member_broadcast_deliveries d set
    status=case when p_result='retry' and d.attempts>=3 then 'failed' else p_result end,
    lease=null,processed_at=now(),due_at=now()+d.attempts*interval '5 minutes'
    where d.organization_id=p_org and d.id=p_delivery and d.lease=p_lease and d.status='sending'
    returning d.* into j;
  if not found then return false; end if;
  if p_result='expired' then
    delete from public.member_broadcast_push_subscriptions s
      where s.id=j.subscription_id and s.organization_id=p_org and s.line_subject_hash=j.subject_hash;
  end if;
  return true;
end;
$$;

create function public.member_broadcast_settle(p_org uuid)
returns void language plpgsql set search_path='' as $$
begin
  update public.member_broadcast_deliveries set status='uncertain',lease=null,processed_at=now()
    where organization_id=p_org and status='sending' and due_at<now();
  update public.member_broadcast_campaigns c set status='completed',completed_at=now()
    where c.organization_id=p_org and c.status='running' and not exists(
      select 1 from public.member_broadcast_deliveries d where d.campaign_id=c.id
       and d.organization_id=p_org and d.status in ('pending','retry','sending'));
end;
$$;

create function public.member_broadcast_history(p_org uuid,p_offset integer,p_scheduled boolean)
returns table(id uuid,title text,actor text,mode text,status text,scheduled_at timestamptz,created_at timestamptz,
  started_at timestamptz,expected_count integer,inbox_count integer,no_device_count integer,
  accepted bigint,failed bigint,retry bigint,uncertain bigint)
language sql stable set search_path='' as $$
 select c.id,c.title,c.created_by,c.mode,c.status,c.scheduled_at,c.created_at,c.started_at,
 c.expected_count,c.inbox_count,c.no_device_count,
 count(d.id) filter(where d.status='accepted'),count(d.id) filter(where d.status in ('failed','expired')),
 count(d.id) filter(where d.status='retry'),count(d.id) filter(where d.status='uncertain')
 from public.member_broadcast_campaigns c left join public.member_broadcast_deliveries d
   on d.campaign_id=c.id and d.organization_id=c.organization_id
 where c.organization_id=p_org and (not p_scheduled or c.mode='scheduled') group by c.id order by c.created_at desc,c.id desc limit 26 offset greatest(0,p_offset);
$$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace='public'::regnamespace
    and p.proname in ('member_broadcast_eligible','member_broadcast_audience','member_broadcast_create',
      'member_broadcast_start','member_broadcast_cancel','member_broadcast_claim','member_broadcast_finish',
      'member_broadcast_settle','member_broadcast_history')
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end;
$$;
commit;
