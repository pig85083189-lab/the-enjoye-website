begin;
create or replace function public.booking_addon_replace_eligibility(p_org uuid,p_addon uuid,p_all boolean,p_services uuid[],p_staff jsonb)
returns void language plpgsql set search_path='' as $fn$
declare v_app text;
begin
 if p_all is null or p_services is null or cardinality(p_services)>500 or p_staff is null or jsonb_typeof(p_staff)<>'array' or jsonb_array_length(p_staff)>500 then raise exception 'INVALID_ELIGIBILITY'; end if;
 select app_id into v_app from public.organizations where id=p_org;
 if v_app is null then raise exception 'INVALID_ORG'; end if;
 perform 1 from public.booking_addons where organization_id=p_org and id=p_addon for update;
 if not found then raise exception 'INVALID_ADDON'; end if;
 if exists(select 1 from unnest(p_services) s(id) where s.id is null or not exists(select 1 from public.services x where x.id=s.id and x.organization_id=p_org and x.is_active)) then raise exception 'INVALID_SERVICE'; end if;
 if exists(select 1 from jsonb_to_recordset(p_staff) s(location_id text,staff_id text) where s.location_id is null or s.staff_id is null or not exists(select 1 from public.staff_auth_memberships m join public.staff_auth_membership_locations l on l.membership_id=m.id where m.organization_id=v_app and m.user_id=s.staff_id and m.is_active and m.role::text in ('STAFF','OWNER') and l.location_id=s.location_id)) then raise exception 'INVALID_STAFF'; end if;
 update public.booking_addons set all_services=p_all where organization_id=p_org and id=p_addon;
 delete from public.booking_addon_services where organization_id=p_org and addon_id=p_addon;
 insert into public.booking_addon_services select distinct p_org,p_addon,s.id from unnest(p_services) s(id) where not p_all;
 delete from public.booking_addon_staff where organization_id=p_org and addon_id=p_addon;
 insert into public.booking_addon_staff select distinct p_org,p_addon,s.location_id,s.staff_id from jsonb_to_recordset(p_staff) s(location_id text,staff_id text);
end;
$fn$;
revoke all on function public.booking_addon_replace_eligibility(uuid,uuid,boolean,uuid[],jsonb) from public,anon,authenticated;
grant execute on function public.booking_addon_replace_eligibility(uuid,uuid,boolean,uuid[],jsonb) to service_role;
commit;
