begin;

alter table public.special_activity_designs add column qualification_activated_at timestamptz;

-- Booking receipts supply evidence only. The existing entitlement, audit,
-- checkout-event and draw tables remain the authoritative ledgers.
create table public.special_activity_booking_evidence (
  transaction_id uuid primary key,
  organization_id uuid not null,
  customer_id uuid not null,
  status text not null check(status in ('COMPLETED','VOIDED')),
  completed_at timestamptz not null,
  total_minor bigint not null check(total_minor >= 0),
  service_keys text[] not null,
  observed_at timestamptz not null
);
alter table public.special_activity_booking_evidence enable row level security;
revoke all on public.special_activity_booking_evidence from public,anon,authenticated,service_role;
create index special_activity_booking_evidence_observed on public.special_activity_booking_evidence(observed_at);

create view public.special_activity_qualification_receipts with (security_invoker=true) as
 select id,organization_id,customer_id,status::text,completed_at,voided_at,currency::text,total_minor,
   false is_booking,null::timestamptz observed_at,array[]::text[] service_keys
   from public.transactions
 union all
 select b.transaction_id,b.organization_id,b.customer_id,b.status,b.completed_at,
   case when b.status='VOIDED' then b.observed_at end,'TWD',b.total_minor,true,b.observed_at,b.service_keys
   from public.special_activity_booking_evidence b
   where not exists(select 1 from public.transactions t where t.id=b.transaction_id);
revoke all on public.special_activity_qualification_receipts from public,anon,authenticated,service_role;

