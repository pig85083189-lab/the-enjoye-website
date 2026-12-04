begin;

-- This release accepts product items only through the standalone RPC.
-- Guard after the checkout request table exists and before the UI is deployed.
create or replace function public.guard_product_receipt_line()
returns trigger language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select from public.product_checkout_requests
    where organization_id = new.organization_id and transaction_id = new.transaction_id
  ) then
    raise exception 'Mixed product checkout is disabled' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Authenticate the insert's caller separately. A definer function above can
-- read the private request table, but its current_user is always its owner.
create function public.require_server_product_receipt()
returns trigger language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'Product receipts require server settlement' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger require_server_product_receipt
before insert on public.transaction_items for each row when (new.type = 'PRODUCT')
execute function public.require_server_product_receipt();
revoke all on function public.require_server_product_receipt() from public, anon, authenticated, service_role;

-- Existing transaction and member data is left in place; this migration
-- installs guards only and does not backfill products or receipts.
commit;
