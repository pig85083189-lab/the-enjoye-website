begin;

create table public.special_activity_top_up_approvals (
  activity_id uuid not null,
  version integer not null,
  organization_id uuid not null references public.organizations(id),
  approved_by text not null,
  approved_at timestamptz not null default clock_timestamp(),
  published_snapshot jsonb not null,
  pool_snapshots jsonb not null,
  primary key(activity_id,version),
  foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version)
);
alter table public.special_activity_top_up_approvals enable row level security;
revoke all on public.special_activity_top_up_approvals from public,anon,authenticated,service_role;

create function public.special_activity_top_up_approval_pools(p_org uuid,p_activity uuid,p_tiers jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare item jsonb; pool jsonb; result jsonb:='{}'; source uuid;
begin
  if not coalesce(public.special_activity_valid_top_up_tiers(p_org,p_activity,p_tiers),false) then
    raise exception 'top_up_approval_invalid_tiers' using errcode='23514';
  end if;
  for item in select value from jsonb_array_elements(p_tiers) loop
    if item->>'price' is distinct from '500' or item->>'perTransaction' is distinct from '1'
      or not exists(select from public.products p where p.id::text=item->>'productId'
        and p.id<>'5f915847-d724-44b9-b07e-06f94b1ef813' and p.organization_id=p_org
        and p.is_active and not p.tracks_inventory and p.currency='TWD' and p.price_minor=500)
    then raise exception 'top_up_approval_invalid_product' using errcode='23514'; end if;

    source:=(item->>'poolActivityId')::uuid;
    select a.draft->'prizePool' into pool from public.special_activity_designs a
      where a.id=source and a.organization_id=p_org and a.status='draft' and a.qualification_activated_at is null;
    if jsonb_typeof(pool) is distinct from 'array' or jsonb_array_length(pool) not between 1 and 50
      or exists(select from jsonb_array_elements(pool) prize
        where prize->'policy'->>'topUpOnly' is distinct from 'true'
          or prize->'policy'->>'type' is distinct from 'percent_coupon'
          or coalesce(prize->'policy'->>'amount','') !~ '^[1-9][0-9]?$'
          or coalesce(prize->>'stock','') !~ '^[1-9][0-9]{0,5}$'
          or coalesce(prize->>'weight','') !~ '^[1-9][0-9]{0,5}$')
    then raise exception 'top_up_approval_invalid_pool' using errcode='23514'; end if;
    result:=result||jsonb_build_object(source::text,pool);
  end loop;
  return result;
end;
$$;
revoke all on function public.special_activity_top_up_approval_pools(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create function public.special_activity_top_up_review_release(p_org uuid,p_activity uuid,p_version integer,p_updated_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; config jsonb; pools jsonb; tiers jsonb;
begin
  select * into a from public.special_activity_designs
    where id=p_activity and organization_id=p_org and status='published' and qualification_activated_at is null
      and p_activity<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and updated_at=p_updated_at;
  if not found then raise exception 'top_up_approval_version_conflict' using errcode='23514'; end if;
  select configuration into config from public.special_activity_qualification_versions where activity_id=p_activity
    and version=p_version and version=(select max(version) from public.special_activity_qualification_versions where activity_id=p_activity);
  if not found or config->>'checkoutActive' is distinct from 'false' or not (config ? 'topUpTiers') then
    raise exception 'top_up_approval_version_conflict' using errcode='23514';
  end if;
  if coalesce(a.published_design->>'title','')='' or length(btrim(coalesce(a.published_design->>'rules','')))=0 then
    raise exception 'top_up_approval_missing_terms' using errcode='23514';
  end if;
  pools:=public.special_activity_top_up_approval_pools(p_org,p_activity,config->'topUpTiers');
  select jsonb_agg(t.item||jsonb_build_object('productName',p.name,'pool',pools->(t.item->>'poolActivityId')) order by t.position)
    into tiers from jsonb_array_elements(config->'topUpTiers') with ordinality t(item,position)
    join public.products p on p.id::text=t.item->>'productId' and p.organization_id=p_org;
  return jsonb_build_object('version',p_version,'updated_at',a.updated_at,'rules',a.published_design->>'rules','tiers',tiers,
    'fingerprint',encode(extensions.digest(jsonb_build_array(a.published_design,config,pools)::text,'sha256'),'hex'));
end;
$$;
revoke all on function public.special_activity_top_up_review_release(uuid,uuid,integer,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_review_release(uuid,uuid,integer,timestamptz) to service_role;

create function public.special_activity_approve_top_up_release(
 p_org uuid,p_activity uuid,p_version integer,p_updated_at timestamptz,p_actor text,p_fingerprint text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; config jsonb; latest integer; pools jsonb; previous jsonb;
begin
  if coalesce(length(btrim(p_actor)),0) not between 1 and 200
    or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then
    raise exception 'top_up_approval_invalid_scope' using errcode='23514';
  end if;
  select * into a from public.special_activity_designs
    where id=p_activity and organization_id=p_org for update;
  if not found or a.updated_at is distinct from p_updated_at or a.status<>'published'
    or a.qualification_activated_at is not null then
    raise exception 'top_up_approval_version_conflict' using errcode='23514';
  end if;
  select version,configuration into latest,config from public.special_activity_qualification_versions
    where activity_id=p_activity order by version desc limit 1;
  if latest is distinct from p_version or config->>'checkoutActive' is distinct from 'false'
    or config->>'runtimeVersion' is distinct from '2' or config->>'mode' is distinct from 'automatic'
    or config ?| array['oilBag','courseBag'] or not (config ? 'topUpTiers') then
    raise exception 'top_up_approval_version_conflict' using errcode='23514';
  end if;
  if coalesce(a.published_design->>'title','')='' or length(btrim(coalesce(a.published_design->>'rules','')))=0 then
    raise exception 'top_up_approval_missing_terms' using errcode='23514';
  end if;
  if exists(select from public.special_activity_current_top_up_releases r where r.activity_id=p_activity and r.enabled) then
    raise exception 'top_up_approval_already_enabled' using errcode='23514';
  end if;
  perform p.id from public.special_activity_designs p
    where exists(select from jsonb_array_elements(config->'topUpTiers') t where t->>'poolActivityId'=p.id::text)
    order by p.id for share;
  pools:=public.special_activity_top_up_approval_pools(p_org,p_activity,config->'topUpTiers');
  if p_fingerprint is distinct from
    encode(extensions.digest(jsonb_build_array(a.published_design,config,pools)::text,'sha256'),'hex') then
    raise exception 'top_up_approval_preview_stale' using errcode='23514';
  end if;
  select jsonb_build_object('pools',r.pool_snapshots,'published',r.published_snapshot) into previous
    from public.special_activity_top_up_approvals r where r.activity_id=p_activity and r.version=p_version;
  if found and previous is distinct from jsonb_build_object('pools',pools,'published',a.published_design) then
    raise exception 'top_up_approval_new_version_required' using errcode='23514';
  end if;
  insert into public.special_activity_top_up_approvals(activity_id,version,organization_id,approved_by,published_snapshot,pool_snapshots)
    values(p_activity,p_version,p_org,btrim(p_actor),a.published_design,pools) on conflict do nothing;
  insert into public.special_activity_current_top_up_releases(activity_id,version,organization_id,enabled)
    values(p_activity,p_version,p_org,false)
    on conflict(activity_id) do update set version=excluded.version where not special_activity_current_top_up_releases.enabled;
  return jsonb_build_object('version',p_version,'salesEnabled',false);
end;
$$;
revoke all on function public.special_activity_approve_top_up_release(uuid,uuid,integer,timestamptz,text,text)
from public,anon,authenticated,service_role;
grant execute on function public.special_activity_approve_top_up_release(uuid,uuid,integer,timestamptz,text,text) to service_role;

-- Opening is deliberately separate. Any future enable also compares the
-- saved version, displayed terms and pool terms with the reviewed snapshot.
create function public.special_activity_guard_top_up_release_enable()
returns trigger language plpgsql set search_path='' as $$
declare snapshot public.special_activity_top_up_approvals%rowtype; a public.special_activity_designs%rowtype; config jsonb; latest integer;
begin
  if not new.enabled then return new; end if;
  select * into snapshot from public.special_activity_top_up_approvals
    where activity_id=new.activity_id and organization_id=new.organization_id and version=new.version;
  if not found then raise exception 'top_up_release_requires_approval' using errcode='23514'; end if;
  select * into a from public.special_activity_designs where id=new.activity_id and organization_id=new.organization_id for update;
  select version,configuration into latest,config from public.special_activity_qualification_versions where activity_id=new.activity_id order by version desc limit 1;
  perform p.id from public.special_activity_designs p where snapshot.pool_snapshots ? p.id::text order by p.id for share;
  if a.status is distinct from 'published' or a.qualification_activated_at is not null
    or latest is distinct from new.version or a.published_design is distinct from snapshot.published_snapshot
    or public.special_activity_top_up_approval_pools(new.organization_id,new.activity_id,config->'topUpTiers') is distinct from snapshot.pool_snapshots
  then raise exception 'top_up_release_approval_stale' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_top_up_release_enable() from public,anon,authenticated,service_role;
create trigger special_activity_guard_top_up_release_enable before insert or update
on public.special_activity_current_top_up_releases for each row execute function public.special_activity_guard_top_up_release_enable();

create function public.special_activity_guard_live_top_up_design()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.special_activity_current_top_up_releases r
    join public.special_activity_top_up_approvals a on a.activity_id=r.activity_id and a.version=r.version
    where r.enabled and ((r.activity_id=old.id and new.published_design is distinct from a.published_snapshot)
      or (a.pool_snapshots ? old.id::text and (new.status<>'draft' or new.qualification_activated_at is not null
        or new.draft->'prizePool' is distinct from a.pool_snapshots->old.id::text))))
  then raise exception 'top_up_release_snapshot_locked' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_live_top_up_design() from public,anon,authenticated,service_role;
create trigger special_activity_guard_live_top_up_design before update
on public.special_activity_designs for each row execute function public.special_activity_guard_live_top_up_design();
commit;
