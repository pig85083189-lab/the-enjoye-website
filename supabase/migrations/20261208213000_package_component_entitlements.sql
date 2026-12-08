begin;

-- Legacy holdings retain the existing shared ledger. Component plans have
-- immutable purchase snapshots and use the separate per-item ledger below.
alter table public.package_definitions add column component_plan jsonb
  check(component_plan is null or jsonb_typeof(component_plan)='array');

-- Existing staff table grants still apply to ordinary definitions. Advanced
-- plans must pass the scoped Manager/Booking catalogue server validation.
create function public.package_component_fence_definition_writes()
returns trigger language plpgsql set search_path='' as $$
begin
  if (new.component_plan is not null or (tg_op='UPDATE' and old.component_plan is not null))
     and coalesce(nullif(current_setting('request.jwt.claim.role',true),''),
       nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') is distinct from 'service_role' then
    raise exception 'package_component_definition_requires_server';
  end if;
  return new;
end;
$$;
revoke all on function public.package_component_fence_definition_writes() from public,anon,authenticated,service_role;
create trigger package_component_fence_definition_writes before insert or update on public.package_definitions
  for each row execute function public.package_component_fence_definition_writes();

create table public.package_component_purchase_quotes (
  draft_id uuid primary key references public.checkout_drafts(id) on delete cascade,
  definition_id uuid not null references public.package_definitions(id),
  plan jsonb not null
);
create table public.package_component_entitlements (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.customer_packages(id),
  kind text not null check(kind in ('SERVICE','CUSTOM')),
  catalog_id uuid not null,
  reference text not null,
  name_snapshot text not null check(length(name_snapshot) between 1 and 250),
  units integer not null check(units between 1 and 10000),
  unique(package_id,kind,catalog_id)
);
create table public.package_component_checkouts (
  id uuid primary key,
  organization_id uuid not null,
  customer_id uuid not null,
  booking_customer uuid not null,
  booking_draft uuid not null,
  input jsonb not null,
  lines jsonb,
  total bigint,
  tenders jsonb not null,
  state text not null check(state in ('held','rejected','completed','review')),
  wallet_effect text unique,
  receipt uuid unique,
  receipt_number text,
  used_at timestamptz
);
create unique index package_component_active_draft on public.package_component_checkouts(organization_id,booking_draft)
  where state<>'rejected';
create table public.package_component_uses (
  checkout_id uuid not null references public.package_component_checkouts(id),
  line_id uuid not null,
  entitlement_id uuid not null references public.package_component_entitlements(id),
  units integer not null check(units between 1 and 10000),
  primary key(checkout_id,line_id)
);
create index package_component_uses_entitlement on public.package_component_uses(entitlement_id);
alter table public.package_component_purchase_quotes enable row level security;
alter table public.package_component_entitlements enable row level security;
alter table public.package_component_checkouts enable row level security;
alter table public.package_component_uses enable row level security;
revoke all on public.package_component_purchase_quotes,public.package_component_entitlements,
  public.package_component_checkouts,public.package_component_uses from public,anon,authenticated,service_role;

create function public.package_component_capture_quote()
returns trigger language plpgsql security definer set search_path='' as $$
declare d public.package_definitions%rowtype;
begin
  select * into d from public.package_definitions where organization_id=new.organization_id
    and app_id=new.reference_id and is_active for share;
  if d.component_plan is not null then
    insert into public.package_component_purchase_quotes(draft_id,definition_id,plan)
      values(new.checkout_draft_id,d.id,d.component_plan);
  end if;
  return new;
end;
$$;
create trigger package_component_capture_quote after insert on public.checkout_items
  for each row when(new.type='PACKAGE_PURCHASE') execute function public.package_component_capture_quote();

create function public.package_component_capture_purchase()
returns trigger language plpgsql security definer set search_path='' as $$
declare offered jsonb;
  draft uuid;
begin
  select component_plan into offered from public.package_definitions
    where id=new.package_definition_id and organization_id=new.organization_id for share;
  select checkout_draft_id into draft from public.transactions t where t.id=new.purchase_transaction_id
    and t.organization_id=new.organization_id and t.customer_id=new.customer_id and t.status='COMPLETED';
  if offered is null then
    if exists(select from public.package_component_purchase_quotes q where q.draft_id=draft) then
      raise exception 'package_component_offer_changed';
    end if;
    return new;
  end if;
  if not exists(select from public.package_component_purchase_quotes q
      where q.draft_id=draft and q.definition_id=new.package_definition_id and q.plan=offered)
    or jsonb_array_length(offered) not between 2 and 60
    or not exists(select from jsonb_array_elements(offered) x where x->>'kind'='SERVICE')
    or not exists(select from jsonb_array_elements(offered) x where x->>'kind'='CUSTOM') then
    raise exception 'package_component_offer_changed';
  end if;
  insert into public.package_component_entitlements(package_id,kind,catalog_id,reference,name_snapshot,units)
    select new.id,c.kind,c.id,c.reference,c.name,c.units
    from jsonb_to_recordset(offered) c(kind text,id uuid,reference text,name text,units integer)
    where (c.kind='CUSTOM' and c.reference='booking-addon:'||c.id::text)
       or (c.kind='SERVICE' and exists(select from public.services s
         where s.id=c.id and s.app_id=c.reference and s.organization_id=new.organization_id and s.is_active));
  if (select count(*) from public.package_component_entitlements e where e.package_id=new.id)<>jsonb_array_length(offered) then
    raise exception 'package_component_invalid_catalog';
  end if;
  return new;
end;
$$;
create trigger package_component_capture_purchase after insert on public.customer_packages
  for each row execute function public.package_component_capture_purchase();

create function public.package_component_fence_legacy()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.package_component_entitlements e where e.package_id=new.customer_package_id) then
    raise exception 'package_component_checkout_required';
  end if;
  return new;
