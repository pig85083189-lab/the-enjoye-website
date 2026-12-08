begin;

-- Existing manual top-up receipts are ledger entries, not retail transactions.
create or replace view public.special_activity_qualification_receipts with (security_invoker=true) as
 select id,organization_id,customer_id,status::text,completed_at,voided_at,currency::text,total_minor,
   false is_booking,null::timestamptz observed_at,array[]::text[] service_keys,false is_top_up
 from public.transactions
 union all
 select b.transaction_id,b.organization_id,b.customer_id,b.status,b.completed_at,
   case when b.status='VOIDED' then b.observed_at end,'TWD',b.total_minor,true,b.observed_at,b.service_keys,false
 from public.special_activity_booking_evidence b
 where not exists(select 1 from public.transactions t where t.id=b.transaction_id)
 union all
 select e.id,e.organization_id,e.customer_id,'COMPLETED',e.created_at,null::timestamptz,
   a.currency::text,e.amount_delta_minor,false,null::timestamptz,array[]::text[],true
 from public.stored_value_ledger_entries e
 join public.stored_value_accounts a on a.id=e.account_id and a.organization_id=e.organization_id
   and a.customer_id=e.customer_id and a.currency='TWD'
 where e.type='TOP_UP' and e.transaction_id is null and e.amount_delta_minor>0
   and e.reason in ('MANUAL_RECEIPT:CASH','MANUAL_RECEIPT:CREDIT_CARD','MANUAL_RECEIPT:BANK_TRANSFER','MANUAL_RECEIPT:OTHER')
   and not exists (select 1 from public.stored_value_ledger_entries r
     where r.organization_id=e.organization_id and r.account_id=e.account_id
       and r.reverses_entry_id=e.id and r.amount_delta_minor<0);

create function public.special_activity_top_up_matches(p_condition jsonb, p_principal bigint)
returns boolean language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p_condition->'value') is distinct from 'string'
       or coalesce(p_condition->>'value','') !~ '^[1-9][0-9]{0,7}$' or p_principal<=0 then false
   else case p_condition->>'amountMode'
     when 'exact' then p_principal=(p_condition->>'value')::bigint
     when 'minimum' then p_principal>=(p_condition->>'value')::bigint
     when 'range' then p_principal>=(p_condition->>'value')::bigint
       and case when p_condition->'maximum'='null'::jsonb then true
         when jsonb_typeof(p_condition->'maximum')='string'
           and p_condition->>'maximum' ~ '^[1-9][0-9]{0,7}$'
         then p_principal<=(p_condition->>'maximum')::bigint else false end
     else false end end;
