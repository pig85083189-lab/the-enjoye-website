begin;

create table public.course_bag_units (
  transaction_id uuid not null references public.course_bag_order_snapshots(transaction_id),
  position integer not null check (position between 1 and 100),
  customer_id uuid not null references public.customers(id),
  draw_deadline timestamptz not null,
  refunded_at timestamptz,
  drawn_at timestamptz,
  prize_id uuid references public.special_activity_prize_inventory(id),
  prize_name text,
  draw_request uuid unique,
  redeemed_at timestamptz,
  redeemed_by text,
  primary key (transaction_id, position),
  check ((drawn_at is null and prize_id is null and prize_name is null and draw_request is null)
      or (drawn_at is not null and prize_id is not null and prize_name is not null and draw_request is not null)),
  check (refunded_at is null or drawn_at is null),
  check ((redeemed_at is null and redeemed_by is null) or (redeemed_at is not null and redeemed_by is not null and drawn_at is not null))
);
alter table public.course_bag_units enable row level security;
revoke all on public.course_bag_units from public, anon, authenticated, service_role;

create function public.course_bag_record_paid_units(p_transaction uuid, p_release uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  product constant uuid := '5f915847-d724-44b9-b07e-06f94b1ef813';
  org constant uuid := '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  receipt public.transactions%rowtype;
  release public.course_bag_release_versions%rowtype;
  quantity integer;
  prior uuid;
  held bigint;
  remaining bigint;
begin
  perform 1 from public.special_activity_designs
    where id=activity and organization_id=org and status='published' for update;
  if not found then raise exception 'course_bag_release_unavailable'; end if;
  select release_id into prior from public.course_bag_order_snapshots where transaction_id=p_transaction;
  if found then
    if prior <> p_release then raise exception 'course_bag_order_version_conflict'; end if;
    select count(*) into quantity from public.course_bag_units where transaction_id=p_transaction;
    if quantity=0 then raise exception 'course_bag_legacy_order_requires_review'; end if;
    return quantity;
  end if;
  select * into release from public.course_bag_release_versions where id=p_release and activity_id=activity;
  if not found then raise exception 'course_bag_release_unavailable'; end if;
  select * into receipt from public.transactions where id=p_transaction
    and organization_id=org and status='COMPLETED' and voided_at is null and currency='TWD'
    and completed_at<=clock_timestamp();
  if not found then raise exception 'course_bag_invalid_receipt'; end if;
  select sum(i.quantity) into quantity from public.transaction_items i
    where i.transaction_id=p_transaction and i.organization_id=org and i.type='PRODUCT'
      and i.reference_id::text=product::text and i.unit_price_minor=500 and i.line_total_minor=500*i.quantity;
  if quantity is null or quantity not between 1 and 100 or receipt.total_minor<>quantity*500
    or exists (select from public.transaction_items i where i.transaction_id=p_transaction and
      (i.organization_id,i.type::text,i.reference_id::text,i.unit_price_minor,i.line_total_minor)
      is distinct from (org,'PRODUCT'::text,product::text,500::bigint,500::bigint*i.quantity))
  then raise exception 'course_bag_invalid_receipt'; end if;
  if not exists (
    select from public.customers c join public.member_line_customer_links l
      on l.organization_id=c.organization_id and l.customer_id=c.id
    where c.id=receipt.customer_id and c.organization_id=org and c.status='ACTIVE'
      and l.verified_at is not null and l.line_subject_hash ~ '^[0-9a-f]{64}$'
      and (select count(*) from public.member_line_customer_links k where k.organization_id=org and k.customer_id=c.id)=1
      and (select count(*) from public.member_line_customer_links k where k.organization_id=org and k.line_subject_hash=l.line_subject_hash)=1
      and not exists(select from public.line_customer_bindings b where b.organization_id='org-the-enjoye'
        and (b.line_user_id_hash=l.line_subject_hash or b.customer_uuid=c.id)
        and (b.unbound_at is not null or b.blocked_at is not null or b.status in ('blocked','unbound')
          or b.customer_uuid is distinct from c.id or b.line_user_id_hash is distinct from l.line_subject_hash))
  ) then raise exception 'course_bag_identity_unverified'; end if;
  -- Legacy orders have no unit lineage. Avoid double allocation until reviewed.
  if exists(select from public.course_bag_order_snapshots s
    join public.course_bag_release_versions r on r.id=s.release_id
    where r.activity_id=activity and not exists(select from public.course_bag_units u where u.transaction_id=s.transaction_id))
  then raise exception 'course_bag_legacy_order_requires_review'; end if;
  select count(*) into held from public.course_bag_units u where u.refunded_at is null;
  select coalesce(sum(p.remaining),0) into remaining from public.special_activity_prize_inventory p where p.activity_id=activity;
  if held+quantity>release.capacity or (select count(*) from public.course_bag_units u
      where u.refunded_at is null and u.drawn_at is null)+quantity>remaining
  then raise exception 'course_bag_sold_out'; end if;
  insert into public.course_bag_order_snapshots(transaction_id,release_id) values(p_transaction,p_release);
  insert into public.course_bag_units(transaction_id,position,customer_id,draw_deadline)
    select p_transaction,n,receipt.customer_id,receipt.completed_at+interval '720 hours'
    from generate_series(1,quantity) n;
  return quantity;
end;
$$;

-- Only an already voided whole receipt can be reconciled here. A partial
-- monetary refund needs its own trusted payment evidence before release.
create function public.course_bag_revoke_voided_units(p_transaction uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  perform 1 from public.special_activity_designs
    where id='1f394965-143c-4c0d-a24c-74ba09ecd90b' for update;
  if not exists(select from public.transactions where id=p_transaction
    and status='VOIDED' and voided_at is not null) then raise exception 'course_bag_refund_unconfirmed'; end if;
  update public.course_bag_units set refunded_at=clock_timestamp()
    where transaction_id=p_transaction and refunded_at is null and drawn_at is null;
  get diagnostics changed = row_count;
  return changed;
end;
$$;

-- Exactly one award is recorded against the selected bag. Award validity is
-- independent of the deadline to draw. The release stores weights by prize ID.
create function public.course_bag_draw_unit(
  p_transaction uuid, p_position integer, p_customer uuid, p_request uuid
)
returns public.course_bag_units language plpgsql security definer set search_path = '' as $$
declare
  activity constant uuid := '1f394965-143c-4c0d-a24c-74ba09ecd90b';
  unit public.course_bag_units%rowtype;
  pool jsonb;
  total bigint;
  ticket bigint;
  sample bigint;
  entropy bytea;
  prize record;
begin
  if p_request is null or p_customer is null then raise exception 'course_bag_invalid_request'; end if;
  perform 1 from public.special_activity_designs
    where id=activity and status='published' and published_design->>'drawEnabled'='true' for update;
  if not found then raise exception 'course_bag_draw_disabled'; end if;
  select * into unit from public.course_bag_units where transaction_id=p_transaction
    and position=p_position and customer_id=p_customer for update;
  if not found then raise exception 'course_bag_not_found'; end if;
  if unit.draw_request=p_request then return unit; end if;
  if unit.drawn_at is not null then raise exception 'course_bag_already_drawn'; end if;
  if unit.refunded_at is not null or unit.draw_deadline<=clock_timestamp()
    or not exists(select from public.transactions where id=p_transaction and status='COMPLETED' and voided_at is null)
  then raise exception 'course_bag_ineligible'; end if;
  select r.prize_pool_snapshot into strict pool from public.course_bag_order_snapshots s
    join public.course_bag_release_versions r on r.id=s.release_id
    where s.transaction_id=p_transaction and r.activity_id=activity;
  perform 1 from public.special_activity_prize_inventory where activity_id=activity order by id for update;
  select coalesce(sum((pool_item->>'weight')::bigint),0) into total
    from public.special_activity_prize_inventory p
    join jsonb_array_elements(pool) pool_item on pool_item->>'id'=p.id::text
    where p.activity_id=activity and p.remaining>0 and (pool_item->>'weight')::bigint>0;
  if total=0 or total>4294967296 then raise exception 'course_bag_pool_unavailable'; end if;
  loop
    entropy:=extensions.gen_random_bytes(4);
    sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536
          +get_byte(entropy,2)::bigint*256+get_byte(entropy,3)::bigint;
    exit when sample<4294967296-(4294967296%total);
  end loop;
  ticket:=sample%total;
  for prize in select p.id,p.name,(pool_item->>'weight')::bigint weight
    from public.special_activity_prize_inventory p
    join jsonb_array_elements(pool) pool_item on pool_item->>'id'=p.id::text
    where p.activity_id=activity and p.remaining>0 and (pool_item->>'weight')::bigint>0
    order by p.id loop
    if ticket<prize.weight then
      update public.special_activity_prize_inventory set remaining=remaining-1 where id=prize.id;
      update public.course_bag_units set prize_id=prize.id,prize_name=prize.name,
        draw_request=p_request,drawn_at=clock_timestamp()
        where transaction_id=p_transaction and position=p_position returning * into unit;
      return unit;
    end if;
    ticket:=ticket-prize.weight;
  end loop;
  raise exception 'course_bag_pool_unavailable';
end;
$$;

create function public.course_bag_redeem_unit(
  p_transaction uuid, p_position integer, p_customer uuid, p_staff text
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if nullif(btrim(p_staff),'') is null then raise exception 'course_bag_invalid_request'; end if;
  update public.course_bag_units u set redeemed_at=clock_timestamp(),redeemed_by=p_staff
    where u.transaction_id=p_transaction and u.position=p_position and u.customer_id=p_customer
    and u.redeemed_at is null and u.drawn_at is not null
    and exists(select from public.transactions t where t.id=p_transaction and t.status='COMPLETED' and t.voided_at is null);
  return found;
end;
$$;

revoke all on function public.course_bag_record_paid_units(uuid,uuid),
  public.course_bag_revoke_voided_units(uuid), public.course_bag_draw_unit(uuid,integer,uuid,uuid),
  public.course_bag_redeem_unit(uuid,integer,uuid,text) from public, anon, authenticated, service_role;
commit;
