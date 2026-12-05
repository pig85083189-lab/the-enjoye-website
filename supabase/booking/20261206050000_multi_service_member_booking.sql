begin;

create table public.booking_appointment_services (
  appointment_id uuid not null references public.appointments(id),
  service_id uuid not null references public.services(id),
  position integer not null check (position > 0),
  name_snapshot text not null,
  price_minor bigint not null check (price_minor >= 0),
  duration_minutes integer not null check (duration_minutes > 0),
  primary key (appointment_id, position),
  unique (appointment_id, service_id)
);
alter table public.booking_appointment_services enable row level security;
revoke all on public.booking_appointment_services from public, anon, authenticated;
grant select, insert on public.booking_appointment_services to service_role;

CREATE OR REPLACE FUNCTION public.member_booking_submit_services_v1(p_organization_id uuid, p_customer_id uuid, p_location_id uuid, p_service_ids uuid[], p_staff_id text, p_start timestamp with time zone, p_request_key uuid, p_fingerprint text, p_addon_ids uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 v_service_id uuid;
 v_services jsonb;
 v_existing public.member_booking_idempotency%rowtype;
 v_duration integer;
 v_extra integer;
 v_count integer;
 v_service_name text;
 v_appointment_id uuid;
 v_org_app_id text;
 v_location_app_id text;
 v_end timestamptz;
 v_staff_count integer;
 v_weekday integer;
 v_local_start timestamp;
 v_local_end timestamp;
 v_work_count integer;
 v_customer_name text;
 v_staff_name text;
begin
 if p_organization_id is null or p_customer_id is null or p_location_id is null
    or p_service_ids is null or cardinality(p_service_ids) not between 1 and 12
    or (select count(distinct id) from unnest(p_service_ids) as selected(id)) <> cardinality(p_service_ids) or p_request_key is null or p_staff_id is null
    or length(p_staff_id)=0 or length(p_staff_id)>128 or p_start is null
    or p_start<=now() or p_start>now()+interval '61 days'
    or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then
   raise exception 'INVALID_BOOKING_INPUT' using errcode='22023';
 end if;
 if p_addon_ids is null or cardinality(p_addon_ids)>20 or (select count(distinct x) from unnest(p_addon_ids) x)<>cardinality(p_addon_ids) then raise exception 'INVALID_ADDONS'; end if;
 v_service_id := p_service_ids[1];
 -- Validate a non-null fingerprint before acquiring any locks.
 -- Serialize same idempotency key across concurrent requests in this transaction.
 perform pg_catalog.pg_advisory_xact_lock(
   pg_catalog.hashtextextended(p_organization_id::text||':'||p_customer_id::text||':'||p_request_key::text,0)
 );
 select * into v_existing from public.member_booking_idempotency
 where organization_id=p_organization_id and customer_id=p_customer_id and request_key=p_request_key;
 if found then
   if v_existing.request_fingerprint<>p_fingerprint then
     raise exception 'IDEMPOTENCY_KEY_REUSED' using errcode='23505';
   end if;
   if (select coalesce(array_agg(addon_id order by addon_id), '{}'::uuid[]) from public.booking_appointment_addons where appointment_id=v_existing.appointment_id) is distinct from (select coalesce(array_agg(x order by x), '{}'::uuid[]) from unnest(p_addon_ids) x) then raise exception 'IDEMPOTENCY_ADDONS_MISMATCH'; end if;
   if (select array_agg(service_id order by position) from public.booking_appointment_services
       where appointment_id=v_existing.appointment_id) is distinct from p_service_ids then
     raise exception 'IDEMPOTENCY_SERVICES_MISMATCH';
   end if;
   return v_existing.appointment_id;
 end if;
 -- Hold the catalog rows used for duration and price snapshots through insertion.
 perform 1 from public.services where organization_id=p_organization_id
   and id=any(p_service_ids) order by id for share;
 select count(*), sum(s.duration_minutes),
   string_agg(s.name, '＋' order by selected.position),
   jsonb_agg(jsonb_build_object('service_id', s.id, 'name_snapshot', s.name,
     'price_minor', s.price_minor, 'duration_minutes', s.duration_minutes,
     'position', selected.position) order by selected.position)
 into v_count, v_duration, v_service_name, v_services
 from unnest(p_service_ids) with ordinality as selected(id, position)
 join public.services s on s.id=selected.id and s.organization_id=p_organization_id
 where s.is_active and s.duration_minutes between 1 and 480
   and s.price_minor >= 0 and s.currency = 'TWD';
 if v_count <> cardinality(p_service_ids) or v_duration > 480 then
   raise exception 'SERVICE_UNAVAILABLE' using errcode='22023';
 end if;
 if not exists(select 1 from public.customers where id=p_customer_id and organization_id=p_organization_id and status='ACTIVE')
    or not exists(select 1 from public.locations where id=p_location_id and organization_id=p_organization_id and is_active=true) then
   raise exception 'SCOPE_UNAVAILABLE' using errcode='22023';
 end if;
 -- Canonical UUID-to-legacy app_id mapping must be unique and nonempty.
 select o.app_id,l.app_id into v_org_app_id,v_location_app_id
 from public.organizations o join public.locations l
   on l.organization_id=o.id and l.id=p_location_id and l.is_active=true
 where o.id=p_organization_id;
 if v_org_app_id is null or v_org_app_id='' or v_location_app_id is null or v_location_app_id='' then
   raise exception 'TENANT_MAPPING_UNAVAILABLE' using errcode='22023';
 end if;
 -- Serialize qualification edits and new member bookings using the same key.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text||':'||v_location_app_id||':'||p_staff_id,0));
 if exists (
   select 1 from unnest(p_service_ids) as selected(id)
   where not exists (select 1 from public.booking_staff_service_qualifications q
     where q.organization_id=p_organization_id and q.location_id=v_location_app_id
       and q.staff_id=p_staff_id and q.service_id=selected.id)
 ) then
   raise exception 'STAFF_SERVICE_NOT_QUALIFIED' using errcode='22023';
 end if;
 perform 1 from public.booking_addons where organization_id=p_organization_id and id=any(p_addon_ids) order by id for update;
 select count(*),coalesce(sum(a.duration_minutes),0) into v_count,v_extra from public.booking_addons a where a.organization_id=p_organization_id and a.id=any(p_addon_ids) and a.is_active and a.online_enabled and (a.all_services or exists(select 1 from public.booking_addon_services s where s.organization_id=p_organization_id and s.addon_id=a.id and s.service_id=any(p_service_ids))) and exists(select 1 from public.booking_addon_staff s where s.organization_id=p_organization_id and s.addon_id=a.id and s.location_id=v_location_app_id and s.staff_id=p_staff_id);
 if v_count<>cardinality(p_addon_ids) or v_duration+v_extra>480 then raise exception 'ADDON_UNAVAILABLE'; end if;
 v_duration:=v_duration+v_extra;
 v_end:=p_start+pg_catalog.make_interval(mins=>v_duration);
 -- The same staff identity must have exactly one active STAFF or OWNER membership in this location.
 select count(*) into v_staff_count
 from public.staff_auth_memberships m
 join public.staff_auth_membership_locations ml on ml.membership_id=m.id
 where m.organization_id=v_org_app_id and ml.location_id=v_location_app_id
   and m.user_id=p_staff_id and m.role in ('STAFF','OWNER') and m.is_active=true;
 if v_staff_count<>1 then
   raise exception 'STAFF_MEMBERSHIP_UNVERIFIED' using errcode='22023';
 end if;
 -- Serialize booking attempts for the same staff across DIFFERENT request keys.
 -- This supplements, but never replaces, the EXCLUDE constraint. Other writers
 -- (Beauty OS, schedule/leave updates) do not yet participate in this lock.
 perform pg_catalog.pg_advisory_xact_lock(
   pg_catalog.hashtextextended(p_organization_id::text||':staff:'||p_staff_id,1)
 );
 -- A conservative overlap check. The database EXCLUDE constraint remains the
 -- final concurrency-safe guard. NO_SHOW is blocked here until policy is reconciled.
 if exists(
   select 1 from public.appointments a
   where a.organization_id=p_organization_id and a.staff_id=p_staff_id
     and a.status not in ('CANCELLED','NO_SHOW')
     and a.starts_at<v_end and a.ends_at>p_start
 ) then
   raise exception 'STAFF_TIME_CONFLICT' using errcode='23P01';
 end if;
 if exists(
   select 1 from public.booking_staff_breaks b
   where b.organization_id=v_org_app_id and b.location_id=v_location_app_id
     and b.staff_id=p_staff_id and b.starts_at<v_end and b.ends_at>p_start
 ) or exists(
   select 1 from public.booking_approved_staff_leave_v1 l
   where l.organization_id=v_org_app_id and l.location_id=v_location_app_id
     and l.staff_id=p_staff_id and l.starts_at<v_end and l.ends_at>p_start
 ) then
   raise exception 'STAFF_BREAK_OR_LEAVE' using errcode='22023';
 end if;
 -- Legacy leave has an unverified status contract. Any overlapping record
 -- blocks the draft until authoritative approval semantics are established.
 if exists(
   select 1 from public.booking_staff_time_off t
   where t.organization_id=v_org_app_id and t.location_id=v_location_app_id
     and t.staff_id=p_staff_id and t.start_at<v_end and t.end_at>p_start
 ) then
   raise exception 'LEGACY_LEAVE_UNVERIFIED' using errcode='22023';
 end if;
 -- Schedule proposal: interpret working-hours day_of_week as JS Sunday=0.
 -- This convention is NOT verified in TEST, so the final fail-closed gate stays.
 v_local_start:=p_start at time zone 'Asia/Taipei';
 v_local_end:=v_end at time zone 'Asia/Taipei';
 v_weekday:=extract(dow from v_local_start)::integer;
 if v_local_start::date<>v_local_end::date
    or extract(minute from v_local_start)::integer%30<>0
    or extract(second from v_local_start)<>0 then
   raise exception 'SLOT_OUTSIDE_SUPPORTED_SCHEDULE' using errcode='22023';
 end if;
 if exists(select 1 from public.booking_staff_recurring_breaks b where b.organization_id=v_org_app_id and b.location_id=v_location_app_id and b.staff_id=p_staff_id and (b.effective_from is null or b.effective_from<=v_local_start::date) and (b.effective_to is null or b.effective_to>=v_local_start::date) and b.start_time<v_local_end::time and b.end_time>v_local_start::time) then raise exception 'STAFF_RECURRING_BREAK'; end if;
 -- Multiple working-hours rows for one staff/day are ambiguous; reject.
 select count(*) into v_work_count from public.booking_staff_working_hours w
 where w.organization_id=v_org_app_id and w.location_id=v_location_app_id
   and w.staff_id=p_staff_id and w.day_of_week=v_weekday;
 if v_work_count<>1 then
   raise exception 'WORKING_HOURS_AMBIGUOUS' using errcode='22023';
 end if;
 if not exists(
   select 1 from public.booking_staff_working_hours w
   where w.organization_id=v_org_app_id and w.location_id=v_location_app_id
     and w.staff_id=p_staff_id and w.day_of_week=v_weekday and w.is_working=true
     and w.start_time is not null and w.end_time is not null
     and w.start_time<w.end_time
     and v_local_start::time>=w.start_time and v_local_end::time<=w.end_time
 ) then
   raise exception 'OUTSIDE_STAFF_WORKING_HOURS' using errcode='22023';
 end if;
 select nullif(pg_catalog.btrim(c.full_name),'') into v_customer_name from public.customers c where c.id=p_customer_id and c.organization_id=p_organization_id;
 select nullif(pg_catalog.btrim(m.display_name),'') into v_staff_name from public.staff_auth_memberships m join public.staff_auth_membership_locations ml on ml.membership_id=m.id where m.organization_id=v_org_app_id and ml.location_id=v_location_app_id and m.user_id=p_staff_id and m.is_active=true and m.role in ('STAFF','OWNER');
 if v_customer_name is null or v_staff_name is null then raise exception 'CALENDAR_DISPLAY_UNVERIFIED' using errcode='22023'; end if;
 -- Internal-only draft, no public API. Production submission remains disabled.
 insert into public.appointments(organization_id,customer_id,location_id,service_id,staff_id,starts_at,ends_at,status,duration_minutes,service_name_snapshot,app_id,customer_name_snapshot,staff_name_snapshot)
 values(p_organization_id,p_customer_id,p_location_id,v_service_id,p_staff_id,p_start,p_start+pg_catalog.make_interval(mins=>v_duration),'BOOKED',v_duration,v_service_name,'apt-member-'||pg_catalog.replace(p_request_key::text,'-',''),v_customer_name,v_staff_name)
 returning id into v_appointment_id;
 insert into public.booking_appointment_services
   (appointment_id, service_id, position, name_snapshot, price_minor, duration_minutes)
 select v_appointment_id, snapshot.service_id, snapshot.position, snapshot.name_snapshot,
   snapshot.price_minor, snapshot.duration_minutes
 from jsonb_to_recordset(v_services) as snapshot(
   service_id uuid, position integer, name_snapshot text, price_minor bigint, duration_minutes integer);
 insert into public.booking_appointment_addons(appointment_id,addon_id,name_snapshot,price_twd,duration_minutes) select v_appointment_id,id,name,price_twd,duration_minutes from public.booking_addons where organization_id=p_organization_id and id=any(p_addon_ids);
 insert into public.member_booking_idempotency(organization_id,customer_id,request_key,request_fingerprint,appointment_id)
 values(p_organization_id,p_customer_id,p_request_key,p_fingerprint,v_appointment_id);
 return v_appointment_id;
end;
$function$;
revoke all on function public.member_booking_submit_services_v1(uuid,uuid,uuid,uuid[],text,timestamptz,uuid,text,uuid[]) from public, anon, authenticated;
grant execute on function public.member_booking_submit_services_v1(uuid,uuid,uuid,uuid[],text,timestamptz,uuid,text,uuid[]) to service_role;
commit;
