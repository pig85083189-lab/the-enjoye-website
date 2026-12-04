-- Catalog stock policy is independent of price, payment and activity eligibility.
alter table public.products
  add column if not exists tracks_inventory boolean not null default true;

-- A manager can record stock without changing the product or any receipt.
-- Serialize on the catalog row so concurrent stocktakes share one balance.
create function public.record_product_stock(
  p_organization_id uuid,
  p_location_id uuid,
  p_product_id uuid,
  p_actor_id text,
  p_operation text,
  p_quantity integer,
  p_reason text,
  p_effect_key text
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_product public.products%rowtype;
  v_prior public.inventory_movements%rowtype;
  v_kind public.inventory_movement_type;
  v_current integer;
  v_delta integer;
begin
  if p_actor_id is null or btrim(p_actor_id) = ''
     or p_reason is null or length(btrim(p_reason)) not between 1 and 500
     or p_effect_key is null or p_effect_key !~ '^[a-zA-Z0-9:_-]{16,170}$'
     or p_operation is null or p_operation not in ('receive', 'stocktake')
     or p_quantity is null or p_quantity not between 0 and 1000000
     or (p_operation = 'receive' and p_quantity = 0) then
    raise exception 'Invalid stock operation' using errcode = '22023';
  end if;

  select * into v_product from public.products
    where id = p_product_id and organization_id = p_organization_id for update;
  if not found or not exists (
    select from public.locations where id = p_location_id
      and organization_id = p_organization_id and is_active
  ) then
    raise exception 'Product or location outside tenant' using errcode = '22023';
  end if;

  select coalesce(sum(quantity_delta), 0)::integer into v_current
    from public.inventory_movements where organization_id = p_organization_id
      and location_id = p_location_id and product_id = p_product_id;

  select * into v_prior from public.inventory_movements
    where organization_id = p_organization_id and effect_key = 'product-stock:' || p_effect_key;
  if found then
    if v_prior.product_id is distinct from p_product_id
       or v_prior.location_id is distinct from p_location_id
       or v_prior.created_by_staff_id is distinct from p_actor_id
       or v_prior.reason is distinct from btrim(p_reason)
       or v_prior.note is distinct from p_operation || ':' || p_quantity::text then
      raise exception 'Stock request key reused with different data' using errcode = '22023';
    end if;
    return v_current;
  end if;

  if not v_product.tracks_inventory then
    raise exception 'Product does not track inventory' using errcode = '22023';
  end if;

  if p_operation = 'receive' then
    v_delta := p_quantity;
    v_kind := 'RECEIVE';
  else
    v_delta := p_quantity - v_current;
    v_kind := 'ADJUSTMENT';
  end if;
  if v_delta = 0 then
    raise exception 'Stocktake unchanged' using errcode = '22023';
  end if;

  insert into public.inventory_movements (
    organization_id, location_id, product_id, type, quantity_delta,
    reason, note, effect_key, created_by_staff_id
  ) values (
    p_organization_id, p_location_id, p_product_id, v_kind, v_delta,
    btrim(p_reason), p_operation || ':' || p_quantity::text,
    'product-stock:' || p_effect_key, p_actor_id
  );
  return v_current + v_delta;
end;
$$;

revoke all on function public.record_product_stock(uuid,uuid,uuid,text,text,integer,text,text)
  from public, anon, authenticated;
grant execute on function public.record_product_stock(uuid,uuid,uuid,text,text,integer,text,text)
  to service_role;
