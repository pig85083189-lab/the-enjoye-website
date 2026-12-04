begin;

-- Settled receipt lines are the source of truth. The snapshot keeps retries and
-- refunds independent of later catalog changes, including inventory policy.
create table public.product_receipt_stock_policy (
  transaction_item_id uuid primary key references public.transaction_items(id),
  organization_id uuid not null references public.organizations(id),
  product_id uuid not null references public.products(id),
  tracks_inventory boolean not null
);
alter table public.product_receipt_stock_policy enable row level security;
revoke all on public.product_receipt_stock_policy from public, anon, authenticated, service_role;

-- Direct client inserts cannot create a product purchase or grant stock effects.
create function public.guard_product_receipt_line()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'Product receipts require server settlement' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_product_receipt_line
before insert on public.transaction_items for each row when (new.type = 'PRODUCT')
execute function public.guard_product_receipt_line();

create function public.apply_product_receipt_stock()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  receipt public.transactions%rowtype;
  line record;
  available bigint;
begin
  if exists (
    select from public.product_receipt_stock_policy where transaction_item_id = new.id
  ) then return null; end if;

  select * into receipt from public.transactions
    where id = new.transaction_id and organization_id = new.organization_id for update;
  if not found or receipt.status <> 'COMPLETED' or receipt.voided_at is not null then
    raise exception 'Product receipt is not settled' using errcode = '23514';
  end if;

  -- Use the same catalog lock as manual stock changes. Ordered locking also
  -- prevents opposite cart order from reversing the lock acquisition order.
  perform p.id from public.products p
    join public.transaction_items i on i.reference_id = p.id::text
      and i.organization_id = p.organization_id
    where i.transaction_id = receipt.id and i.type = 'PRODUCT'
    order by p.id for update of p;

  for line in
    select i.id, i.quantity, i.unit_price_minor, p.id as product_id,
           p.tracks_inventory, p.is_active, p.price_minor, p.currency
      from public.transaction_items i
      left join public.products p on p.id::text = i.reference_id
        and p.organization_id = receipt.organization_id
      left join public.product_receipt_stock_policy snapshot on snapshot.transaction_item_id = i.id
      where i.transaction_id = receipt.id and i.type = 'PRODUCT' and snapshot.transaction_item_id is null
      order by p.id, i.id
  loop
    if line.product_id is null or not line.is_active or line.currency <> receipt.currency
       or line.quantity <= 0 or line.unit_price_minor <> line.price_minor then
      raise exception 'Product unavailable or its price changed' using errcode = '23514';
    end if;

    if line.tracks_inventory then
      select coalesce(sum(quantity_delta), 0) into available
        from public.inventory_movements
        where organization_id = receipt.organization_id and location_id = receipt.location_id
          and product_id = line.product_id;
      if available < line.quantity then
        raise exception 'Insufficient product stock' using errcode = '23514';
      end if;
      insert into public.inventory_movements(
        organization_id, location_id, product_id, type, quantity_delta,
        transaction_id, transaction_item_id, effect_key, created_by_staff_id
      ) values (
        receipt.organization_id, receipt.location_id, line.product_id, 'SALE', -line.quantity,
        receipt.id, line.id, 'product-receipt:' || line.id, receipt.created_by_staff_id
      );
    end if;
    insert into public.product_receipt_stock_policy values (
      line.id, receipt.organization_id, line.product_id, line.tracks_inventory
    );
  end loop;
  return null;
end;
$$;

create constraint trigger apply_product_receipt_stock
after insert on public.transaction_items deferrable initially deferred
for each row when (new.type = 'PRODUCT')
execute function public.apply_product_receipt_stock();

create function public.restore_voided_product_receipt_stock()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select from public.product_receipt_stock_policy s
      join public.transaction_items i on i.id = s.transaction_item_id
      where i.transaction_id = new.id and s.organization_id = new.organization_id
  ) then return null; end if;

  if new.voided_at is null or nullif(btrim(new.voided_by), '') is null
    or nullif(btrim(new.void_reason), '') is null then
    raise exception 'Product reversal requires an audited void' using errcode = '23514';
  end if;

  perform p.id from public.products p join public.inventory_movements m on m.product_id = p.id
    where m.transaction_id = new.id and m.organization_id = new.organization_id and m.type = 'SALE'
    order by p.id for update of p;

  insert into public.inventory_movements(
    organization_id, location_id, product_id, type, quantity_delta,
    transaction_id, transaction_item_id, reverses_movement_id, effect_key, reason, created_by_staff_id
  )
  select m.organization_id, m.location_id, m.product_id, 'REVERSAL', -m.quantity_delta,
    new.id, m.transaction_item_id, m.id, 'product-reversal:' || m.id, new.void_reason, new.voided_by
    from public.inventory_movements m
    join public.product_receipt_stock_policy s on s.transaction_item_id = m.transaction_item_id
      and s.organization_id = m.organization_id and s.tracks_inventory
    where m.transaction_id = new.id and m.organization_id = new.organization_id and m.type = 'SALE'
    on conflict (organization_id, effect_key) where effect_key is not null do nothing;
  return null;
end;
$$;

create trigger restore_voided_product_receipt_stock
after update of status on public.transactions
for each row when (old.status = 'COMPLETED' and new.status = 'VOIDED')
execute function public.restore_voided_product_receipt_stock();

revoke all on function public.guard_product_receipt_line(), public.apply_product_receipt_stock(),
  public.restore_voided_product_receipt_stock()
  from public, anon, authenticated, service_role;

commit;
