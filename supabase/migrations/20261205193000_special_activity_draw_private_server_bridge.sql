begin;

-- Server-only bridge for the already validated LINE-authenticated member API.
-- The privileged implementation stays outside Supabase's exposed API schemas.
create schema if not exists special_activity_internal;
revoke all on schema special_activity_internal from public, anon, authenticated, service_role;
grant usage on schema special_activity_internal to service_role;

create function special_activity_internal.draw_for_verified_server(
  p_activity uuid, p_member text, p_request uuid
) returns public.special_activity_draw_records
language plpgsql security definer set search_path = '' as $function$
declare
  jwt_role text;
begin
  jwt_role := pg_catalog.coalesce(
    pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
    pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
  if jwt_role is distinct from 'service_role' then
    raise exception 'special_activity_server_role_required' using errcode = '42501';
  end if;
  return public.special_activity_draw_review(p_activity, p_member, p_request);
end;
$function$;
revoke all on function special_activity_internal.draw_for_verified_server(uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function special_activity_internal.draw_for_verified_server(uuid,text,uuid)
  to service_role;

-- Public Data API entrypoint runs as its caller, *not* as postgres.
-- Only the server-side service key can reach the private implementation.
create function public.special_activity_draw_server_only(
  p_activity uuid, p_member text, p_request uuid
) returns public.special_activity_draw_records
language sql security invoker set search_path = '' as $function$
  select special_activity_internal.draw_for_verified_server(p_activity,p_member,p_request);
$function$;
revoke all on function public.special_activity_draw_server_only(uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.special_activity_draw_server_only(uuid,text,uuid)
  to service_role;

commit;
