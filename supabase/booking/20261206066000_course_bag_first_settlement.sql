begin;

create table public.course_bag_booking_settlement_plans (
  checkout_id uuid primary key,
  draft_id uuid not null references public.checkout_drafts(id),
  customer_id uuid not null,
  actor uuid not null,
  draft_version timestamptz not null,
  expected_total bigint not null check(expected_total>0),
  prices jsonb not null check(jsonb_typeof(prices)='object'),
  finance_hold jsonb not null,
  hold_confirmed boolean not null default false,
  hold_rejected_at timestamptz
);
create unique index course_bag_active_settlement_draft on public.course_bag_booking_settlement_plans(draft_id)
  where hold_rejected_at is null;
alter table public.course_bag_booking_settlement_plans enable row level security;
revoke all on public.course_bag_booking_settlement_plans from public,anon,authenticated,service_role;
grant select,insert on public.course_bag_booking_settlement_plans to service_role;
grant update(hold_confirmed) on public.course_bag_booking_settlement_plans to service_role;

-- Serialize enrollment with existing draft writers. A committed plan fences
-- the legacy save, settlement and withdrawal paths until there is a receipt.
create function public.course_bag_validate_prepared_draft()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.checkout_drafts d where d.id=new.draft_id
    and d.organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
    and d.customer_id=new.customer_id and d.updated_at=new.draft_version
    and d.status in ('OPEN','READY') for update;
  if not found then raise exception 'course_bag_draft_changed'; end if;
  return new;
end;
$$;
create trigger course_bag_validate_prepared_draft before insert
  on public.course_bag_booking_settlement_plans for each row
  execute function public.course_bag_validate_prepared_draft();

create function public.course_bag_fence_prepared_draft()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(
    select from public.course_bag_booking_settlement_plans p where p.draft_id=old.id and p.hold_rejected_at is null
    and not exists(select from public.course_bag_booking_evidence_intents e where e.checkout_id=p.checkout_id)
  ) then raise exception 'course_bag_payment_in_progress'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
create trigger course_bag_fence_prepared_draft before update or delete
  on public.checkout_drafts for each row execute function public.course_bag_fence_prepared_draft();
revoke all on function public.course_bag_validate_prepared_draft(),public.course_bag_fence_prepared_draft()
  from public,anon,authenticated,service_role;