end;
$$;
create trigger package_component_fence_legacy before insert on public.package_ledger_entries
  for each row when(new.type='REDEMPTION') execute function public.package_component_fence_legacy();

create function public.package_component_usage(p_entitlement uuid,p_holds boolean)
returns bigint language sql stable set search_path='' as $$
  select coalesce(sum(u.units),0) from public.package_component_uses u
    join public.package_component_checkouts c on c.id=u.checkout_id
    where u.entitlement_id=p_entitlement and (c.state in ('completed','review') or (p_holds and c.state='held'));
$$;

create function public.package_component_options(p_org uuid,p_customer uuid,p_lines jsonb)
returns table(line_id uuid,entitlement_id uuid,name text,remaining bigint,package_name text)
language sql stable security definer set search_path='' as $$
  select l.id,e.id,e.name_snapshot,e.units-public.package_component_usage(e.id,true),p.name_snapshot
  from jsonb_to_recordset(p_lines) l(id uuid,scope uuid,kind text,reference text,quantity integer)
  join public.package_component_entitlements e on e.kind=l.kind and e.catalog_id=l.scope
    and (e.reference=l.reference or (e.kind='SERVICE' and l.reference=e.catalog_id::text))
  join public.customer_packages p on p.id=e.package_id
  join public.transactions t on t.id=p.purchase_transaction_id and t.status='COMPLETED'
  where p.organization_id=p_org and p.customer_id=p_customer and p.status='ACTIVE'
    and (p.expires_at is null or p.expires_at>statement_timestamp()) and l.quantity>0
    and e.units-public.package_component_usage(e.id,true)>=l.quantity
    and public.customer_line_membership_is_current(p_org,p_customer)
  order by l.id,p.purchased_at,e.id;
$$;

