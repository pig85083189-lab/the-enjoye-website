begin;

create table public.package_purchase_refunds (
  receipt_id uuid primary key references public.transactions(id),
  package_id uuid not null unique references public.customer_packages(id),
  stage text not null check (stage in ('reserved','review','refunded')),
  reason text not null,
  requested_by text not null,
  requested_at timestamptz not null default now(),
  confirmed_by text,
  confirmed_at timestamptz,
  evidence jsonb,
  check ((stage='refunded') = (confirmed_at is not null and confirmed_by is not null and evidence is not null))
);
create table public.package_purchase_refund_proofs (
  payment_id uuid primary key references public.transaction_payments(id),
  receipt_id uuid not null references public.package_purchase_refunds(receipt_id),
  organization_id uuid not null references public.organizations(id),
  method text not null,
  reference text not null,
  recorded_by text not null,
  recorded_at timestamptz not null default now(),
  unique (organization_id,method,reference)
);
create table public.package_purchase_draft_cancellations (
  draft_id uuid primary key references public.checkout_drafts(id),
  reason text not null,
  cancelled_by text not null,
  cancelled_at timestamptz not null default now()
);
alter table public.package_purchase_draft_cancellations enable row level security;
revoke all on public.package_purchase_draft_cancellations from public,anon,authenticated,service_role;
alter table public.package_purchase_refunds enable row level security;
alter table public.package_purchase_refund_proofs enable row level security;
revoke all on public.package_purchase_refunds,public.package_purchase_refund_proofs from public,anon,authenticated,service_role;

-- Both checkout paths serialize new uses on the same package row as refunds.
create or replace function public.package_component_options(p_org uuid,p_customer uuid,p_lines jsonb)
returns table(line_id uuid,entitlement_id uuid,name text,remaining bigint,package_name text)
language sql stable security definer set search_path='' as $$
  select l.id,e.id,e.name_snapshot,e.units-public.package_component_usage(e.id,true),p.name_snapshot
  from jsonb_to_recordset(p_lines) l(id uuid,scope uuid,kind text,reference text,quantity integer)
  join public.package_component_entitlements e on e.kind=l.kind and e.catalog_id=l.scope
    and (e.reference=l.reference or (e.kind='SERVICE' and l.reference=e.catalog_id::text))
  join public.customer_packages p on p.id=e.package_id
  join public.transactions t on t.id=p.purchase_transaction_id and t.status='COMPLETED'
  where p.organization_id=p_org and p.customer_id=p_customer and p.status='ACTIVE'
    and not exists(select from public.package_purchase_refunds r where r.package_id=p.id)
    and (p.expires_at is null or p.expires_at>statement_timestamp()) and l.quantity>0
    and e.units-public.package_component_usage(e.id,true)>=l.quantity
    and public.customer_line_membership_is_current(p_org,p_customer)
  order by l.id,p.purchased_at,e.id;
$$;

create function public.package_purchase_refund_block_use()
returns trigger language plpgsql security definer set search_path='' as $$
declare pack_id uuid;
begin
  if tg_table_name='package_component_uses' then
    select package_id into strict pack_id from public.package_component_entitlements where id=new.entitlement_id;
  else
    pack_id:=new.customer_package_id;
  end if;
  perform 1 from public.customer_packages where id=pack_id for update;
  if exists(select from public.package_purchase_refunds where package_id=pack_id) then
    raise exception 'package_purchase_refund_blocks_redemption';
  end if;
  return new;
end;
$$;
create trigger package_purchase_refund_block_component before insert on public.package_component_uses
  for each row execute function public.package_purchase_refund_block_use();
create trigger package_purchase_refund_block_legacy before insert on public.package_ledger_entries
  for each row when(new.type='REDEMPTION') execute function public.package_purchase_refund_block_use();

