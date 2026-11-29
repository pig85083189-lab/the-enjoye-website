begin;
create or replace function public.booking_adjust_checkout_service(p_org uuid,p_appointment uuid,p_actor text,p_version timestamptz,p_request uuid,p_service uuid,p_addons uuid[],p_reason text)
returns jsonb language plpgsql set search_path='' as $$
declare a public.appointments%rowtype; s public.services%rowtype; oldrow jsonb; newrow jsonb; loc text; org text; mins int; extra int; n int; finish timestamptz; ls timestamp; le timestamp; prior public.booking_service_adjustment_history%rowtype; d public.checkout_drafts%rowtype; total bigint; old_service_type text;
begin
if p_request is null or p_version is null or p_actor is null or p_service is null or p_addons is null or cardinality(p_addons)>20 or (select count(distinct x) from unnest(p_addons) x)<>cardinality(p_addons) or length(coalesce(p_reason,''))>500 then raise exception 'INVALID_INPUT'; end if;
select * into a from public.appointments where id=p_appointment and organization_id=p_org for update;
if not found then raise exception 'APPOINTMENT_NOT_FOUND'; end if;
select o.app_id,l.app_id into org,loc from public.organizations o join public.locations l on l.organization_id=o.id where o.id=p_org and l.id=a.location_id and l.is_active;
if not exists(select 1 from public.staff_auth_memberships m join public.staff_auth_membership_locations ml on ml.membership_id=m.id where m.organization_id=org and ml.location_id=loc and m.user_id=p_actor and m.is_active and (m.role in ('OWNER','MANAGER','ADMIN') or (m.role='STAFF' and m.user_id=a.staff_id))) then raise exception 'FORBIDDEN'; end if;
select * into prior from public.booking_service_adjustment_history where appointment_id=a.id and request_id=p_request;
if found then
 if prior.reason<>coalesce(p_reason,'') or prior.actor_staff_id<>p_actor or prior.after_snapshot->>'service_id'<>p_service::text or (select array_agg(x order by x) from unnest(p_addons) x) is distinct from (select array_agg((x->>'addon_id')::uuid order by (x->>'addon_id')::uuid) from jsonb_array_elements(prior.after_snapshot->'addons') x) then raise exception 'REQUEST_REUSED'; end if;
 return prior.after_snapshot;
end if;
if a.updated_at is distinct from p_version or a.status not in ('BOOKED','CONFIRMED','ARRIVED','IN_SERVICE','COMPLETED') then raise exception 'STALE_OR_LOCKED'; end if;
select * into d from public.checkout_drafts where appointment_id=a.id and organization_id=p_org order by created_at limit 1 for update;
if d.id is null then raise exception 'CHECKOUT_NOT_OPEN'; end if;
if d.id is not null then
 -- Keep cross-database checkout editing disabled until finance-side fencing is installed.
 if current_setting('app.onsite_checkout_repricing_verified',true) is distinct from 'on' then raise exception 'CHECKOUT_ALREADY_OPEN'; end if;
 if a.status<>'COMPLETED' or d.status<>'OPEN' or (select count(*) from public.checkout_drafts where appointment_id=a.id)<>1 or (d.package_redemption is not null and d.package_redemption <> 'null'::jsonb) or exists(select 1 from public.checkout_payments where checkout_draft_id=d.id) or exists(select 1 from public.checkout_discounts where checkout_draft_id=d.id) or exists(select 1 from public.stored_value_debit_receipts where organization_id=p_org and checkout_app_id=d.app_id) or exists(select 1 from public.checkout_items where checkout_draft_id=d.id and (discount_amount_minor<>0 or quantity<>1 or not (type='SERVICE' or (type='CUSTOM' and reference_id like 'booking-addon:%')))) then raise exception 'CHECKOUT_ALREADY_OPEN'; end if;
