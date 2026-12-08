begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- One-time retirement of the two owner-confirmed test package definitions.
-- Keep identifiers, receipts and append-only history for audit and replay.
create schema legacy_package_retirement;
revoke all on schema legacy_package_retirement from public, anon, authenticated, service_role;
create table legacy_package_retirement.backup (
  record_type text not null,
  record_id uuid not null,
  captured_at timestamptz not null default now(),
  snapshot jsonb not null,
  primary key (record_type, record_id)
);
alter table legacy_package_retirement.backup enable row level security;
revoke all on legacy_package_retirement.backup from public, anon, authenticated, service_role;

create temp table retired_plans on commit drop as
select id from public.package_definitions
where organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
  and is_active
  and (id, name) in (('d12039c7-c6d4-4f48-82db-dddc96fff47a'::uuid, '123'),
                     ('4cd450e9-fb6e-4e2a-8024-94536df758a5'::uuid, '美胸套票'))
for update;

create temp table retired_holdings on commit drop as
select cp.* from public.customer_packages cp
join retired_plans d on d.id = cp.package_definition_id
order by cp.id for update of cp;

create temp table old_entries on commit drop as
select e.* from public.package_ledger_entries e
join retired_holdings h on h.id = e.customer_package_id;

create temp table old_receipts on commit drop as
select t.* from public.transactions t
where t.id in (select transaction_id from old_entries)
order by t.id for update;

-- Three receipts have wallet, points or previously queued draws. They remain
-- completed, while their package ledger entries are reversed independently.
create temp table voidable_test_receipts on commit drop as
select t.* from old_receipts t
where t.transaction_number not in ('TX-20261125-0001','TX-20261125-0002','TX-20261129-0001');

do $$
begin
  if (select count(*) from retired_plans) <> 2
     or (select count(*) from retired_holdings) <> 5
     or exists (select 1 from retired_holdings
       where organization_id <> '62bd49b6-a4c3-4da1-b53e-4746923685f1' or status <> 'ACTIVE'
          or session_count_snapshot <> 10
          or customer_id not in ('c4c2b2b1-84bb-4730-9533-23189c34e394','a6cd6d96-8c47-47c3-9229-bc1deb985559'))
     or (select count(*) from old_entries where type='PURCHASE' and session_delta=10) <> 5
     or (select count(*) from old_entries where type='REDEMPTION' and session_delta=-1) <> 8
     or (select count(*) from old_entries) <> 13
     or (select count(*) from old_receipts) <> 13
     or (select count(*) from voidable_test_receipts) <> 10
     or exists (select 1 from old_entries e join retired_holdings h on h.id=e.customer_package_id
       join old_receipts t on t.id=e.transaction_id
       where e.customer_id is distinct from h.customer_id or t.customer_id is distinct from h.customer_id
          or t.organization_id <> h.organization_id or e.organization_id <> h.organization_id
          or t.status <> 'COMPLETED'
          or (e.type='PURCHASE' and h.purchase_transaction_id is distinct from t.id))
     or exists (select 1 from retired_holdings h
       where (select count(*) from old_entries e where e.customer_package_id=h.id and e.type='PURCHASE') <> 1)
  then raise exception 'legacy_test_package_scope_changed'; end if;

  if exists (
    select 1 from voidable_test_receipts t join old_entries e on e.transaction_id=t.id
    where t.appointment_id is not null or t.treatment_id is not null or t.checkout_draft_id is null
       or (select count(*) from public.transaction_items i where i.transaction_id=t.id) <> 1
       or exists (select 1 from public.transaction_items i where i.transaction_id=t.id
          and i.type::text <> case when e.type='PURCHASE' then 'PACKAGE_PURCHASE' else 'SERVICE' end)
       or (e.type='PURCHASE' and (t.total_minor<>10000 or
          (select count(*) from public.transaction_payments p where p.transaction_id=t.id) <> 1 or
          not exists(select 1 from public.transaction_payments p where p.transaction_id=t.id and p.method='CASH' and p.amount_minor=t.total_minor)))
       or (e.type='REDEMPTION' and (t.total_minor<>0 or exists(select 1 from public.transaction_payments p where p.transaction_id=t.id)))
       or exists(select 1 from public.package_ledger_entries x where x.transaction_id=t.id and x.id<>e.id)
       or exists(select 1 from public.stored_value_ledger_entries x where x.transaction_id=t.id)
       or exists(select 1 from public.inventory_movements x where x.transaction_id=t.id)
       or exists(select 1 from public.member_points_outbox x where x.transaction_id=t.id)
       or exists(select 1 from public.lucky_draw_finance_outbox x where x.transaction_id=t.id)
       or exists(select 1 from public.special_activity_award_uses x where x.transaction_id=t.id)
       or exists(select 1 from public.course_bag_order_snapshots x where x.transaction_id=t.id)
  ) then raise exception 'legacy_test_receipt_has_unexpected_effects'; end if;
