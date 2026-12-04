begin;

create table public.special_activity_grant_audit (
  request_id uuid primary key,
  activity_id uuid not null references public.special_activity_designs(id),
  member_id text not null,
  actor_id text not null check(length(btrim(actor_id)) between 1 and 200),
  reason text not null check(length(btrim(reason)) between 1 and 500),
  quantity integer not null check(quantity between 1 and 100),
  created_at timestamptz not null default now()
);
create index special_activity_grant_audit_activity on public.special_activity_grant_audit(activity_id,created_at desc);
alter table public.special_activity_grant_audit enable row level security;
revoke all on public.special_activity_grant_audit from public,anon,authenticated,service_role;

alter table public.special_activity_draw_records
  add column redeemed_at timestamptz,
  add column redeemed_by text,
  add column redemption_reason text,
  add constraint special_activity_redemption_audit
    check ((redeemed_at is null and redeemed_by is null and redemption_reason is null)
        or (redeemed_at is not null and length(btrim(redeemed_by)) between 1 and 200
            and length(btrim(redemption_reason)) between 1 and 500
            and redeemed_by is not null and redemption_reason is not null));

create function public.special_activity_grant_audited(
  p_org uuid,p_activity uuid,p_member text,p_request uuid,p_quantity integer,p_actor text,p_reason text
) returns public.special_activity_entitlements
language plpgsql security definer set search_path='' as $$
declare
  a public.special_activity_designs%rowtype;
  e public.special_activity_entitlements%rowtype;
  entry public.special_activity_grant_audit%rowtype;
  cap integer;
begin
  if p_request is null or p_quantity is null or p_quantity not between 1 and 100
     or coalesce(length(btrim(p_actor)),0) not between 1 and 200
     or coalesce(length(btrim(p_reason)),0) not between 1 and 500
     or coalesce(length(btrim(p_member)),0) not between 1 and 200 then raise exception 'invalid_grant'; end if;
  select * into a from public.special_activity_designs where organization_id=p_org and id=p_activity for update;
  if not found then raise exception 'activity_not_found'; end if;
  select * into entry from public.special_activity_grant_audit where request_id=p_request;
  if found then
    if (entry.activity_id,entry.member_id,entry.quantity,entry.actor_id,entry.reason)
      is distinct from (p_activity,p_member,p_quantity,btrim(p_actor),btrim(p_reason))
    then raise exception 'grant_key_conflict'; end if;
    select * into strict e from public.special_activity_entitlements where activity_id=p_activity and member_id=p_member;
    return e;
  end if;
  if a.status<>'published' or a.published_design->>'eligibility' is distinct from 'manual' then
    raise exception 'manual_grant_not_allowed';
  end if;
  if nullif(a.published_design->>'endsAt','') is not null and
     now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'ended'; end if;
  cap:=least(100,coalesce((a.published_design->>'maxEntries')::integer,1));
  if p_quantity>cap then raise exception 'entry_limit'; end if;
  insert into public.special_activity_entitlements as current_rights(activity_id,member_id,grant_key,granted)
    values(p_activity,p_member,p_request,p_quantity)
    on conflict(activity_id,member_id) do update set granted=current_rights.granted+excluded.granted
    where current_rights.granted+excluded.granted<=cap
    returning * into e;
  if not found then raise exception 'entry_limit'; end if;
  insert into public.special_activity_grant_audit(request_id,activity_id,member_id,actor_id,reason,quantity)
  values(p_request,p_activity,p_member,btrim(p_actor),btrim(p_reason),p_quantity);
  return e;
end;
$$;

-- Manual fulfillment records only. This routine cannot modify any wallet or checkout.
create function public.special_activity_redeem_manual_review(p_org uuid,p_draw uuid,p_actor text,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(length(btrim(p_actor)),0) not between 1 and 200
     or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then return false; end if;
  update public.special_activity_draw_records d set
    redeemed_at=clock_timestamp(),redeemed_by=btrim(p_actor),redemption_reason=btrim(p_reason)
  from public.special_activity_designs a
  where a.id=d.activity_id and a.organization_id=p_org and d.id=p_draw and d.redeemed_at is null;
  return found;
end;
$$;

create function public.special_activity_operations_summary(p_org uuid,p_activity uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'members',(select count(*) from public.special_activity_entitlements e where e.activity_id=a.id),
    'granted',(select coalesce(sum(e.granted),0) from public.special_activity_entitlements e where e.activity_id=a.id),
    'used',(select coalesce(sum(e.used),0) from public.special_activity_entitlements e where e.activity_id=a.id),
    'auditedGrants',(select count(*) from public.special_activity_grant_audit g where g.activity_id=a.id),
    'redeemed',(select count(*) from public.special_activity_draw_records d where d.activity_id=a.id and d.redeemed_at is not null),
    'awaitingRedemption',(select count(*) from public.special_activity_draw_records d where d.activity_id=a.id and d.redeemed_at is null),
    'prizes',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'remaining',p.remaining,'drawn',
      (select count(*) from public.special_activity_draw_records d where d.prize_id=p.id and d.activity_id=a.id))
      order by p.name,p.id) from public.special_activity_prize_inventory p where p.activity_id=a.id),'[]'::jsonb))
  from public.special_activity_designs a where a.organization_id=p_org and a.id=p_activity;
$$;

revoke all on function public.special_activity_grant_audited(uuid,uuid,text,uuid,integer,text,text),
  public.special_activity_redeem_manual_review(uuid,uuid,text,text),
  public.special_activity_operations_summary(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_operations_summary(uuid,uuid) to service_role;
grant select(activity_id,member_id,granted,used) on public.special_activity_entitlements to service_role;
grant select(id,activity_id,member_id,prize_name,created_at,redeemed_at) on public.special_activity_draw_records to service_role;

-- Presentation edits must leave the initialized pool and published terms intact.
create or replace function public.special_activity_guard_published_review()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  visual_keys text[] := array['drawEnabled','title','subtitle','button','color','cover',
    'background','bag','character','animation','audio','count','columns','sortOrder'];
begin
  if exists(select 1 from public.special_activity_prize_inventory where activity_id=old.id)
    and (new.organization_id is distinct from old.organization_id or
         (new.published_design - visual_keys) is distinct from (old.published_design - visual_keys)) then
    raise exception 'initialized_activity_snapshot_locked';
  end if;
  return new;
end;
$$;

commit;
