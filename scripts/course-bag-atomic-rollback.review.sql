-- Safety regression for an inactive, unpublished course bag release.
-- Always executed in one explicit transaction and rolled back.
-- This test temporarily enables only the fixture product and qualification
-- in its own uncommitted transaction. No user-visible changes persist.
begin;
do $test$
declare
  o uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  a uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  p uuid := '5f915847-d724-44b9-b07e-06f94b1ef813';
  loc uuid;
  x uuid := gen_random_uuid();
  y uuid := gen_random_uuid();
  req_a uuid := gen_random_uuid();
  req_b uuid := gen_random_uuid();
  receipt_a uuid;
  receipt_b uuid;
  ver integer;
  cfg jsonb;
  items jsonb := jsonb_build_array(jsonb_build_object('productId', '5f915847-d724-44b9-b07e-06f94b1ef813','quantity',1));
begin
  if (select is_active from public.products where id=p) is distinct from false
    or (select configuration->>'checkoutActive' from public.special_activity_qualification_versions where activity_id=a order by version desc limit 1) is distinct from 'false'
    or (select published_design->>'drawEnabled' from public.special_activity_designs where id=a) is distinct from 'false'
    then raise exception 'abort_review_test_as_release_may_be_live';
  end if;
  select id into strict loc from public.locations where organization_id=o and is_active limit 1;
  update public.products set is_active=true where id=p and organization_id=o;
  insert into public.customers(id, organization_id, full_name)
    values(x,o,'rollback-only-A'),(y,o,'rollback-only-B');
  insert into public.member_line_customer_links(organization_id,customer_id,line_subject_hash)
    values(o,x,repeat('e',64)),(o,y,repeat('f',64));
  select configuration into strict cfg from public.special_activity_qualification_versions where activity_id=a and version=2;
  if cfg->'conditions'->0->>'value' is distinct from p::text then raise exception 'wrong_course_bag_rule'; end if;
  cfg := jsonb_set(cfg, '{checkoutActive}', 'true'::jsonb);
  ver := public.special_activity_qualification_save(o,a,2,'temporary-rollback-test',cfg);
  if ver is distinct from 3 then raise exception 'expected_rule_version_3'; end if;
  insert into public.course_bag_release_versions(activity_id,rule_version,terms_version,terms_snapshot,prize_pool_snapshot,capacity)
    values(a,3,'isolated-test-version','test-only; not legally approved',
      (select published_design->'prizePool' from public.special_activity_designs where id=a),1);

  receipt_a := public.settle_standalone_product_checkout(o,loc,x,'rollback-only',req_a,items,'CASH',500);
  if not exists(select 1 from public.course_bag_order_snapshots where transaction_id=receipt_a)
    or not exists(select 1 from public.special_activity_checkout_events where transaction_id=receipt_a and activity_id=a and state='granted' and version=3)
    or not exists(select 1 from public.transaction_payments where transaction_id=receipt_a and amount_minor=500)
    then raise exception 'atomic_receipt_grant_or_snapshot_missing'; end if;
  if public.settle_standalone_product_checkout(o,loc,x,'rollback-only',req_a,items,'CASH',500) is distinct from receipt_a
    then raise exception 'duplicate_checkout_must_return_same_receipt'; end if;
  begin
    perform public.settle_standalone_product_checkout(o,loc,y,'rollback-only',req_b,items,'CASH',500);
    raise exception 'expected_sold_out';
  exception when others then
    if sqlerrm not like '%course_bag_sold_out%' then raise; end if;
  end;
  if exists(select 1 from public.special_activity_checkout_events where activity_id=a and member_id=y::text)
    then raise exception 'rejected_sale_created_a_grant'; end if;

  if public.void_standalone_product_checkout(o,receipt_a,'rollback-only','temporary refund',500) is distinct from receipt_a
    then raise exception 'refund_receipt_mismatch'; end if;
  if not exists(select 1 from public.special_activity_checkout_events where transaction_id=receipt_a and state='revoked')
    then raise exception 'reversal_must_revoke_undrawn_grant'; end if;
  receipt_b := public.settle_standalone_product_checkout(o,loc,y,'rollback-only',req_b,items,'CASH',500);
  if receipt_b = receipt_a or not exists(select 1 from public.course_bag_order_snapshots where transaction_id=receipt_b)
    then raise exception 'capacity_not_returned_after_revocation'; end if;
end;
$test$;
select 'PASS: course bag atomic purchase, grant, snapshot, dedupe, sold-out rollback, refund, capacity reuse; rolled back' as result;
rollback;