$$;
revoke all on function public.special_activity_top_up_matches(jsonb,bigint) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.special_activity_verified_checkout_evidence(p_org uuid, p_transaction uuid, p_rule jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with receipt as (
   select * from public.special_activity_qualification_receipts
   where id=p_transaction and organization_id=p_org and status='COMPLETED' and voided_at is null
     and currency='TWD' and completed_at<=now()
     and (not is_top_up or (p_rule->>'runtimeVersion'='2' and exists (
       select 1 from jsonb_array_elements(p_rule->'conditions') top_up
       where top_up->>'kind'='top_up' and public.special_activity_top_up_matches(top_up,total_minor)
     )))
 ), facts as (
   select exists (
     select from jsonb_array_elements(jsonb_build_array(c)||coalesce(c->'alternatives','[]'::jsonb)) alt
     where case c->>'kind'
    when 'top_up' then t.is_top_up and public.special_activity_top_up_matches(c,t.total_minor)
    when 'product' then not t.is_top_up and not t.is_booking and exists (
      select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='PRODUCT'
       and (i.reference_id::text=alt->>'value' or i.reference_id::text=alt->>'reference'))
    when 'package' then not t.is_top_up and not t.is_booking and exists (
      select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='PACKAGE_PURCHASE'
       and (i.reference_id::text=alt->>'value' or i.reference_id::text=alt->>'reference'))
    when 'service' then t.is_booking and (alt->>'value'=any(t.service_keys) or alt->>'reference'=any(t.service_keys))
    when 'single_spend' then case when alt->>'value' ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then
      not t.is_top_up and (t.is_booking or exists(select from public.transaction_items i where i.transaction_id=t.id
        and i.organization_id=p_org and i.type in ('PRODUCT','PACKAGE_PURCHASE')))
      and not exists(select from public.transaction_items i where i.transaction_id=t.id and i.organization_id=p_org and i.type='STORED_VALUE_TOP_UP')
      and t.total_minor >= (alt->>'value')::numeric else false end
    when 'member' then t.customer_id::text=alt->>'value'
    when 'line_member' then true
    else false end) matched
   from receipt t cross join lateral jsonb_array_elements(p_rule->'conditions') c
 )
 select case p_rule->>'logic' when 'AND' then count(*)>0 and bool_and(coalesce(matched,false))
    when 'OR' then coalesce(bool_or(matched),false) else false end from facts;
$function$;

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
 if t.is_top_up and (v.configuration->>'runtimeVersion' is distinct from '2'
   or not (v.configuration->'conditions' @> '[{"kind":"top_up"}]'::jsonb)
   or p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b')
 then return 'not_configured'; end if;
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
     and (not t.is_top_up or (original.configuration->>'runtimeVersion'='2'
       and original.configuration->'conditions' @> '[{"kind":"top_up"}]'::jsonb))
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

create function public.special_activity_valid_top_up_tiers(p_org uuid,p_activity uuid,p_tiers jsonb)
returns boolean language plpgsql stable set search_path='' as $$
declare item jsonb; seen int8range[]:=array[]::int8range[]; bounds int8range; prior int8range;
  pool_ids uuid[]:=array[]::uuid[]; pool_id uuid; product_id uuid; low bigint; high bigint;
begin
 if jsonb_typeof(p_tiers) is distinct from 'array' then return false; end if;
 if jsonb_array_length(p_tiers) not between 1 and 20 then return false; end if;
 for item in select * from jsonb_array_elements(p_tiers) loop
   if jsonb_typeof(item) is distinct from 'object'
      or jsonb_typeof(item->'name') is distinct from 'string'
      or coalesce(length(btrim(item->>'name')),0) not between 1 and 60
      or jsonb_typeof(item->'minimum') is distinct from 'string' or item->>'minimum' !~ '^[1-9][0-9]{0,7}$'
      or not (item ? 'maximum' and item ? 'price' and item ? 'perTransaction' and item ? 'perMember')
      or jsonb_typeof(item->'price') is distinct from 'number' or item->>'price' !~ '^[1-9][0-9]{0,8}$'
      or coalesce(item->>'perTransaction','1') !~ '^([1-9][0-9]?|100)$'
      or coalesce(item->>'perMember','1') !~ '^([1-9][0-9]?|100)$'
      or (jsonb_typeof(item->'perTransaction') not in ('number','null'))
      or (jsonb_typeof(item->'perMember') not in ('number','null'))
      or (item->'maximum'<>'null'::jsonb and (jsonb_typeof(item->'maximum')<>'string' or item->>'maximum' !~ '^[1-9][0-9]{0,7}$'))
      then return false; end if;
   low := (item->>'minimum')::bigint;
   high := (item->>'maximum')::bigint;
   if high < low then return false; end if;
   bounds := int8range(low,high,'[]');
   foreach prior in array seen loop
     if bounds && prior then return false; end if;
   end loop;
   seen := array_append(seen,bounds);
   product_id := (item->>'productId')::uuid;
   pool_id := (item->>'poolActivityId')::uuid;
   if pool_id = p_activity or pool_id = any(pool_ids) or not exists (
      select 1 from public.special_activity_designs
      where id=pool_id and organization_id=p_org and status='draft'
        and case when jsonb_typeof(draft->'prizePool')='array' then jsonb_array_length(draft->'prizePool')>0 else false end
   ) or not exists (
     select 1 from public.products p where p.id=product_id and p.organization_id=p_org and p.is_active
       and p.currency='TWD' and p.price_minor=(item->>'price')::bigint
   ) then return false; end if;
   pool_ids := array_append(pool_ids,pool_id);
 end loop;
 return true;
exception when invalid_text_representation or numeric_value_out_of_range then return false;
end;
$$;
revoke all on function public.special_activity_valid_top_up_tiers(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.special_activity_qualification_save(p_org uuid, p_activity uuid, p_expected integer, p_actor text, p_config jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 if p_config ? 'topUpTiers' and (
   p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b'
   or p_config->>'runtimeVersion' is distinct from '2'
   or p_config->>'mode' not in ('automatic','mixed')
   or p_config->>'checkoutActive' is distinct from 'false'
   or exists(select 1 from public.special_activity_designs where id=p_activity and qualification_activated_at is not null)
   or not public.special_activity_valid_top_up_tiers(p_org,p_activity,p_config->'topUpTiers')
 ) then return null; end if;
 select coalesce(max(v.version),0) into current_version from public.special_activity_qualification_versions v where v.activity_id=p_activity;
 if current_version<>p_expected then return null; end if;
 insert into public.special_activity_qualification_versions(activity_id,version,created_by,configuration)
 values(p_activity,current_version+1,btrim(p_actor),p_config);
 return current_version+1;
end;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_enable_qualification(p_org uuid, p_activity uuid, p_version timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.special_activity_designs%rowtype; config jsonb; n integer;
begin
 if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'protected_course_bag'; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found or a.status<>'published' or a.updated_at is distinct from p_version then raise exception 'version_conflict'; end if;
 if a.qualification_activated_at is not null then raise exception 'draw_already_enabled'; end if;
 select configuration into config from public.special_activity_qualification_versions where activity_id=p_activity order by version desc limit 1;
 if config->>'runtimeVersion' is distinct from '2' then raise exception 'qualification_not_configured'; end if;
 if config ? 'topUpTiers' then raise exception 'paid_bag_checkout_not_ready'; end if;
 n:=public.special_activity_initialize_pool_review(p_org,p_activity,p_version);
 update public.special_activity_designs
 set published_design=jsonb_set(published_design,'{drawEnabled}','true'::jsonb),qualification_activated_at=clock_timestamp(),
     updated_at=clock_timestamp()
 where id=p_activity;
 return n;
end;
$function$;

CREATE OR REPLACE FUNCTION public.special_activity_confirm_transaction_award_activation(p_org uuid, p_activity uuid, p_version timestamp with time zone, p_rule_version integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare settings public.special_activity_qualification_versions%rowtype;
  count_prizes integer;
begin
  if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' then raise exception 'protected_course_bag'; end if;
  perform id from public.special_activity_designs where id=p_activity and organization_id=p_org
    and qualification_activated_at is null for update;
  if not found then raise exception 'version_conflict'; end if;
  select * into settings from public.special_activity_qualification_versions where activity_id=p_activity order by version desc limit 1;
  if settings.version is distinct from p_rule_version or settings.configuration->>'runtimeVersion' is distinct from '2'
    then raise exception 'version_conflict'; end if;
  if settings.configuration ? 'topUpTiers' then raise exception 'paid_bag_checkout_not_ready'; end if;
  count_prizes:=public.special_activity_initialize_transaction_award_pool(p_org,p_activity,p_version);
  update public.special_activity_designs set
    published_design=jsonb_set(published_design,'{drawEnabled}','true'::jsonb),
    qualification_activated_at=clock_timestamp(),updated_at=clock_timestamp()
    where id=p_activity and organization_id=p_org;
  return count_prizes;
end;
$function$;

commit;