end if;
-- Existing treatment content must not be relabelled as another service.
perform 1 from public.treatments where appointment_id=a.id and organization_id=p_org order by id for update;
if p_service<>a.service_id then
 if a.status='COMPLETED' or exists(select 1 from public.treatments t where t.appointment_id=a.id and (t.organization_id<>p_org or t.service_id<>a.service_id or not public.onsite_treatment_is_pristine(t))) or (select count(*) from public.treatments where appointment_id=a.id)>1 then raise exception 'SERVICE_ALREADY_STARTED'; end if;
 select service_type::text into old_service_type from public.services where id=a.service_id and organization_id=p_org;
end if;
perform pg_advisory_xact_lock(hashtextextended(p_org::text||':'||loc||':'||a.staff_id,0));
select * into s from public.services where id=p_service and organization_id=p_org and is_active for share;
if not found or not exists(select 1 from public.booking_staff_service_qualifications q where q.organization_id=p_org and q.location_id=loc and q.staff_id=a.staff_id and q.service_id=p_service) then raise exception 'SERVICE_UNAVAILABLE'; end if;
if p_service<>a.service_id and exists(select 1 from public.treatments where appointment_id=a.id) and (old_service_type is distinct from s.service_type::text or exists(select 1 from public.treatments t where t.appointment_id=a.id and t.template_type::text is distinct from s.service_type::text)) then raise exception 'SERVICE_ALREADY_STARTED'; end if;
perform 1 from public.booking_addons where organization_id=p_org and id=any(p_addons) order by id for update;
select count(*),coalesce(sum(b.duration_minutes),0) into n,extra from public.booking_addons b where b.organization_id=p_org and b.id=any(p_addons) and b.is_active and (b.all_services or exists(select 1 from public.booking_addon_services q where q.organization_id=p_org and q.addon_id=b.id and q.service_id=p_service)) and exists(select 1 from public.booking_addon_staff q where q.organization_id=p_org and q.addon_id=b.id and q.location_id=loc and q.staff_id=a.staff_id);
if n<>cardinality(p_addons) then raise exception 'ADDON_UNAVAILABLE'; end if;
select s.duration_minutes+coalesce(sum(coalesce(x.duration_minutes,b.duration_minutes)),0) into mins from public.booking_addons b left join public.booking_appointment_addons x on x.appointment_id=a.id and x.addon_id=b.id where b.id=any(p_addons);
if mins is null or mins not between 1 and 480 then raise exception 'INVALID_DURATION'; end if;
finish:=a.starts_at+make_interval(mins=>mins); ls:=a.starts_at at time zone 'Asia/Taipei'; le:=finish at time zone 'Asia/Taipei';
perform pg_advisory_xact_lock(hashtextextended(p_org::text||':staff:'||a.staff_id,1));
if a.status<>'COMPLETED' and exists(select 1 from public.appointments b where b.organization_id=p_org and b.staff_id=a.staff_id and b.id<>a.id and b.status not in ('CANCELLED','NO_SHOW') and b.starts_at<finish and b.ends_at>a.starts_at) then raise exception 'STAFF_TIME_CONFLICT'; end if;
if a.status<>'COMPLETED' and (ls::date<>le::date or not exists(select 1 from public.booking_staff_working_hours w where w.organization_id=org and w.location_id=loc and w.staff_id=a.staff_id and w.day_of_week=extract(dow from ls)::int and w.is_working and w.start_time<=ls::time and w.end_time>=le::time) or exists(select 1 from public.booking_staff_breaks b where b.organization_id=org and b.location_id=loc and b.staff_id=a.staff_id and b.starts_at<finish and b.ends_at>a.starts_at) or exists(select 1 from public.booking_approved_staff_leave_v1 b where b.organization_id=org and b.location_id=loc and b.staff_id=a.staff_id and b.starts_at<finish and b.ends_at>a.starts_at) or exists(select 1 from public.booking_staff_time_off b where b.organization_id=org and b.location_id=loc and b.staff_id=a.staff_id and b.start_at<finish and b.end_at>a.starts_at) or exists(select 1 from public.booking_staff_recurring_breaks b where b.organization_id=org and b.location_id=loc and b.staff_id=a.staff_id and (b.effective_from is null or b.effective_from<=ls::date) and (b.effective_to is null or b.effective_to>=ls::date) and b.start_time<le::time and b.end_time>ls::time)) then raise exception 'STAFF_SCHEDULE_CONFLICT'; end if;
oldrow:=jsonb_build_object('service_id',a.service_id,'service_name',a.service_name_snapshot,'duration_minutes',a.duration_minutes,'ends_at',a.ends_at,'addons',(select coalesce(jsonb_agg(to_jsonb(x) order by x.addon_id),'[]'::jsonb) from public.booking_appointment_addons x where x.appointment_id=a.id));
delete from public.booking_appointment_addons where appointment_id=a.id and not(addon_id=any(p_addons));
insert into public.booking_appointment_addons(appointment_id,addon_id,name_snapshot,price_twd,duration_minutes) select a.id,b.id,b.name,b.price_twd,b.duration_minutes from public.booking_addons b where b.organization_id=p_org and b.id=any(p_addons) on conflict(appointment_id,addon_id) do nothing;
if p_service<>a.service_id then
 update public.treatments set service_id=s.id,updated_at=clock_timestamp(),updated_by=p_actor where appointment_id=a.id and organization_id=p_org;