create function public.package_component_hold(p_org uuid,p_checkout uuid,p_customer uuid,p_draft uuid,p_booking_customer uuid,
  p_lines jsonb,p_selections jsonb,p_total bigint,p_tenders jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior public.package_component_checkouts%rowtype;
  payload jsonb:=jsonb_build_array(p_lines,p_selections,p_total,p_tenders);
  priced jsonb;
  payable bigint;
  chosen int;
begin
  if p_checkout is null or p_draft is null or p_booking_customer is null
    or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_typeof(p_selections) is distinct from 'array'
    or jsonb_typeof(p_tenders) is distinct from 'array' or p_total is null or p_total<0 then
    raise exception 'package_component_invalid_checkout';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('package-component:'||p_checkout,0));
  select * into prior from public.package_component_checkouts where id=p_checkout;
  if found then
    if (prior.organization_id,prior.customer_id,prior.booking_draft,prior.booking_customer,prior.input)
      is distinct from (p_org,p_customer,p_draft,p_booking_customer,payload) then
      raise exception 'package_component_request_conflict';
    end if;
    return jsonb_build_object('state',prior.state,'lines',prior.lines,'total',prior.total);
  end if;
  begin
    chosen:=jsonb_array_length(p_selections);
    if chosen not between 1 and 60 or jsonb_array_length(p_lines) not between 1 and 100
      or jsonb_array_length(p_tenders)>4
      or exists(select from jsonb_to_recordset(p_tenders) t(id text,method text,amount bigint)
        where coalesce(t.id,'')='' or coalesce(t.method,'') not in ('CASH','CARD','TRANSFER','OTHER','STORED_VALUE')
          or t.amount is null or t.amount not between 1 and 100000000)
      or (select count(*) from jsonb_array_elements(p_tenders) t where t->>'method'='STORED_VALUE')>1
      or (select count(distinct t->>'id') from jsonb_array_elements(p_tenders) t)<>jsonb_array_length(p_tenders)
      or coalesce((select sum((t->>'amount')::bigint) from jsonb_array_elements(p_tenders) t),0)<>p_total
      or exists(select from jsonb_to_recordset(p_lines) l(id uuid,app text,scope uuid,kind text,reference text,quantity integer,unit bigint,regular bigint)
        where l.id is null or l.app is null or l.scope is null or l.reference is null
          or coalesce(l.kind,'') not in ('SERVICE','CUSTOM') or l.unit is null or l.unit not between 0 and 100000000
          or l.quantity is null or l.quantity not between 1 and 10000 or l.regular is distinct from l.unit*l.quantity)
      or (select count(distinct l->>'id') from jsonb_array_elements(p_lines) l)<>jsonb_array_length(p_lines)
      or (select count(distinct l->>'app') from jsonb_array_elements(p_lines) l)<>jsonb_array_length(p_lines)
      or (select count(distinct s->>'line_id') from jsonb_array_elements(p_selections) s)<>chosen
      or not exists(select from public.member_booking_finance_identity_links m where m.organization_id=p_org
        and m.booking_organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
        and m.finance_customer_id=p_customer and m.booking_customer_id=p_booking_customer and m.revoked_at is null)
      then raise exception 'package_component_invalid_selection' using errcode='23514'; end if;

    -- Serialize by holding so another cart or a purchase reversal cannot
    -- claim the same capacity before the new reservation is visible.
    perform p.id from public.customer_packages p where p.organization_id=p_org and p.customer_id=p_customer
      and p.id in (select e.package_id from public.package_component_entitlements e
        join jsonb_to_recordset(p_selections) s(entitlement_id uuid) on s.entitlement_id=e.id)
      order by p.id for update;
    if (select count(*) from public.package_component_options(p_org,p_customer,p_lines) q
      join jsonb_to_recordset(p_selections) s(line_id uuid,entitlement_id uuid) using(line_id,entitlement_id))<>chosen
      or exists(select from jsonb_to_recordset(p_selections) s(line_id uuid,entitlement_id uuid)
         join jsonb_to_recordset(p_lines) l(id uuid,quantity integer) on l.id=s.line_id
         group by s.entitlement_id having sum(l.quantity)>(
           select e.units-public.package_component_usage(e.id,true) from public.package_component_entitlements e
           where e.id=s.entitlement_id))
      then raise exception 'package_component_capacity_changed' using errcode='23514'; end if;

    select jsonb_agg(jsonb_build_object('id',l.id,'app',l.app,'kind',l.kind,'reference',l.reference,
      'quantity',l.quantity,'unit',l.unit,'regular',l.regular,'saving',case when s.line_id is null then 0 else l.regular end) order by l.id),
      sum(case when s.line_id is null then l.regular else 0 end) into priced,payable
    from jsonb_to_recordset(p_lines) l(id uuid,app text,kind text,reference text,quantity int,unit bigint,regular bigint)
    left join jsonb_to_recordset(p_selections) s(line_id uuid) on s.line_id=l.id;
    if payable is distinct from p_total then raise exception 'package_component_price_changed' using errcode='23514'; end if;
    insert into public.package_component_checkouts(id,organization_id,customer_id,booking_draft,booking_customer,input,lines,total,tenders,state)
      values(p_checkout,p_org,p_customer,p_draft,p_booking_customer,payload,priced,payable,p_tenders,'held');
    insert into public.package_component_uses(checkout_id,line_id,entitlement_id,units)
      select p_checkout,s.line_id,s.entitlement_id,l.quantity
      from jsonb_to_recordset(p_selections) s(line_id uuid,entitlement_id uuid)
      join jsonb_to_recordset(p_lines) l(id uuid,quantity int) on l.id=s.line_id;
  exception when check_violation then
    insert into public.package_component_checkouts(id,organization_id,customer_id,booking_draft,booking_customer,input,tenders,state)
      values(p_checkout,p_org,p_customer,p_draft,p_booking_customer,payload,p_tenders,'rejected');
    return jsonb_build_object('state','rejected');
  end;
  return jsonb_build_object('state','held','lines',priced,'total',payable);