create function public.special_activity_qualification_live(a public.special_activity_designs)
returns boolean language sql stable set search_path='' as $$
 select a.qualification_activated_at is not null and a.status='published' and a.published_design->>'drawEnabled'='true'
  and (nullif(a.published_design->>'startsAt','') is null or now()>=(a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei')
  and (nullif(a.published_design->>'endsAt','') is null or now()<(a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei');
$$;

create function public.special_activity_verified_checkout_evidence(p_org uuid,p_transaction uuid,p_rule jsonb)
returns boolean language sql stable set search_path='' as $$
 with receipt as (
   select * from public.special_activity_qualification_receipts
   where id=p_transaction and organization_id=p_org and status='COMPLETED' and voided_at is null
     and currency='TWD' and completed_at<=now()
 ), facts as (
   select case c->>'kind'
    when 'product' then not t.is_booking and exists (
      select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='PRODUCT'
       and (i.reference_id::text=c->>'value' or i.reference_id::text=c->>'reference'))
    when 'package' then not t.is_booking and exists (
      select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='PACKAGE_PURCHASE'
       and (i.reference_id::text=c->>'value' or i.reference_id::text=c->>'reference'))
    when 'service' then t.is_booking and (c->>'value'=any(t.service_keys) or c->>'reference'=any(t.service_keys))
    when 'single_spend' then case when c->>'value' ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then
      (t.is_booking or exists(select from public.transaction_items i where i.transaction_id=t.id
        and i.organization_id=p_org and i.type in ('PRODUCT','PACKAGE_PURCHASE')))
      and not exists(select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='STORED_VALUE_TOP_UP')
      and t.total_minor >= (c->>'value')::numeric else false end
    when 'member' then t.customer_id::text=c->>'value'
    when 'line_member' then true
    else false end matched
   from receipt t cross join lateral jsonb_array_elements(p_rule->'conditions') c
 )
 select case p_rule->>'logic' when 'AND' then count(*)>0 and bool_and(coalesce(matched,false))
    when 'OR' then coalesce(bool_or(matched),false) else false end from facts;
$$;

create or replace function public.special_activity_qualification_save(
 p_org uuid,p_activity uuid,p_expected integer,p_actor text,p_config jsonb
) returns integer language plpgsql security definer set search_path='' as $$
declare current_version integer;
begin
 if p_expected is null or p_expected<0 or coalesce(length(btrim(p_actor)),0) not between 1 and 200
  or jsonb_typeof(p_config) is distinct from 'object'
  or coalesce(p_config->>'mode','') not in ('manual','automatic','mixed','all_members')
  or coalesce(p_config->>'logic','') not in ('AND','OR')
  or jsonb_typeof(p_config->'conditions') is distinct from 'array'
  then return null; end if;
 if jsonb_array_length(p_config->'conditions') not between 1 and 12
  or (p_config->>'mode'='all_members' and (p_config->>'runtimeVersion' is distinct from '2'
    or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b')) then return null; end if;
 perform a.id from public.special_activity_designs a where a.id=p_activity and a.organization_id=p_org and a.status<>'archived' for update;
 if not found then return null; end if;
 select coalesce(max(v.version),0) into current_version from public.special_activity_qualification_versions v where v.activity_id=p_activity;
 if current_version<>p_expected then return null; end if;
 insert into public.special_activity_qualification_versions(activity_id,version,created_by,configuration)
 values(p_activity,current_version+1,btrim(p_actor),p_config);
 return current_version+1;
end;
$$;

create function public.special_activity_enable_qualification(p_org uuid,p_activity uuid,p_version timestamptz)
returns integer language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; config jsonb; n integer;
begin
 if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'protected_course_bag'; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found or a.status<>'published' or a.updated_at is distinct from p_version then raise exception 'version_conflict'; end if;
 if a.qualification_activated_at is not null then raise exception 'draw_already_enabled'; end if;
 select configuration into config from public.special_activity_qualification_versions where activity_id=p_activity order by version desc limit 1;
 if config->>'runtimeVersion' is distinct from '2' then raise exception 'qualification_not_configured'; end if;
 n:=public.special_activity_initialize_pool_review(p_org,p_activity,p_version);
 update public.special_activity_designs
 set published_design=jsonb_set(published_design,'{drawEnabled}','true'::jsonb),qualification_activated_at=clock_timestamp(),
     updated_at=clock_timestamp()
 where id=p_activity;
 return n;
end;
$$;

create function public.special_activity_member_remaining(p_org uuid,p_activity uuid,p_member uuid,p_claim boolean default false)
returns integer language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; config jsonb; e public.special_activity_entitlements%rowtype;
  requested integer; grant_id uuid;
begin
 if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then return 0; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found or not coalesce(public.special_activity_qualification_live(a),false)
  or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false) then return 0; end if;
 select configuration into config from public.special_activity_qualification_versions where activity_id=p_activity order by version desc limit 1;
 if p_claim and config->>'mode'='all_members' and config->>'runtimeVersion'='2'
    and not exists (select from public.special_activity_grant_audit where activity_id=p_activity
          and member_id=p_member::text and actor_id='all-member-automation') then
   select least((config->>'perGrant')::integer,(config->>'activityCap')::integer-coalesce(sum(quantity),0))
    into requested from public.special_activity_grant_audit where activity_id=p_activity and member_id=p_member::text;
   if requested>0 then
     grant_id:=gen_random_uuid();
     insert into public.special_activity_entitlements as existing(activity_id,member_id,grant_key,granted)
       values(p_activity,p_member::text,grant_id,requested)
       on conflict(activity_id,member_id) do update set granted=existing.granted+excluded.granted
       where existing.granted+excluded.granted<=(config->>'activityCap')::integer;
     if found then
       insert into public.special_activity_grant_audit(request_id,activity_id,member_id,actor_id,reason,quantity)
       values(grant_id,p_activity,p_member::text,'all-member-automation','Verified member participation',requested);
     end if;
   end if;
 end if;
 if exists(select from public.special_activity_checkout_events c
   left join public.special_activity_qualification_receipts t on t.id=c.transaction_id
   where c.activity_id=p_activity and c.member_id=p_member::text and (c.state='review' or
     (c.state='granted' and (c.expires_at<=clock_timestamp() or t.id is null or t.status is distinct from 'COMPLETED'
       or t.voided_at is not null or t.organization_id is distinct from p_org or t.customer_id is distinct from p_member
       or (t.is_booking and t.observed_at<clock_timestamp()-interval '3 minutes'))))) then return 0; end if;
 select * into e from public.special_activity_entitlements where activity_id=p_activity and member_id=p_member::text;
 return coalesce(e.granted-e.used,0);
end;
$$;

create function public.special_activity_booking_targets(p_org uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
   'activeSince',(select min(a.qualification_activated_at) from public.special_activity_designs a
     join lateral (select configuration from public.special_activity_qualification_versions where activity_id=a.id order by version desc limit 1) v on true
     where a.organization_id=p_org and public.special_activity_qualification_live(a)
       and v.configuration->>'mode' in ('mixed','automatic') and v.configuration->>'checkoutActive'='true'
       and exists(select from jsonb_array_elements(v.configuration->'conditions') c where c->>'kind' in ('service','single_spend'))),
   'refresh',coalesce((select jsonb_agg(q.transaction_id) from (
     select b.transaction_id from public.special_activity_booking_evidence b
     where b.organization_id=p_org and b.status='COMPLETED' and exists(
       select from public.special_activity_checkout_events e where e.transaction_id=b.transaction_id and e.state='granted')
     order by b.observed_at,b.transaction_id limit 120) q),'[]'::jsonb));
$$;

create function public.special_activity_record_booking_evidence(p_org uuid,p_receipts jsonb,p_checked_at timestamptz)
returns integer language plpgsql security definer set search_path='' as $$
declare j record; target uuid; saved integer:=0;
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid or p_checked_at is null
    or p_checked_at not between now()-interval '3 minutes' and now()+interval '30 seconds'
    or jsonb_typeof(p_receipts) is distinct from 'array' or jsonb_array_length(p_receipts)>240 then
   raise exception 'invalid_booking_evidence';
 end if;
 for j in select * from jsonb_to_recordset(p_receipts) as x(id uuid,customer_id uuid,status text,
   completed_at timestamptz,total_minor bigint,service_keys text[],line_hash text) loop
   select case when count(distinct c.id)=1 then min(c.id::text)::uuid end into target
   from public.customers c
   join public.member_line_customer_links l on l.organization_id=p_org and l.customer_id=c.id and l.verified_at is not null
   where c.organization_id=p_org and c.status='ACTIVE' and l.line_subject_hash=j.line_hash
    and public.customer_line_membership_is_current(p_org,c.id)
    and (exists(select from public.member_booking_finance_identity_links b where b.organization_id=p_org
       and b.booking_organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d' and b.booking_customer_id=j.customer_id
       and b.finance_customer_id=c.id and b.verified_at is not null and b.revoked_at is null)
      or (exists(select from public.booking_source_customer_links b where b.organization_id=p_org
          and b.source_customer_key=j.customer_id::text and b.finance_booking_customer_id=c.id
          and b.status='ACTIVE' and b.revoked_at is null and b.evidence_kind='LINE_VERIFIED_SESSION')
        and not exists(select from public.member_booking_finance_identity_links b where b.organization_id=p_org
          and (b.booking_customer_id=j.customer_id or b.finance_customer_id=c.id))));
   -- Re-observed invalid or revoked evidence can withdraw an existing grant,
   -- but it cannot create a new one or reassign the original member.
   if j.status is distinct from 'COMPLETED' or target is null then
     update public.special_activity_booking_evidence set status='VOIDED',observed_at=p_checked_at
      where organization_id=p_org and transaction_id=j.id and observed_at<=p_checked_at;
   elsif j.completed_at<=now() and j.total_minor>=0 and cardinality(j.service_keys) between 1 and 40 then
     insert into public.special_activity_booking_evidence as old(transaction_id,organization_id,customer_id,status,
       completed_at,total_minor,service_keys,observed_at)
     values(j.id,p_org,target,'COMPLETED',j.completed_at,j.total_minor,j.service_keys,p_checked_at)
     on conflict(transaction_id) do update set observed_at=excluded.observed_at,
       status=case when (old.organization_id,old.customer_id,old.completed_at,old.total_minor,old.service_keys)
                is not distinct from (excluded.organization_id,excluded.customer_id,excluded.completed_at,excluded.total_minor,excluded.service_keys)
              then old.status else 'VOIDED' end
     where old.observed_at<=excluded.observed_at;
   end if;
   if found then saved:=saved+1; end if;
 end loop;
 return saved;
end;
$$;

create function public.special_activity_grant_history(p_org uuid,p_activity uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc,r.request_id),'[]'::jsonb)
 from (select g.request_id,g.created_at,g.quantity,g.reason,g.actor_id,g.member_id,c.full_name member_name,
   e.transaction_id,coalesce(e.state,'granted') state,case when e.transaction_id is not null then 'checkout'
     when g.actor_id='all-member-automation' then 'all_members' else 'manual' end source
   from public.special_activity_grant_audit g
   join public.special_activity_designs a on a.id=g.activity_id and a.organization_id=p_org
   left join public.special_activity_checkout_events e on e.grant_request_id=g.request_id
   left join public.customers c on c.organization_id=p_org and c.id::text=g.member_id
   where g.activity_id=p_activity order by g.created_at desc,g.request_id limit 50) r;
$$;

revoke all on function public.special_activity_qualification_live(public.special_activity_designs),
 public.special_activity_verified_checkout_evidence(uuid,uuid,jsonb),
 public.special_activity_enable_qualification(uuid,uuid,timestamptz),
 public.special_activity_member_remaining(uuid,uuid,uuid,boolean),public.special_activity_booking_targets(uuid),
 public.special_activity_record_booking_evidence(uuid,jsonb,timestamptz),public.special_activity_grant_history(uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.special_activity_enable_qualification(uuid,uuid,timestamptz),
 public.special_activity_member_remaining(uuid,uuid,uuid,boolean),public.special_activity_booking_targets(uuid),
 public.special_activity_record_booking_evidence(uuid,jsonb,timestamptz),public.special_activity_grant_history(uuid,uuid)
 to service_role;

CREATE OR REPLACE FUNCTION public.special_activity_checkout_apply(p_org uuid, p_activity uuid, p_transaction uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 a public.special_activity_designs%rowtype;
 t record;
 v public.special_activity_qualification_versions%rowtype;
 e public.special_activity_entitlements%rowtype;
 member_key text;
 grant_id uuid:=gen_random_uuid();
 qty integer; daily integer; monthly integer; overall integer; validity integer;
 cap integer; day_start timestamptz; month_start timestamptz; expiry timestamptz;
 outcome text:='skipped'; why text:='condition_not_met';
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return 'invalid_org'; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org and status='published' for update;
 if not found then return 'inactive'; end if;
 if p_activity<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and
    (a.qualification_activated_at is null or a.published_design->>'drawEnabled' is distinct from 'true')
 then return 'inactive'; end if;
 select state into outcome from public.special_activity_checkout_events where activity_id=p_activity and transaction_id=p_transaction;
 if found then return outcome; end if;
 outcome:='skipped';
 select * into t from public.special_activity_qualification_receipts where id=p_transaction and organization_id=p_org
  and status='COMPLETED' and voided_at is null and customer_id is not null and completed_at<=clock_timestamp() and currency='TWD';
 if not found or (p_activity<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' and t.completed_at<a.qualification_activated_at)
   or (t.is_booking and t.observed_at<clock_timestamp()-interval '3 minutes')
 then return 'unsettled'; end if;
 select * into v from public.special_activity_qualification_versions
  where activity_id=p_activity and created_at<=t.completed_at order by version desc limit 1;
 if not found or v.configuration->>'checkoutActive' is distinct from 'true'
    or v.configuration->>'mode' not in ('automatic','mixed') then return 'not_configured'; end if;
 -- A later version can pause processing; an event is never reassigned to a later rule.
 if not exists(select 1 from public.special_activity_qualification_versions latest
   where latest.activity_id=p_activity and latest.version=(select max(k.version) from public.special_activity_qualification_versions k where k.activity_id=p_activity)
     and latest.configuration->>'checkoutActive'='true' and latest.configuration->>'mode' in ('automatic','mixed')) then return 'inactive'; end if;
 if (nullif(a.published_design->>'startsAt','') is not null and t.completed_at<((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei'))
    or (nullif(a.published_design->>'endsAt','') is not null and now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei'))
 then return 'outside_activity'; end if;

 member_key:=t.customer_id::text;
 qty:=(v.configuration->>'perGrant')::integer; daily:=(v.configuration->>'dailyCap')::integer;
 monthly:=(v.configuration->>'monthlyCap')::integer; overall:=(v.configuration->>'activityCap')::integer;
 validity:=(v.configuration->>'validDays')::integer;
 if qty is null or daily is null or monthly is null or overall is null or validity is null or
    not (qty between 1 and daily and daily<=monthly and monthly<=overall and overall<=100 and validity between 1 and 3650)
 then return 'invalid_limits'; end if;
 cap:=case when v.configuration->>'runtimeVersion'='2' then overall
       else least(overall,coalesce((a.published_design->>'maxEntries')::integer,1),100) end;
 day_start:=date_trunc('day',now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei';
 month_start:=date_trunc('month',now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei';
 expiry:=t.completed_at+make_interval(days=>validity);

 if not exists (
   select 1 from public.customers c join public.member_line_customer_links l on l.organization_id=c.organization_id and l.customer_id=c.id
   where c.organization_id=p_org and c.id=t.customer_id and c.status='ACTIVE' and l.verified_at is not null
     and l.line_subject_hash ~ '^[0-9a-f]{64}$'
     and (select count(*) from public.member_line_customer_links k where k.organization_id=p_org and k.customer_id=c.id)=1
     and (select count(*) from public.member_line_customer_links k where k.organization_id=p_org and k.line_subject_hash=l.line_subject_hash)=1
     and not exists(select 1 from public.line_customer_bindings b where b.organization_id='org-the-enjoye'
       and (b.line_user_id_hash=l.line_subject_hash or b.customer_uuid=c.id)
       and (b.unbound_at is not null or b.blocked_at is not null or b.status in ('blocked','unbound')
         or (b.customer_uuid is not null and b.customer_uuid<>c.id) or b.line_user_id_hash is distinct from l.line_subject_hash))
 ) then why:='identity_unverified';
 elsif expiry<=now() then why:='already_expired';
 elsif (case when v.configuration->>'runtimeVersion'='2'
    then public.special_activity_verified_checkout_evidence(p_org,p_transaction,v.configuration)
    else public.special_activity_checkout_evidence(p_org,p_transaction,v.configuration) end) then
   if (select coalesce(sum(g.quantity) filter(where g.created_at>=day_start),0) from public.special_activity_grant_audit g where g.activity_id=p_activity and g.member_id=member_key)+qty>daily
   or (select coalesce(sum(g.quantity) filter(where g.created_at>=month_start),0) from public.special_activity_grant_audit g where g.activity_id=p_activity and g.member_id=member_key)+qty>monthly
   or (select coalesce(sum(g.quantity),0) from public.special_activity_grant_audit g where g.activity_id=p_activity and g.member_id=member_key)+qty>overall
   or qty>cap then why:='activity_limit';
   else
     insert into public.special_activity_entitlements as rights(activity_id,member_id,grant_key,granted)
       values(p_activity,member_key,grant_id,qty)
       on conflict(activity_id,member_id) do update set granted=rights.granted+excluded.granted
       where rights.granted+excluded.granted<=cap returning * into e;
     if found then
       insert into public.special_activity_grant_audit(request_id,activity_id,member_id,actor_id,reason,quantity)
       values(grant_id,p_activity,member_key,'checkout-automation','Settled checkout',qty);
       outcome:='granted'; why:='settled_checkout';
     else why:='activity_limit'; end if;
   end if;
 end if;
 insert into public.special_activity_checkout_events(activity_id,transaction_id,version,member_id,entitlement_id,
   grant_request_id,state,reason,quantity,expires_at)
 values(p_activity,p_transaction,v.version,member_key,e.id,
   case when outcome='granted' then grant_id end,outcome,why,case when outcome='granted' then qty else 0 end,
   case when outcome='granted' then expiry end);
 return outcome;
end;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_checkout_adjust(p_org uuid, p_activity uuid, p_transaction uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.special_activity_checkout_events%rowtype; e public.special_activity_entitlements%rowtype;
  expired boolean; reversed boolean; outcome text;
begin
 perform 1 from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found then return 'inactive'; end if;
 select * into r from public.special_activity_checkout_events where activity_id=p_activity and transaction_id=p_transaction for update;
 if not found or r.state<>'granted' then return 'unchanged'; end if;
 expired:=r.expires_at<=now();
 reversed:=not exists(select 1 from public.special_activity_qualification_receipts t where t.id=p_transaction and t.organization_id=p_org
   and t.status='COMPLETED' and t.voided_at is null and t.customer_id::text=r.member_id);
 if not expired and not reversed then return 'unchanged'; end if;
 select * into strict e from public.special_activity_entitlements where id=r.entitlement_id for update;
 -- The legacy aggregate cannot attribute old draws to a particular grant.
 -- Any ambiguity is sent for review rather than cancelling winnings.
 if e.used>0 or e.granted<r.quantity then
   outcome:='review';
   if reversed and p_activity<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' then
     update public.special_activity_draw_records set review_required=true
     where activity_id=p_activity and member_id=r.member_id and redeemed_at is null;
   end if;
 else
   update public.special_activity_entitlements set granted=granted-r.quantity where id=e.id;
   outcome:=case when reversed then 'revoked' else 'expired' end;
 end if;
 update public.special_activity_checkout_events set state=outcome,
   reason=case when reversed then 'transaction_reversed' else 'entitlement_expired' end,resolved_at=clock_timestamp()
   where activity_id=p_activity and transaction_id=p_transaction;
 return outcome;
end;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_checkout_batch(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j record; adjusted integer:=0; evaluated integer:=0; granted integer:=0;
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return '{}'::jsonb; end if;
 if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('special-activity-commerce:'||p_org::text,0)) then
  return '{"busy":true}'::jsonb;
 end if;
 for j in select e.activity_id,e.transaction_id from public.special_activity_checkout_events e
   join public.special_activity_designs a on a.id=e.activity_id and a.organization_id=p_org
   left join public.special_activity_qualification_receipts t on t.id=e.transaction_id and t.organization_id=p_org
   where e.state='granted' and (e.expires_at<=now() or t.id is null or t.status<>'COMPLETED' or t.voided_at is not null or t.customer_id::text is distinct from e.member_id)
   order by e.activity_id,e.transaction_id limit 40 loop
   perform public.special_activity_checkout_adjust(p_org,j.activity_id,j.transaction_id);
   adjusted:=adjusted+1;
 end loop;
 for j in select a.id activity_id,t.id transaction_id
   from public.special_activity_designs a
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id order by v.version desc limit 1) live
   join public.special_activity_qualification_receipts t on t.organization_id=a.organization_id and t.status='COMPLETED'
      and t.voided_at is null and t.customer_id is not null and t.currency='TWD'
      and t.completed_at between now()-interval '2 days' and now()
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id and v.created_at<=t.completed_at order by v.version desc limit 1) original
   where a.organization_id=p_org and a.status='published'
     -- Course bag receipts must be created atomically by retail checkout.
     -- Never backfill historical receipts from the retired gold bag rule.
     and a.id <> '1f394965-143c-4c0d-a24c-74ba09ecd90b'::uuid
     and a.qualification_activated_at is not null and a.published_design->>'drawEnabled'='true'
     and t.completed_at>=a.qualification_activated_at
     and (not t.is_booking or t.observed_at>=clock_timestamp()-interval '3 minutes')
     and live.configuration->>'checkoutActive'='true' and live.configuration->>'mode' in ('automatic','mixed')
     and original.configuration->>'checkoutActive'='true' and original.configuration->>'mode' in ('automatic','mixed')
     and (nullif(a.published_design->>'startsAt','') is null or t.completed_at>=((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei'))
     and (nullif(a.published_design->>'endsAt','') is null or now()<((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei'))
     and not exists(select 1 from public.special_activity_checkout_events e where e.activity_id=a.id and e.transaction_id=t.id)
   order by t.completed_at,a.id,t.id limit 40 loop
   if public.special_activity_checkout_apply(p_org,j.activity_id,j.transaction_id)='granted' then granted:=granted+1; end if;
   evaluated:=evaluated+1;
 end loop;
 return jsonb_build_object('evaluated',evaluated,'granted',granted,'adjusted',adjusted);
end;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_grant_audited(p_org uuid, p_activity uuid, p_member text, p_request uuid, p_quantity integer, p_actor text, p_reason text)
 RETURNS special_activity_entitlements
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a public.special_activity_designs%rowtype;
  e public.special_activity_entitlements%rowtype;
  entry public.special_activity_grant_audit%rowtype;
  cap integer;
  config jsonb;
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
  if a.qualification_activated_at is not null and p_activity<>'1f394965-143c-4c0d-a24c-74ba09ecd90b' then
    select configuration into config from public.special_activity_qualification_versions
      where activity_id=p_activity order by version desc limit 1;
    if not public.special_activity_qualification_live(a) or coalesce(config->>'mode','') not in ('manual','mixed')
       or not coalesce(public.customer_line_membership_is_current(p_org,p_member::uuid),false) then
      raise exception 'manual_grant_not_allowed';
    end if;
    cap:=(config->>'activityCap')::integer;
    if p_quantity>(config->>'perGrant')::integer or
       (select coalesce(sum(quantity),0) from public.special_activity_grant_audit
        where activity_id=p_activity and member_id=p_member and created_at>=
          (date_trunc('day',now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei'))+p_quantity>(config->>'dailyCap')::integer or
       (select coalesce(sum(quantity),0) from public.special_activity_grant_audit
        where activity_id=p_activity and member_id=p_member and created_at>=
          (date_trunc('month',now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei'))+p_quantity>(config->>'monthlyCap')::integer or
       (select coalesce(sum(quantity),0) from public.special_activity_grant_audit
        where activity_id=p_activity and member_id=p_member)+p_quantity>cap then
      raise exception 'entry_limit';
    end if;
  elsif a.status<>'published' or a.published_design->>'eligibility' is distinct from 'manual' then
    raise exception 'manual_grant_not_allowed';
  end if;
  if nullif(a.published_design->>'endsAt','') is not null and
     now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'ended'; end if;
  cap:=coalesce(cap,least(100,coalesce((a.published_design->>'maxEntries')::integer,1)));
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
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_draw_review(p_activity uuid, p_member text, p_request uuid)
 RETURNS special_activity_draw_records
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 a public.special_activity_designs%rowtype;
 e public.special_activity_entitlements%rowtype;
 p public.special_activity_prize_inventory%rowtype;
 result public.special_activity_draw_records%rowtype;
 total bigint;
 ticket bigint;
 entropy bytea;
 sample bigint;
 cutoff bigint;
begin
 if p_request is null or p_member is null or length(p_member)=0 then raise exception 'invalid_request'; end if;
 select * into a from public.special_activity_designs where id=p_activity for update;
 if not found then raise exception 'activity_not_found'; end if;
 select * into result from public.special_activity_draw_records where activity_id=p_activity and member_id=p_member and request_id=p_request;
 if found then return result; end if;
 if a.status<>'published' or a.published_design->>'drawEnabled' is distinct from 'true' then raise exception 'draw_disabled'; end if;
 if nullif(a.published_design->>'startsAt','') is not null and now()<((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'not_started'; end if;
 if nullif(a.published_design->>'endsAt','') is not null and now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'ended'; end if;
 select * into e from public.special_activity_entitlements where activity_id=p_activity and member_id=p_member for update;
 if not found or e.used>=e.granted or (nullif(a.published_design->>'maxEntries','') is not null and a.qualification_activated_at is null and e.used >= (a.published_design->>'maxEntries')::integer) then raise exception 'no_entitlement'; end if;
 -- Lock source transactions before checking current eligibility.
 perform t.id from public.transactions t join public.special_activity_checkout_events c on c.transaction_id=t.id where c.activity_id=p_activity and c.member_id=p_member and c.state='granted' order by t.id for share of t;
 perform b.transaction_id from public.special_activity_booking_evidence b join public.special_activity_checkout_events c
   on c.transaction_id=b.transaction_id where c.activity_id=p_activity and c.member_id=p_member and c.state='granted'
   order by b.transaction_id for share of b;
 if exists(select 1 from public.special_activity_checkout_events c left join public.special_activity_qualification_receipts t on t.id=c.transaction_id where c.activity_id=p_activity and c.member_id=p_member and (c.state='review' or (c.state='granted' and (c.expires_at<=clock_timestamp() or t.id is null or (t.is_booking and t.observed_at<clock_timestamp()-interval '3 minutes') or t.status is distinct from 'COMPLETED' or t.voided_at is not null or t.customer_id::text is distinct from p_member or t.organization_id is distinct from a.organization_id)))) then raise exception 'no_entitlement'; end if;
 perform id from public.special_activity_prize_inventory where activity_id=p_activity order by id for update;
 select sum(weight) into total from public.special_activity_prize_inventory where activity_id=p_activity and course_bag_release_id is null and remaining>0;
 if coalesce(total,0)<=0 then raise exception 'sold_out'; end if;
 -- Uniform rejection sampling over 32 random bits.
 if total>4294967296 then raise exception 'weight_limit'; end if;
 cutoff:=4294967296::bigint-(4294967296::bigint%total);
 loop
 entropy:=extensions.gen_random_bytes(4);
 sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3)::bigint;
 exit when sample<cutoff;
 end loop;
 ticket:=sample%total;
 for p in select * from public.special_activity_prize_inventory where activity_id=p_activity and course_bag_release_id is null and remaining>0 order by id loop
 if ticket<p.weight then
 update public.special_activity_prize_inventory set remaining=remaining-1 where id=p.id and remaining>0;
 if not found then raise exception 'stock_conflict'; end if;
 update public.special_activity_entitlements set used=used+1 where id=e.id and used<granted;
 if not found then raise exception 'entitlement_conflict'; end if;
 insert into public.special_activity_draw_records(activity_id,member_id,entitlement_id,prize_id,request_id,prize_name)
 values(p_activity,p_member,e.id,p.id,p_request,p.name) returning * into result;
 return result;
 end if;
 ticket:=ticket-p.weight;
 end loop;
 raise exception 'selection_failed';
end;
$function$;

-- Expose staff grants only through the verified application path for
-- explicitly activated generic activities.
create function public.special_activity_staff_grant(p_org uuid,p_activity uuid,p_member text,p_request uuid,
 p_quantity integer,p_actor text,p_reason text)
returns public.special_activity_entitlements language plpgsql security definer set search_path='' as $$
begin
 if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' or not exists(
   select from public.special_activity_designs where id=p_activity and organization_id=p_org and qualification_activated_at is not null)
 then raise exception 'manual_grant_not_allowed'; end if;
 return public.special_activity_grant_audited(p_org,p_activity,p_member,p_request,p_quantity,p_actor,p_reason);
end;
$$;
revoke all on function public.special_activity_staff_grant(uuid,uuid,text,uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_staff_grant(uuid,uuid,text,uuid,integer,text,text) to service_role;

create function public.special_activity_draw_qualified(p_org uuid,p_activity uuid,p_member uuid,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; prize public.special_activity_draw_records%rowtype;
begin
 if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'draw_disabled'; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found or not coalesce(public.special_activity_qualification_live(a),false)
   or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
 then raise exception 'draw_disabled'; end if;
 perform public.special_activity_member_remaining(p_org,p_activity,p_member,true);
 prize:=public.special_activity_draw_review(p_activity,p_member::text,p_request);
 return to_jsonb(prize)||jsonb_build_object('remaining',public.special_activity_member_remaining(p_org,p_activity,p_member,false));
end;
$$;
revoke all on function public.special_activity_draw_qualified(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_draw_qualified(uuid,uuid,uuid,uuid) to service_role;

create function public.special_activity_checkout_diagnostic(p_org uuid,p_transaction uuid,p_rule jsonb)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('matched',public.special_activity_verified_checkout_evidence(p_org,p_transaction,p_rule),
  'eligibleTransaction',exists(select from public.special_activity_qualification_receipts t where t.id=p_transaction
    and t.organization_id=p_org and t.status='COMPLETED' and t.voided_at is null and t.currency='TWD'))
$$;
revoke all on function public.special_activity_checkout_diagnostic(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_checkout_diagnostic(uuid,uuid,jsonb) to service_role;

commit;