end if;
update public.appointments set service_id=s.id,service_name_snapshot=s.name,duration_minutes=case when a.status='COMPLETED' then a.duration_minutes else mins end,ends_at=case when a.status='COMPLETED' then a.ends_at else finish end,updated_at=clock_timestamp(),updated_by=p_actor where id=a.id returning * into a;
if d.id is not null then
 if s.price_minor is null or s.price_minor<0 then raise exception 'SERVICE_UNAVAILABLE'; end if;
 delete from public.checkout_items where checkout_draft_id=d.id and type='CUSTOM' and reference_id like 'booking-addon:%';
 insert into public.checkout_items(organization_id,checkout_draft_id,app_id,type,reference_id,name_snapshot,unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)
 select p_org,d.id,'cli-addon-'||replace(gen_random_uuid()::text,'-',''),'CUSTOM','booking-addon:'||addon_id::text,name_snapshot,price_twd,1,price_twd,0,price_twd,row_number() over(order by addon_id)::int from public.booking_appointment_addons where appointment_id=a.id;
 if (select count(*) from public.checkout_items where checkout_draft_id=d.id and type='SERVICE')<>1 then raise exception 'CHECKOUT_ALREADY_OPEN'; end if;
 update public.checkout_items set reference_id=s.app_id,name_snapshot=s.name,unit_price_minor=s.price_minor,line_subtotal_minor=s.price_minor,line_total_minor=s.price_minor where checkout_draft_id=d.id and type='SERVICE';
 select sum(line_total_minor) into total from public.checkout_items where checkout_draft_id=d.id;
 update public.checkout_drafts set subtotal_minor=total,total_minor=total,discount_total_minor=0,updated_at=clock_timestamp() where id=d.id;
end if;
newrow:=jsonb_build_object('service_id',s.id,'service_name',s.name,'duration_minutes',a.duration_minutes,'ends_at',a.ends_at,'updated_at',a.updated_at,'addons',(select coalesce(jsonb_agg(to_jsonb(x) order by x.addon_id),'[]'::jsonb) from public.booking_appointment_addons x where x.appointment_id=a.id));
insert into public.booking_service_adjustment_history(appointment_id,organization_id,actor_staff_id,request_id,before_snapshot,after_snapshot,reason) values(a.id,p_org,p_actor,p_request,oldrow,newrow,coalesce(p_reason,''));
return newrow;
end $$;
revoke all on function public.booking_adjust_checkout_service(uuid,uuid,text,timestamptz,uuid,uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.booking_adjust_checkout_service(uuid,uuid,text,timestamptz,uuid,uuid,uuid[],text) to service_role;
grant delete on public.booking_appointment_addons to service_role;
commit;