begin;
create or replace function public.special_activity_oil_release_manage(p_org uuid,p_activity uuid,p_version integer,p_updated timestamptz,p_actor text,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 design public.special_activity_designs%rowtype;
 sale public.special_activity_free_bag_releases%rowtype;
 cfg jsonb;
 latest integer;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false)
 or coalesce(p_action,'') not in ('lock','approve','enable','disable') then raise exception 'oil_release_action_invalid'; end if;
 select * into design from public.special_activity_designs where organization_id=p_org and id=p_activity for update;
 if not found then raise exception 'oil_release_activity_missing'; end if;
 select * into sale from public.special_activity_free_bag_releases where activity_id=p_activity for update;
 if found and (sale.organization_id<>p_org or sale.kind<>'oil') then raise exception 'oil_release_wrong_kind'; end if;
 if p_action='disable' then
  update public.special_activity_free_bag_releases set enabled=false where activity_id=p_activity and organization_id=p_org and kind='oil';
  return public.special_activity_oil_release_status(p_org,p_activity);
 end if;
 select version,configuration into latest,cfg from public.special_activity_qualification_versions where activity_id=p_activity order by version desc limit 1;
 if p_version is null or latest is distinct from p_version or design.updated_at is distinct from p_updated
 or design.status<>'published' or design.qualification_activated_at is not null or not coalesce(cfg ? 'oilBag',false)
 then raise exception 'oil_release_version_stale'; end if;
 if coalesce(sale.enabled,false) then raise exception 'oil_release_stop_first'; end if;
 if p_action in ('lock','enable') then
  insert into public.special_activity_oil_release_locks values(p_org,p_activity,p_version,p_updated,p_actor)
  on conflict(activity_id) do update set version=excluded.version,published_updated_at=excluded.published_updated_at,locked_by=excluded.locked_by
  where special_activity_oil_release_locks.organization_id=p_org;
 end if;
 if p_action in ('approve','enable') then
  if not exists(select from public.special_activity_oil_release_locks where organization_id=p_org and activity_id=p_activity
      and version=p_version and published_updated_at=p_updated) then raise exception 'oil_release_lock_required'; end if;
  perform public.special_activity_approve_oil_cart(p_org,p_activity,p_version,p_updated,p_actor);
  if p_action='enable' then
   insert into public.special_activity_free_bag_releases(activity_id,version,organization_id,kind,enabled)
   values(p_activity,p_version,p_org,'oil',true)
   on conflict(activity_id) do update set version=excluded.version,enabled=true
   where special_activity_free_bag_releases.organization_id=p_org and special_activity_free_bag_releases.kind='oil';
  end if;
 end if;
 return public.special_activity_oil_release_status(p_org,p_activity);
end;
$$;

commit;