-- Scoped to the existing staff package-purchase route. Keep prior void guards.
create function public.package_purchase_refund_require_record()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.checkout_drafts d join public.customer_packages p on p.purchase_transaction_id=old.id
    where d.id=old.checkout_draft_id and d.app_id like 'package-sale-%')
    and not exists(select from public.package_purchase_refunds where receipt_id=old.id and stage='refunded') then
    raise exception 'package_purchase_refund_required';
  end if;
  return new;
end;
$$;
create trigger package_purchase_refund_require_record before update of status on public.transactions
  for each row when(old.status='COMPLETED' and new.status='VOIDED')
  execute function public.package_purchase_refund_require_record();

create function public.finance_package_purchase_refund(p_org uuid,p_actor uuid,p_action text,p_target text,
  p_reason text default null,p_evidence jsonb default null,p_locations text[] default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  draft public.checkout_drafts%rowtype;
  receipt public.transactions%rowtype;
  pack public.customer_packages%rowtype;
  original public.package_ledger_entries%rowtype;
  debit public.stored_value_ledger_entries%rowtype;
  refund public.package_purchase_refunds%rowtype;
  manager public.staff_auth_memberships%rowtype;
  tenders jsonb;
  tender record;
  proof text;
  wallet bigint;
  external_count integer;
  unused boolean;
begin
  if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
     and (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') is distinct from 'service_role'
  then raise exception 'package_refund_forbidden'; end if;
  if p_action is null or p_action not in ('lookup','request','record_proof','complete','cancel_draft')
    or p_locations is null or nullif(btrim(p_target),'') is null or length(p_target)>128
    or (p_action in ('request','cancel_draft') and (nullif(btrim(p_reason),'') is null or length(p_reason)>500))
  then raise exception 'package_refund_invalid'; end if;

  -- Match the purchase lock order. A timeout can retry with the same receipt or draft.
  if p_action='cancel_draft' then
    select * into draft from public.checkout_drafts d where d.organization_id=p_org and d.app_id=p_target for update;
  else
    select d.* into draft from public.transactions t join public.checkout_drafts d on d.id=t.checkout_draft_id
      and d.organization_id=t.organization_id
      where t.organization_id=p_org and t.transaction_number=p_target for update of d;
  end if;
  if draft.id is null or coalesce(draft.app_id,'') not like 'package-sale-%' or draft.appointment_id is not null
    or (select count(*) from public.checkout_items where checkout_draft_id=draft.id)<>1
    or not exists(select from public.checkout_items where checkout_draft_id=draft.id and type='PACKAGE_PURCHASE' and quantity=1)
  then raise exception 'package_refund_not_found'; end if;

  select m.* into manager from public.staff_auth_memberships m
    join public.organizations o on o.app_id=m.organization_id
    join public.locations l on l.id=draft.location_id and l.organization_id=o.id
    where o.id=p_org and (cardinality(p_locations)=0 or l.app_id=any(p_locations)) and m.is_active and m.role in ('OWNER','MANAGER')
      and public.is_operational_staff_id(m.user_id)
      and (m.auth_user_id=p_actor or exists(select from public.finance_booking_actor_links a
          where a.finance_membership_id=m.id and a.booking_auth_user_id=p_actor))
      and (not exists(select from public.staff_auth_membership_locations ml where ml.membership_id=m.id)
        or exists(select from public.staff_auth_membership_locations ml where ml.membership_id=m.id and ml.location_id=l.app_id))
    order by m.id limit 1;
  if manager.id is null then raise exception 'package_refund_forbidden'; end if;

  if p_action='cancel_draft' then
    if p_evidence is distinct from '{"confirmedUnpaid":true}'::jsonb then raise exception 'package_refund_draft_requires_review'; end if;
    if exists(select from public.transactions where checkout_draft_id=draft.id)
      or exists(select from public.checkout_payments where checkout_draft_id=draft.id)
      or draft.status not in ('OPEN','VOIDED') then raise exception 'package_refund_draft_requires_review'; end if;
    if draft.status='OPEN' then
      update public.checkout_drafts set status='VOIDED' where id=draft.id;
      insert into public.package_purchase_draft_cancellations(draft_id,reason,cancelled_by)
        values(draft.id,btrim(p_reason),manager.user_id);
    elsif not exists(select from public.package_purchase_draft_cancellations where draft_id=draft.id) then
      raise exception 'package_refund_draft_requires_review';
    end if;
    return jsonb_build_object('stage','cancelled');
  end if;

  select * into strict receipt from public.transactions t where t.organization_id=p_org and t.transaction_number=p_target
    and t.checkout_draft_id=draft.id and t.location_id=draft.location_id and t.customer_id=draft.customer_id for update;
  select * into strict pack from public.customer_packages p where p.organization_id=p_org
    and p.purchase_transaction_id=receipt.id and p.customer_id=receipt.customer_id for update;
  select * into strict original from public.package_ledger_entries e where e.organization_id=p_org
    and e.customer_package_id=pack.id and e.customer_id=pack.customer_id and e.transaction_id=receipt.id
    and e.type='PURCHASE' and e.session_delta>0;

  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'method',t.method,'amount',t.amount_minor) order by t.id),'[]'),
    coalesce(sum(t.amount_minor) filter(where t.method='STORED_VALUE'),0),
    count(*) filter(where t.method<>'STORED_VALUE')
    into tenders,wallet,external_count from public.transaction_payments t
    where t.organization_id=p_org and t.transaction_id=receipt.id;
  if receipt.currency<>'TWD' or receipt.total_minor<=0 or receipt.total_minor<>pack.price_snapshot_minor
    or receipt.total_minor is distinct from (select sum((t->>'amount')::bigint) from jsonb_array_elements(tenders) t)
    or exists(select from jsonb_array_elements(tenders) t
       where (t->>'amount')::bigint<=0 or t->>'method' not in ('STORED_VALUE','CASH','CARD','TRANSFER','OTHER'))
  then raise exception 'package_refund_invalid_receipt'; end if;

  select * into refund from public.package_purchase_refunds where receipt_id=receipt.id;
  if refund.stage='refunded' then
    if p_action='complete' and p_evidence is distinct from refund.evidence then raise exception 'package_refund_evidence_conflict'; end if;
  else
    if receipt.status<>'COMPLETED' or draft.status<>'COMPLETED' or pack.status='VOIDED'
    then raise exception 'package_refund_invalid_receipt'; end if;
    unused:=not exists(select from public.package_ledger_entries e where e.customer_package_id=pack.id and e.id<>original.id)
      and not exists(select from public.package_component_entitlements e join public.package_component_uses u on u.entitlement_id=e.id
        join public.package_component_checkouts c on c.id=u.checkout_id where e.package_id=pack.id and c.state in ('held','completed','review'));

    if p_action='request' and refund.receipt_id is null then
      insert into public.package_purchase_refunds(receipt_id,package_id,stage,reason,requested_by)
        values(receipt.id,pack.id,case when unused then 'reserved' else 'review' end,btrim(p_reason),manager.user_id)
        returning * into refund;
      update public.customer_packages set updated_at=now() where id=pack.id;
    elsif p_action in ('record_proof','complete') then
      if not unused or refund.stage is distinct from 'reserved' then raise exception 'package_refund_requires_review'; end if;
      if jsonb_typeof(p_evidence) is distinct from 'object' then raise exception 'package_refund_evidence_required'; end if;
      if (p_action='complete' and (select count(*) from jsonb_object_keys(p_evidence))<>external_count)
        or (p_action='record_proof' and p_evidence='{}')
        or exists(select from jsonb_object_keys(p_evidence) k where not exists(
          select from public.transaction_payments t where t.organization_id=p_org and t.transaction_id=receipt.id
            and t.method<>'STORED_VALUE' and t.id::text=k))
      then raise exception 'package_refund_evidence_required'; end if;
      for tender in select t.id,t.method::text from public.transaction_payments t
        where t.organization_id=p_org and t.transaction_id=receipt.id and t.method<>'STORED_VALUE'
          and p_evidence ? t.id::text
      loop
        proof:=btrim(p_evidence->>tender.id::text);
        if jsonb_typeof(p_evidence->tender.id::text) is distinct from 'string' or length(proof) not between 6 and 200
        then raise exception 'package_refund_evidence_required'; end if;
        insert into public.package_purchase_refund_proofs(payment_id,receipt_id,organization_id,method,reference,recorded_by)
          values(tender.id,receipt.id,p_org,tender.method,proof,manager.user_id)
          on conflict (payment_id) do nothing;
        if (select reference from public.package_purchase_refund_proofs where payment_id=tender.id) is distinct from proof
        then raise exception 'package_refund_evidence_conflict'; end if;
      end loop;
    end if;

    if p_action='complete' then
      if wallet>0 then
        select * into strict debit from public.stored_value_ledger_entries e
          where e.organization_id=p_org and e.transaction_id=receipt.id and e.type='PAYMENT'
            and e.effect_key='checkout:'||draft.id::text and e.amount_delta_minor=-wallet;
        perform 1 from public.stored_value_accounts where id=debit.account_id and organization_id=p_org
          and customer_id=debit.customer_id for update;
        if not found or exists(select from public.stored_value_ledger_entries where reverses_entry_id=debit.id)
        then raise exception 'package_refund_wallet_mismatch'; end if;
        insert into public.stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,
          transaction_id,location_id,effect_key,reverses_entry_id,created_by_staff_id,reason)
          values(p_org,debit.account_id,debit.customer_id,'REVERSAL',wallet,receipt.id,receipt.location_id,
            'package-purchase-refund:'||receipt.id,debit.id,manager.user_id,refund.reason);
      end if;
      insert into public.package_ledger_entries (organization_id,customer_package_id,customer_id,type,session_delta,
        transaction_id,location_id,reason,effect_key,reverses_entry_id,created_by_staff_id)
        values(p_org,pack.id,pack.customer_id,'REVERSAL',-original.session_delta,receipt.id,receipt.location_id,
          refund.reason,'package-purchase-refund:'||receipt.id,original.id,manager.user_id);
      update public.package_purchase_refunds set stage='refunded',confirmed_by=manager.user_id,confirmed_at=now(),evidence=p_evidence
        where receipt_id=receipt.id returning * into refund;
      update public.customer_packages set status='VOIDED' where id=pack.id;
      update public.checkout_drafts set status='VOIDED' where id=draft.id;
      update public.transactions set status='VOIDED',voided_at=now(),voided_by=manager.user_id,void_reason=refund.reason
        where id=receipt.id;
    end if;
  end if;
  return jsonb_build_object('stage',coalesce(refund.stage,'eligible_to_request'),'receipt',receipt.transaction_number,
     'purchase',pack.name_snapshot,'payments',tenders,'reason',refund.reason,
    'proofs',coalesce((select jsonb_object_agg(p.payment_id,p.reference)
      from public.package_purchase_refund_proofs p where p.receipt_id=receipt.id),'{}'));
end;
$$;
create function public.package_purchase_refund_states(p_org uuid,p_customer uuid)
returns table(package_id uuid,stage text)
language sql stable security definer set search_path='' as $$
  select r.package_id,r.stage from public.package_purchase_refunds r
  join public.customer_packages p on p.id=r.package_id
  where p.organization_id=p_org and p.customer_id=p_customer
    and public.customer_line_membership_is_current(p_org,p_customer);
$$;
revoke all on function public.package_purchase_refund_states(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.package_purchase_refund_states(uuid,uuid) to service_role;

revoke all on function public.package_purchase_refund_block_use(),public.package_purchase_refund_require_record(),
  public.finance_package_purchase_refund(uuid,uuid,text,text,text,jsonb,text[]) from public,anon,authenticated,service_role;
grant execute on function public.finance_package_purchase_refund(uuid,uuid,text,text,text,jsonb,text[]) to service_role;
commit;
