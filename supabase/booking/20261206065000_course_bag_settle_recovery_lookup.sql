begin;

-- Keep the enrollment lookup server-only. The caller must authorize the
-- checkout draft with the staff-scoped client before using this lookup.
create function public.course_bag_find_checkout_enrollment(p_draft uuid)
returns uuid language sql stable security definer set search_path='' as $$
  select checkout_id from public.course_bag_booking_evidence_intents
  where draft_id=p_draft
    and organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
$$;
revoke all on function public.course_bag_find_checkout_enrollment(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_find_checkout_enrollment(uuid)
  to service_role;
-- Return a completed bundle without invoking the settlement procedure again.
create function public.course_bag_read_recovered_checkout(p_checkout uuid, p_receipt uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select public.commerce_checkout_bundle(d)
  from public.course_bag_booking_evidence_intents i
  join public.checkout_drafts d on d.id=i.draft_id
    and d.organization_id=i.organization_id and d.customer_id=i.customer_id
  where i.checkout_id=p_checkout and d.status='COMPLETED'
    and public.course_bag_read_booking_payment_evidence(p_checkout)->>'receiptId'=p_receipt::text
$$;
revoke all on function public.course_bag_read_recovered_checkout(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_read_recovered_checkout(uuid,uuid) to service_role;
commit;