end $$;

insert into legacy_package_retirement.backup (record_type,record_id,snapshot)
select 'definition', d.id, to_jsonb(d) from public.package_definitions d join retired_plans r using(id)
union all select 'holding', h.id, to_jsonb(h) from retired_holdings h
union all select 'package_ledger', e.id, to_jsonb(e) from old_entries e
union all select 'receipt', t.id, to_jsonb(t) from old_receipts t
union all select 'item', i.id, to_jsonb(i) from public.transaction_items i join old_receipts t on t.id=i.transaction_id
union all select 'payment', p.id, to_jsonb(p) from public.transaction_payments p join old_receipts t on t.id=p.transaction_id
union all select 'discount', p.id, to_jsonb(p) from public.transaction_discounts p join old_receipts t on t.id=p.transaction_id
union all select 'checkout', d.id, to_jsonb(d) from public.checkout_drafts d where d.id in (select checkout_draft_id from old_receipts)
union all select 'booking_link', b.transaction_id, to_jsonb(b) from public.package_redemption_booking_links b join old_receipts t on t.id=b.transaction_id;

insert into public.package_ledger_entries(
  organization_id, customer_package_id, customer_id, app_id, type, session_delta,
  service_id, appointment_id, treatment_id, transaction_id, location_id, reason,
  effect_key, reverses_entry_id, created_by_staff_id
)
select e.organization_id,e.customer_package_id,e.customer_id,
  'pled-'||replace(gen_random_uuid()::text,'-',''),'REVERSAL',-e.session_delta,
  e.service_id,e.appointment_id,e.treatment_id,e.transaction_id,e.location_id,
  '主管確認：舊測試套票帳本沖銷','retire-legacy-test-package:'||e.id,e.id,'staff-legacy-package-retirement'
from old_entries e;

update public.customer_packages h set status='VOIDED' from retired_holdings x where h.id=x.id;
update public.package_definitions d set is_active=false from retired_plans p where d.id=p.id;
update public.transactions t
set status='VOIDED', voided_at=now(), voided_by='staff-legacy-package-retirement', void_reason='主管確認：舊測試套票交易作廢，未發起實際退款'
from voidable_test_receipts r where t.id=r.id;
update public.checkout_drafts d set status='VOIDED', updated_at=now()
where d.status='COMPLETED' and d.id in (select checkout_draft_id from voidable_test_receipts);

do $$
begin
  if exists (select 1 from retired_holdings x join public.package_ledger_balances b on b.customer_package_id=x.id
    where b.ledger_balance<>0)
    or exists(select 1 from old_receipts before join public.transactions after using(id)
      where not exists(select 1 from voidable_test_receipts v where v.id=before.id)
        and to_jsonb(before) is distinct from to_jsonb(after))
  then raise exception 'legacy_test_package_retirement_inconsistent'; end if;
end $$;
commit;
