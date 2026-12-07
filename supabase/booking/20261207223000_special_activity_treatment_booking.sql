begin;

create table public.special_activity_treatment_booking (
  id uuid primary key,
  draft_id uuid not null references public.checkout_drafts(id),
  actor uuid not null,
  customer_id uuid not null,
  draft_version timestamptz not null,
  request jsonb not null,
  state text not null default 'planned' check(state in ('planned','posting','completed','rejected')),
  lines jsonb,
  wallet jsonb,
  receipt_id uuid unique references public.transactions(id)
);
create unique index active_treatment_award_booking on public.special_activity_treatment_booking(draft_id)
  where state<>'rejected';
alter table public.special_activity_treatment_booking enable row level security;
revoke all on public.special_activity_treatment_booking from public,anon,authenticated,service_role;
grant select on public.special_activity_treatment_booking to service_role;

create function public.special_activity_fence_treatment_draft()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.special_activity_treatment_booking p where p.draft_id=old.id
     and p.state in ('planned','completed')) then raise exception 'activity_award_checkout_locked'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_fence_treatment_draft() from public,anon,authenticated,service_role;
create trigger special_activity_fence_treatment_draft before update or delete on public.checkout_drafts
 for each row execute function public.special_activity_fence_treatment_draft();

create function public.special_activity_prepare_treatment_checkout(p_checkout uuid,p_draft uuid,p_actor uuid,
  p_customer uuid,p_revision timestamptz,p_request jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare existing public.special_activity_treatment_booking%rowtype;
begin
  perform id from public.checkout_drafts where id=p_draft
    and organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
    and customer_id=p_customer and status in ('OPEN','READY') and updated_at=p_revision
    and currency='TWD' for update;
  if not found or p_checkout is null or p_actor is null or p_customer is null
    or jsonb_typeof(p_request) is distinct from 'object' then raise exception 'activity_award_draft_changed'; end if;
  select * into existing from public.special_activity_treatment_booking where draft_id=p_draft and state<>'rejected';
  if found then
    if existing.actor<>p_actor then raise exception 'activity_award_wrong_actor'; end if;
    return existing.id;
  end if;
  if exists(select from public.stored_value_debit_receipts r join public.checkout_drafts d on d.id=p_draft
      and r.organization_id=d.organization_id and r.checkout_app_id=d.app_id where r.status in ('PENDING','POSTED'))
    or exists(select from public.course_bag_booking_settlement_plans where draft_id=p_draft and hold_rejected_at is null)
    or exists(select from public.transactions where checkout_draft_id=p_draft)
    then raise exception 'activity_award_draft_changed'; end if;
  insert into public.special_activity_treatment_booking(id,draft_id,actor,customer_id,draft_version,request)
    values(p_checkout,p_draft,p_actor,p_customer,p_revision,p_request);
  return p_checkout;
end;
$$;
revoke all on function public.special_activity_prepare_treatment_checkout(uuid,uuid,uuid,uuid,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_prepare_treatment_checkout(uuid,uuid,uuid,uuid,timestamptz,jsonb) to service_role;

create function public.special_activity_reject_treatment_checkout(p_checkout uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update public.special_activity_treatment_booking p set state='rejected'
    where p.id=p_checkout and p.state='planned'
      and not exists(select from public.transactions t where t.checkout_draft_id=p.draft_id);
  return found;
end;
$$;
revoke all on function public.special_activity_reject_treatment_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_reject_treatment_checkout(uuid) to service_role;

-- A plan is armed only after Finance durably reserved the uses. Booking
-- settlement is invoked with the user's session and never trusts browser prices.
create function public.special_activity_arm_treatment_checkout(p_checkout uuid,p_priced jsonb,p_wallet jsonb default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if jsonb_typeof(p_priced) is distinct from 'array' then return false; end if;
  update public.special_activity_treatment_booking set lines=p_priced,wallet=p_wallet
    where id=p_checkout and state in ('planned','completed')
      and (lines is null or (lines=p_priced and wallet is not distinct from p_wallet));
  return found;
end;
$$;
revoke all on function public.special_activity_arm_treatment_checkout(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_arm_treatment_checkout(uuid,jsonb,jsonb) to service_role;

create function public.special_activity_read_treatment_evidence(p_checkout uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare plan public.special_activity_treatment_booking%rowtype;
  receipt public.transactions%rowtype;
  tender_snapshot jsonb;
  line_snapshot jsonb;
begin
  select * into plan from public.special_activity_treatment_booking where id=p_checkout;
  if not found or plan.receipt_id is null then return jsonb_build_object('state','pending'); end if;
  select * into receipt from public.transactions t where t.id=plan.receipt_id
    and t.checkout_draft_id=plan.draft_id and t.customer_id=plan.customer_id
    and t.organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d';
  if not found or receipt.status not in ('COMPLETED','VOIDED') or receipt.completed_at is null then
    return jsonb_build_object('state','pending');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.app_id,'method',p.method::text,'amount',p.amount_minor)
      order by p.app_id),'[]'::jsonb) into tender_snapshot
    from public.transaction_payments p where p.transaction_id=receipt.id
      and p.organization_id=receipt.organization_id and p.paid_at is not null;
  select jsonb_agg(jsonb_build_object('id',l.id,'app',i.app_id,'kind',i.type::text,'reference',i.reference_id,
      'quantity',i.quantity,'unit',i.unit_price_minor,'regular',i.line_subtotal_minor,'saving',i.discount_amount_minor) order by l.id)
    into line_snapshot from public.transaction_items i
    left join jsonb_to_recordset(plan.lines) l(id uuid,app text) on l.app=i.app_id
    where i.transaction_id=receipt.id and i.organization_id=receipt.organization_id
      and i.line_total_minor=i.line_subtotal_minor-i.discount_amount_minor;
  if line_snapshot is distinct from plan.lines or tender_snapshot is distinct from plan.request->'p_tenders'
    or to_jsonb(receipt.total_minor) is distinct from plan.request->'p_total' then
    return jsonb_build_object('state','pending');
  end if;
  return jsonb_build_object('state',case when receipt.status='VOIDED' then 'voided' else 'completed' end,
    'draft',plan.draft_id,'receipt',receipt.id,'number',receipt.transaction_number,'customer',receipt.customer_id,
    'total',receipt.total_minor,'paidAt',receipt.completed_at,'tenders',tender_snapshot,'lines',line_snapshot);
end;
$$;
revoke all on function public.special_activity_read_treatment_evidence(uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_read_treatment_evidence(uuid) to service_role;

create function public.special_activity_post_treatment_checkout(p_checkout uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare plan public.special_activity_treatment_booking%rowtype;
  draft public.checkout_drafts%rowtype;
  receipt uuid;
  bundle jsonb;
  tenders jsonb;
  current_lines jsonb;
  original_lines jsonb;
  wallet_amount bigint;
  source_key text;
  effect text;
begin
  select * into strict plan from public.special_activity_treatment_booking where id=p_checkout;
  if auth.uid() is distinct from plan.actor then raise exception 'activity_award_wrong_actor'; end if;
  select * into strict draft from public.checkout_drafts where id=plan.draft_id for update;
  perform public.assert_commerce_checkout_actor(draft.organization_id,draft.location_id);
  select * into strict plan from public.special_activity_treatment_booking where id=p_checkout for update;
  if plan.state='completed' then return public.commerce_checkout_bundle(draft); end if;
  if plan.state<>'planned' or plan.lines is null or draft.status not in ('OPEN','READY')
    or draft.customer_id<>plan.customer_id or draft.updated_at is distinct from plan.draft_version
    or draft.discount_total_minor<>0 or (draft.package_redemption is not null and draft.package_redemption<>'null'::jsonb)
    or exists(select from public.checkout_discounts where checkout_draft_id=draft.id)
    or exists(select from public.checkout_payments where checkout_draft_id=draft.id and method='PACKAGE')
    or exists(select from public.transactions where checkout_draft_id=draft.id)
    then raise exception 'activity_award_draft_changed'; end if;
  perform id from public.checkout_items where checkout_draft_id=draft.id order by id for update;
  select jsonb_agg(jsonb_build_object('id',i.id,'app',i.app_id,'kind',i.type::text,'reference',i.reference_id,
    'quantity',i.quantity,'unit',i.unit_price_minor,'regular',i.line_subtotal_minor,'saving',i.discount_amount_minor) order by i.id)
      into current_lines from public.checkout_items i where i.checkout_draft_id=draft.id
      and i.organization_id=draft.organization_id and i.quantity>0 and i.line_total_minor=i.line_subtotal_minor
      and i.line_subtotal_minor=i.unit_price_minor*i.quantity
      and (i.type='SERVICE' or (i.type='CUSTOM' and i.reference_id like 'booking-addon:%'));
  select jsonb_agg(value||'{"saving":0}'::jsonb order by value->>'id') into original_lines
    from jsonb_array_elements(plan.lines);
  if current_lines is distinct from original_lines
    or (select count(*) from public.checkout_items where checkout_draft_id=draft.id)<>jsonb_array_length(plan.lines)
    then raise exception 'activity_award_draft_changed'; end if;
  tenders:=plan.request->'p_tenders';
  if jsonb_typeof(tenders) is distinct from 'array' or jsonb_array_length(tenders)>4
    or exists(select from jsonb_array_elements(tenders) x where x->>'method' not in ('CASH','CARD','TRANSFER','OTHER','STORED_VALUE')
      or coalesce(x->>'id','')='' or coalesce(x->>'amount','')!~'^[1-9][0-9]{0,8}$')
    then raise exception 'activity_award_tenders_invalid'; end if;
  select sum((x->>'amount')::bigint) into wallet_amount from jsonb_array_elements(tenders) x
    where x->>'method'='STORED_VALUE';
  update public.special_activity_treatment_booking set state='posting' where id=p_checkout;
  if wallet_amount is not null then
    select coalesce(nullif(btrim(c.app_id),''),c.id::text) into source_key from public.customers c
      where c.id=draft.customer_id and c.organization_id=draft.organization_id and c.status='ACTIVE';
    effect:='booking-checkout:'||draft.app_id;
    if source_key is null or plan.wallet->>'effect' is distinct from effect
      or plan.wallet->'amount' is distinct from to_jsonb(wallet_amount) then raise exception 'activity_award_wallet_pending'; end if;
    perform public.claim_stored_value_debit_receipt(draft.organization_id,draft.app_id,source_key,wallet_amount,effect);
    if public.commit_stored_value_debit_receipt(draft.organization_id,draft.app_id,source_key,wallet_amount,effect)<>'POSTED'
      then raise exception 'activity_award_wallet_pending'; end if;
  end if;
  update public.checkout_items i set discount_amount_minor=l.saving,line_total_minor=i.line_subtotal_minor-l.saving
    from jsonb_to_recordset(plan.lines) l(id uuid,saving bigint) where i.id=l.id and i.checkout_draft_id=draft.id;
  delete from public.checkout_payments where checkout_draft_id=draft.id;
  insert into public.checkout_payments(organization_id,checkout_draft_id,app_id,method,amount_minor)
    select draft.organization_id,draft.id,x->>'id',(x->>'method')::public.payment_method,(x->>'amount')::bigint
    from jsonb_array_elements(tenders) x;
  bundle:=public.settle_checkout_draft(draft.app_id,draft.updated_at);
  select id into strict receipt from public.transactions where checkout_draft_id=draft.id
    and organization_id=draft.organization_id and customer_id=draft.customer_id and status='COMPLETED';
  update public.special_activity_treatment_booking set state='completed',receipt_id=receipt where id=p_checkout;
  if public.special_activity_read_treatment_evidence(p_checkout)->>'state' is distinct from 'completed'
    then raise exception 'activity_award_receipt_not_confirmed'; end if;
  return bundle;
end;
$$;
revoke all on function public.special_activity_post_treatment_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_post_treatment_checkout(uuid) to authenticated;

create function public.special_activity_guard_award_wallet_claim()
returns trigger language plpgsql security definer set search_path='' as $$
declare draft uuid;
begin
  select id into draft from public.checkout_drafts where app_id=new.checkout_app_id
    and organization_id=new.organization_id for update;
  if exists(select from public.special_activity_treatment_booking where draft_id=draft and state in ('planned','completed'))
    then raise exception 'activity_award_checkout_locked'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_award_wallet_claim() from public,anon,authenticated,service_role;
create trigger special_activity_guard_award_wallet_claim before insert or update on public.stored_value_debit_receipts
 for each row execute function public.special_activity_guard_award_wallet_claim();

create function public.special_activity_fence_treatment_draft_items()
returns trigger language plpgsql security definer set search_path='' as $$
declare old_draft uuid;
  new_draft uuid;
begin
  if tg_op<>'INSERT' then old_draft:=old.checkout_draft_id; end if;
  if tg_op<>'DELETE' then new_draft:=new.checkout_draft_id; end if;
  if exists(select from public.special_activity_treatment_booking p where p.draft_id in (old_draft,new_draft)
    and p.state in ('planned','completed')) then raise exception 'activity_award_checkout_locked'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_fence_treatment_draft_items() from public,anon,authenticated,service_role;
create trigger special_activity_fence_treatment_items before insert or update or delete on public.checkout_items
 for each row execute function public.special_activity_fence_treatment_draft_items();
create trigger special_activity_fence_treatment_tenders before insert or update or delete on public.checkout_payments
 for each row execute function public.special_activity_fence_treatment_draft_items();
create trigger special_activity_fence_treatment_discounts before insert or update or delete on public.checkout_discounts
 for each row execute function public.special_activity_fence_treatment_draft_items();

create function public.special_activity_guard_parallel_bag_plan()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform id from public.checkout_drafts where id=new.draft_id for update;
  if exists(select from public.special_activity_treatment_booking where draft_id=new.draft_id and state<>'rejected')
    then raise exception 'activity_award_checkout_locked'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_parallel_bag_plan() from public,anon,authenticated,service_role;
create trigger special_activity_guard_parallel_bag_plan before insert on public.course_bag_booking_settlement_plans
 for each row execute function public.special_activity_guard_parallel_bag_plan();

commit;
