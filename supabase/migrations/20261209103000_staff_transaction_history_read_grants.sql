begin;

-- The staff transaction history uses explicit columns through the server-only
-- Finance client. Join/filter/order keys are included; refund evidence, request
-- payloads and package entitlements retain their existing privileges.
grant select (receipt_id, stage)
  on table public.package_purchase_refunds to service_role;
grant select (id, organization_id, receipt, booking_draft, lines, state)
  on table public.package_component_checkouts to service_role;
grant select (checkout_id, units)
  on table public.package_component_uses to service_role;

commit;
