begin;

create table public.special_activity_checkout_events (
 activity_id uuid not null,
 transaction_id uuid not null,
 version integer not null,
 member_id text not null,
 entitlement_id uuid,
 grant_request_id uuid unique references public.special_activity_grant_audit(request_id),
 state text not null check(state in ('skipped','granted','revoked','expired','review')),
 reason text not null,
 quantity integer not null default 0 check(quantity between 0 and 100),
 expires_at timestamptz,
 created_at timestamptz not null default clock_timestamp(),
 resolved_at timestamptz,
 primary key(activity_id,transaction_id),
 foreign key(activity_id,version) references public.special_activity_qualification_versions(activity_id,version),
 foreign key(entitlement_id,activity_id,member_id) references public.special_activity_entitlements(id,activity_id,member_id)
);
create index special_activity_checkout_due on public.special_activity_checkout_events(state,expires_at);
alter table public.special_activity_checkout_events enable row level security;
revoke all on public.special_activity_checkout_events from public,anon,authenticated,service_role;
-- A fully withdrawn grant stays in the ledger at zero rather than deleting its history.
alter table public.special_activity_entitlements
 drop constraint special_activity_entitlements_granted_check,
 add constraint special_activity_entitlements_granted_check check (granted between 0 and 100);

create function public.special_activity_checkout_evidence(p_org uuid,p_transaction uuid,p_rule jsonb)
returns boolean language sql stable set search_path='' as $$
 with facts as (
   select case rule->>'kind'
     when 'product' then exists(select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=t.id and i.type='PRODUCT' and i.reference_id::text=rule->>'value')
     when 'package' then exists(select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=t.id and i.type='PACKAGE_PURCHASE' and i.reference_id::text=rule->>'value')
     when 'single_spend' then
       case when (rule->>'value') ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' and not exists(
         select 1 from public.transaction_items i where i.organization_id=p_org and i.transaction_id=t.id and i.type='STORED_VALUE_TOP_UP')
       then t.total_minor >= (rule->>'value')::numeric*100 else null end
     when 'member' then t.customer_id::text=rule->>'value'
     when 'line_member' then true
     when 'manual' then false
     else null end as matched
   from public.transactions t
   cross join lateral jsonb_array_elements(p_rule->'conditions') rule
   where t.organization_id=p_org and t.id=p_transaction and t.status='COMPLETED' and t.completed_at is not null
     and t.voided_at is null and t.currency='TWD'
 )
 select case when p_rule->>'logic'='AND' then count(*)>0 and count(*) filter(where matched is true)=count(*)
             when p_rule->>'logic'='OR' then coalesce(bool_or(matched),false)
             else false end from facts;
$$;

create function public.special_activity_checkout_apply(p_org uuid,p_activity uuid,p_transaction uuid)
returns text language plpgsql security definer set search_path='' as $$
declare
 a public.special_activity_designs%rowtype;
 t public.transactions%rowtype;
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
 select state into outcome from public.special_activity_checkout_events where activity_id=p_activity and transaction_id=p_transaction;
 if found then return outcome; end if;
 outcome:='skipped';
 select * into t from public.transactions where id=p_transaction and organization_id=p_org
  and status='COMPLETED' and voided_at is null and customer_id is not null and completed_at<=now() and currency='TWD';
 if not found then return 'unsettled'; end if;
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
 cap:=least(overall,coalesce((a.published_design->>'maxEntries')::integer,1),100);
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
 elsif public.special_activity_checkout_evidence(p_org,p_transaction,v.configuration) then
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
$$;

create function public.special_activity_checkout_adjust(p_org uuid,p_activity uuid,p_transaction uuid)
returns text language plpgsql security definer set search_path='' as $$
declare r public.special_activity_checkout_events%rowtype; e public.special_activity_entitlements%rowtype;
  expired boolean; reversed boolean; outcome text;
