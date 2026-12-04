begin;

create table public.special_activity_qualification_versions (
  activity_id uuid not null references public.special_activity_designs(id),
  version integer not null check (version > 0),
  created_at timestamptz not null default now(),
  created_by text not null check (length(btrim(created_by)) between 1 and 200),
  configuration jsonb not null check (jsonb_typeof(configuration)='object' and octet_length(configuration::text)<=20000),
  primary key(activity_id,version)
);
alter table public.special_activity_qualification_versions enable row level security;
revoke all on public.special_activity_qualification_versions from public,anon,authenticated,service_role;

create function public.special_activity_qualification_read(p_org uuid,p_activity uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object('version',v.version,'configuration',v.configuration,'createdAt',v.created_at)
 from public.special_activity_qualification_versions v where v.activity_id=a.id order by v.version desc limit 1),
 '{"version":0,"configuration":null}'::jsonb)
 from public.special_activity_designs a where a.id=p_activity and a.organization_id=p_org;
$$;

create function public.special_activity_qualification_save(
 p_org uuid,p_activity uuid,p_expected integer,p_actor text,p_config jsonb
) returns integer language plpgsql security definer set search_path='' as $$
declare current_version integer;
begin
 if p_expected is null or p_expected<0 or coalesce(length(btrim(p_actor)),0) not between 1 and 200
  or jsonb_typeof(p_config) is distinct from 'object'
  or coalesce(p_config->>'mode','') not in ('manual','automatic','mixed')
  or coalesce(p_config->>'logic','') not in ('AND','OR')
  or jsonb_typeof(p_config->'conditions') is distinct from 'array'
  then return null; end if;
 if jsonb_array_length(p_config->'conditions') not between 1 and 12 then return null; end if;
 perform a.id from public.special_activity_designs a where a.id=p_activity and a.organization_id=p_org and a.status<>'archived' for update;
 if not found then return null; end if;
 select coalesce(max(v.version),0) into current_version from public.special_activity_qualification_versions v where v.activity_id=p_activity;
 if current_version<>p_expected then return null; end if;
 insert into public.special_activity_qualification_versions(activity_id,version,created_by,configuration)
 values(p_activity,current_version+1,btrim(p_actor),p_config);
 return current_version+1;
end;
$$;

revoke all on function public.special_activity_qualification_read(uuid,uuid),public.special_activity_qualification_save(uuid,uuid,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.special_activity_qualification_read(uuid,uuid),public.special_activity_qualification_save(uuid,uuid,integer,text,jsonb) to service_role;
commit;