create or replace function public.course_bag_find_checkout_enrollment(p_draft uuid)
returns uuid language sql stable security definer set search_path='' as $$
  select coalesce(
    (select checkout_id from public.course_bag_booking_evidence_intents where draft_id=p_draft
      and organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'),
    (select checkout_id from public.course_bag_booking_settlement_plans where draft_id=p_draft and hold_rejected_at is null)
  )
$$;

create function public.course_bag_settle_prepared_checkout(p_checkout uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  plan public.course_bag_booking_settlement_plans%rowtype;
  draft public.checkout_drafts%rowtype;
  payment public.checkout_payments%rowtype;
  items jsonb;
  total bigint;
begin
  select * into strict plan from public.course_bag_booking_settlement_plans
    where checkout_id=p_checkout;
  if auth.uid() is distinct from plan.actor then raise exception 'course_bag_forbidden'; end if;
  select * into strict draft from public.checkout_drafts where id=plan.draft_id for update;
  perform public.assert_commerce_checkout_actor(draft.organization_id,draft.location_id);
  if draft.organization_id<>'f59c48df-68d1-4718-822c-f03e21aa5d9d'
    or draft.customer_id is distinct from plan.customer_id
  then raise exception 'course_bag_forbidden'; end if;

  if exists(select 1 from public.course_bag_booking_evidence_intents where checkout_id=p_checkout) then
    return public.course_bag_read_booking_payment_evidence(p_checkout);
  end if;

  if plan.hold_rejected_at is not null or not plan.hold_confirmed then raise exception 'course_bag_hold_unconfirmed'; end if;
  if draft.status not in ('OPEN','READY') or draft.updated_at is distinct from plan.draft_version
    or draft.currency<>'TWD' or draft.discount_total_minor<>0
    or (draft.package_redemption is not null and draft.package_redemption<>'null'::jsonb)
    or exists(select 1 from public.checkout_discounts where checkout_draft_id=draft.id)
  then raise exception 'course_bag_draft_changed'; end if;
  if (select count(*) from public.checkout_payments where checkout_draft_id=draft.id)<>1
  then raise exception 'course_bag_tender_unsupported'; end if;
  select * into strict payment from public.checkout_payments where checkout_draft_id=draft.id;
  if payment.method::text not in ('CASH','CARD','TRANSFER','OTHER') then
    raise exception 'course_bag_tender_unsupported';
  end if;
  if exists (
    select 1 from public.checkout_items i where i.checkout_draft_id=draft.id
    and (i.organization_id<>draft.organization_id or i.discount_amount_minor<>0 or i.quantity<=0
      or i.line_total_minor<>i.quantity*i.unit_price_minor or i.app_id is null
      or not (i.type='SERVICE' or (i.type='CUSTOM' and coalesce(i.reference_id,'') like 'booking-addon:%')))
  ) or not exists(select 1 from jsonb_each(plan.prices)) or exists(
    select 1 from jsonb_each_text(plan.prices) selected
    where selected.value not in ('1140','1240','1340','1440') or not exists (
      select 1 from public.checkout_items i where i.checkout_draft_id=draft.id
      and i.id::text=selected.key and i.type='SERVICE' and i.quantity=1
      and i.unit_price_minor>=selected.value::bigint)
  ) then raise exception 'course_bag_draft_changed'; end if;

  update public.checkout_items i
    set unit_price_minor=selected.value::bigint,line_subtotal_minor=selected.value::bigint,
      line_total_minor=selected.value::bigint
    from jsonb_each_text(plan.prices) selected
    where i.checkout_draft_id=draft.id and i.id::text=selected.key;
  select sum(i.line_total_minor),jsonb_agg(jsonb_build_object(
    'lineId',i.app_id,'type',i.type::text,'courseId',i.reference_id,
    'quantity',i.quantity,'price',i.unit_price_minor,'total',i.line_total_minor
  ) order by i.app_id)
  into total,items from public.checkout_items i where i.checkout_draft_id=draft.id;
  if total is distinct from plan.expected_total then raise exception 'course_bag_draft_changed'; end if;

  insert into public.course_bag_booking_evidence_intents(checkout_id,draft_id,organization_id,customer_id,expected_total,expected_items,created_at)
    values(p_checkout,draft.id,draft.organization_id,draft.customer_id,total,items,transaction_timestamp());
  update public.checkout_payments set amount_minor=total where id=payment.id;
  perform public.settle_checkout_draft(draft.app_id,draft.updated_at);
  if public.course_bag_read_booking_payment_evidence(p_checkout)->>'state' is distinct from 'confirmed'
    then raise exception 'course_bag_receipt_unconfirmed'; end if;
  return public.course_bag_read_booking_payment_evidence(p_checkout);
end;
$$;
revoke all on function public.course_bag_settle_prepared_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_settle_prepared_checkout(uuid) to authenticated;

-- Only the trusted coordinator may pass a durable finance rejection.
create function public.course_bag_release_rejected_checkout(p_checkout uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare plan public.course_bag_booking_settlement_plans%rowtype;
begin
  select * into plan from public.course_bag_booking_settlement_plans where checkout_id=p_checkout;
  if not found then return false; end if;
  perform 1 from public.checkout_drafts where id=plan.draft_id and status in ('OPEN','READY') for update;
  if not found then return false; end if;
  if exists(select from public.transactions where checkout_draft_id=plan.draft_id)
    or exists(select from public.course_bag_booking_evidence_intents where checkout_id=p_checkout)
  then return false; end if;
  update public.course_bag_booking_settlement_plans
    set hold_rejected_at=coalesce(hold_rejected_at,clock_timestamp())
    where checkout_id=p_checkout and not hold_confirmed;
  return found;
end;
$$;
revoke all on function public.course_bag_release_rejected_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_release_rejected_checkout(uuid) to service_role;
commit;