begin
 perform 1 from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found then return 'inactive'; end if;
 select * into r from public.special_activity_checkout_events where activity_id=p_activity and transaction_id=p_transaction for update;
 if not found or r.state<>'granted' then return 'unchanged'; end if;
 expired:=r.expires_at<=now();
 reversed:=not exists(select 1 from public.transactions t where t.id=p_transaction and t.organization_id=p_org
   and t.status='COMPLETED' and t.voided_at is null and t.customer_id::text=r.member_id);
 if not expired and not reversed then return 'unchanged'; end if;
 select * into strict e from public.special_activity_entitlements where id=r.entitlement_id for update;
 -- The legacy aggregate cannot attribute old draws to a particular grant.
 -- Any ambiguity is sent for review rather than cancelling winnings.
 if e.used>0 or e.granted<r.quantity then outcome:='review';
 else
   update public.special_activity_entitlements set granted=granted-r.quantity where id=e.id;
   outcome:=case when reversed then 'revoked' else 'expired' end;
 end if;
 update public.special_activity_checkout_events set state=outcome,
   reason=case when reversed then 'transaction_reversed' else 'entitlement_expired' end,resolved_at=clock_timestamp()
   where activity_id=p_activity and transaction_id=p_transaction;
 return outcome;
end;
$$;

create function public.special_activity_checkout_batch(p_org uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j record; adjusted integer:=0; evaluated integer:=0; granted integer:=0;
begin
 if p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid then return '{}'::jsonb; end if;
 if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('special-activity-commerce:'||p_org::text,0)) then
  return '{"busy":true}'::jsonb;
 end if;
 for j in select e.activity_id,e.transaction_id from public.special_activity_checkout_events e
   join public.special_activity_designs a on a.id=e.activity_id and a.organization_id=p_org
   left join public.transactions t on t.id=e.transaction_id and t.organization_id=p_org
   where e.state='granted' and (e.expires_at<=now() or t.id is null or t.status<>'COMPLETED' or t.voided_at is not null or t.customer_id::text is distinct from e.member_id)
   order by e.activity_id,e.transaction_id limit 40 loop
   perform public.special_activity_checkout_adjust(p_org,j.activity_id,j.transaction_id);
   adjusted:=adjusted+1;
 end loop;
 for j in select a.id activity_id,t.id transaction_id
   from public.special_activity_designs a
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id order by v.version desc limit 1) live
   join public.transactions t on t.organization_id=a.organization_id and t.status='COMPLETED'
      and t.voided_at is null and t.customer_id is not null and t.currency='TWD'
      and t.completed_at between now()-interval '2 days' and now()
   cross join lateral (select v.configuration from public.special_activity_qualification_versions v
     where v.activity_id=a.id and v.created_at<=t.completed_at order by v.version desc limit 1) original
   where a.organization_id=p_org and a.status='published'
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
$$;

revoke all on function public.special_activity_checkout_evidence(uuid,uuid,jsonb),
 public.special_activity_checkout_apply(uuid,uuid,uuid),public.special_activity_checkout_adjust(uuid,uuid,uuid),
 public.special_activity_checkout_batch(uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_checkout_batch(uuid) to service_role;
create function public.special_activity_checkout_summary(p_org uuid,p_activity uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
   'granted',(select count(*) from public.special_activity_checkout_events e where e.activity_id=a.id and e.state='granted'),
   'revoked',(select count(*) from public.special_activity_checkout_events e where e.activity_id=a.id and e.state='revoked'),
   'expired',(select count(*) from public.special_activity_checkout_events e where e.activity_id=a.id and e.state='expired'),
   'review',(select count(*) from public.special_activity_checkout_events e where e.activity_id=a.id and e.state='review'),
   'recentReviews',coalesce((select jsonb_agg(row_to_json(r)) from (
     select e.transaction_id,e.version,e.quantity,e.reason,e.resolved_at
     from public.special_activity_checkout_events e where e.activity_id=a.id and e.state='review'
     order by e.resolved_at desc,e.transaction_id limit 20
   ) r),'[]'::jsonb))
 from public.special_activity_designs a where a.organization_id=p_org and a.id=p_activity;
$$;
revoke all on function public.special_activity_checkout_summary(uuid,uuid) from public,anon,authenticated;
grant execute on function public.special_activity_checkout_summary(uuid,uuid) to service_role;
commit;