end;
$$;

create function public.package_component_finalize(p_checkout uuid,p_evidence jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare c public.package_component_checkouts%rowtype;
  r uuid;
begin
  select * into strict c from public.package_component_checkouts where id=p_checkout for update;
  if c.state='rejected' then return 'rejected'; end if;
  if coalesce(p_evidence->>'state','') not in ('completed','voided') then return 'pending'; end if;
  r:=(p_evidence->>'receipt')::uuid;
  if r is null or nullif(p_evidence->>'number','') is null or p_evidence->>'paidAt' is null
    or (p_evidence->>'draft')::uuid is distinct from c.booking_draft
    or (p_evidence->>'customer')::uuid is distinct from c.booking_customer
    or p_evidence->'lines' is distinct from c.lines or p_evidence->'tenders' is distinct from c.tenders
    or p_evidence->'total' is distinct from to_jsonb(c.total)
    or (c.receipt is not null and c.receipt<>r)
    or (exists(select from jsonb_array_elements(c.tenders) t where t->>'method'='STORED_VALUE') and c.wallet_effect is null)
    then raise exception 'package_component_evidence_mismatch'; end if;
  update public.package_component_checkouts set receipt=r,receipt_number=p_evidence->>'number',
    used_at=(p_evidence->>'paidAt')::timestamptz,
    state=case when c.state='review' or p_evidence->>'state'='voided' then 'review' else 'completed' end
    where id=p_checkout returning state into c.state;
  return c.state;
end;
$$;

create function public.package_component_history(p_org uuid,p_customer uuid)
returns table(package_id uuid,kind text,catalog_id uuid,name text,units integer,remaining bigint,uses jsonb)
language sql stable security definer set search_path='' as $$
  select p.id,e.kind,e.catalog_id,e.name_snapshot,e.units,
    case when p.status='VOIDED' or t.status<>'COMPLETED' then 0 else e.units-public.package_component_usage(e.id,true) end,
    coalesce((select jsonb_agg(jsonb_build_object('receipt',c.receipt_number,'at',c.used_at,'units',u.units,'state',c.state)
      order by c.used_at desc,c.id) from public.package_component_uses u
      join public.package_component_checkouts c on c.id=u.checkout_id
      where u.entitlement_id=e.id and c.state in ('completed','review')),'[]'::jsonb)
  from public.package_component_entitlements e join public.customer_packages p on p.id=e.package_id
  join public.transactions t on t.id=p.purchase_transaction_id
  where p.organization_id=p_org and p.customer_id=p_customer
    and public.customer_line_membership_is_current(p_org,p_customer)
  order by p.purchased_at desc,p.id,e.kind,e.name_snapshot,e.id;
$$;

create function public.package_component_fence_purchase_void()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform p.id from public.customer_packages p where p.purchase_transaction_id=old.id order by p.id for update;
  if exists(select from public.customer_packages p join public.package_component_entitlements e on e.package_id=p.id
    join public.package_component_uses u on u.entitlement_id=e.id join public.package_component_checkouts c on c.id=u.checkout_id
    where p.purchase_transaction_id=old.id and c.state in ('held','completed','review')) then
    raise exception 'package_component_purchase_requires_review';
  end if;
  return new;
end;
$$;
create trigger package_component_fence_purchase_void before update of status on public.transactions
  for each row when(old.status='COMPLETED' and new.status='VOIDED') execute function public.package_component_fence_purchase_void();

revoke all on function public.package_component_capture_quote(),public.package_component_capture_purchase(),
  public.package_component_fence_legacy(),public.package_component_fence_purchase_void(),
  public.package_component_usage(uuid,boolean),public.package_component_options(uuid,uuid,jsonb),
  public.package_component_hold(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,bigint,jsonb),
  public.package_component_finalize(uuid,jsonb),public.package_component_history(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.package_component_options(uuid,uuid,jsonb),
  public.package_component_hold(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,bigint,jsonb),
  public.package_component_finalize(uuid,jsonb),public.package_component_history(uuid,uuid) to service_role;

commit;
