begin;

create table public.activity_course_wallet_lots (
 id uuid primary key references public.special_activity_current_top_up_orders(id),
 organization_id uuid not null references public.organizations(id),
 customer_id uuid not null references public.customers(id),
 account_id uuid not null references public.stored_value_accounts(id),
 credit_entry_id uuid not null unique references public.stored_value_ledger_entries(id),
 receipt_id uuid not null unique references public.transactions(id),
 initial_amount bigint not null check(initial_amount>0),
 remaining bigint not null check(remaining between 0 and initial_amount),
 rate integer not null check(rate between 1 and 99),
 tier text not null,
 created_at timestamptz not null default clock_timestamp()
);
create index activity_course_wallet_lots_account on public.activity_course_wallet_lots(account_id);
create table public.activity_course_wallet_uses (
 id uuid primary key,
 organization_id uuid not null,
 lot_id uuid not null references public.activity_course_wallet_lots(id),
 booking_draft uuid not null,
 booking_customer uuid not null,
 effect text not null,
 request jsonb not null,
 lines jsonb not null,
 amount bigint not null check(amount>0),
 state text not null check(state in ('rejected','debited','completed','reversing','reversed')),
 debit_entry_id uuid unique references public.stored_value_ledger_entries(id),
 booking_receipt uuid unique,
 booking_number text,
 last_checked_at timestamptz,
 created_at timestamptz not null default clock_timestamp()
);
create unique index activity_course_wallet_checkout_active on public.activity_course_wallet_uses(booking_draft) where state<>'rejected';
create index activity_course_wallet_uses_lot on public.activity_course_wallet_uses(lot_id,created_at);
alter table public.activity_course_wallet_lots enable row level security;
alter table public.activity_course_wallet_uses enable row level security;
revoke all on public.activity_course_wallet_lots,public.activity_course_wallet_uses from public,anon,authenticated,service_role;

alter table public.special_activity_current_top_up_orders add column full_principal_approved_by text,
 add column full_principal_approved_at timestamptz;

create function public.activity_course_wallet_rule(o public.special_activity_current_top_up_orders)
returns boolean language sql immutable set search_path='' as $$
 select o.activity_id='d2d3351d-116b-4e9c-983e-6d6a9b1684be'
   and (o.version>=5 or o.full_principal_approved_at is not null)
$$;

-- A lot classifies the existing full-value credit. It never posts a second credit.
create function public.activity_course_wallet_register()
returns trigger language plpgsql security definer set search_path='' as $$
declare entry public.stored_value_ledger_entries%rowtype;
begin
 if new.principal_receipt is null or new.principal_receipt is not distinct from old.principal_receipt
   or not public.activity_course_wallet_rule(new) then return new; end if;
 select * into entry from public.stored_value_ledger_entries
   where organization_id=new.organization_id and customer_id=new.customer_id and transaction_id=new.principal_receipt
     and type='TOP_UP' and amount_delta_minor=new.planned and effect_key='current-top-up-principal:'||new.id;
 if not found or new.principal_due is distinct from new.planned or not exists(
     select from public.transactions where id=new.principal_receipt and organization_id=new.organization_id
       and customer_id=new.customer_id and status='COMPLETED' and total_minor=new.planned and discount_total_minor=0)
 then raise exception 'activity_wallet_full_principal_missing'; end if;
 insert into public.activity_course_wallet_lots(id,organization_id,customer_id,account_id,credit_entry_id,receipt_id,
   initial_amount,remaining,rate,tier)
 values(new.id,new.organization_id,new.customer_id,entry.account_id,entry.id,new.principal_receipt,
   new.planned,new.planned,new.percent_paid,new.tier->>'name');
 return new;
end;
$$;
create trigger activity_course_wallet_register after update of principal_receipt
 on public.special_activity_current_top_up_orders for each row execute function public.activity_course_wallet_register();

-- Every legacy wallet route can spend only the unallocated (general) balance.
-- The selected-lot RPC releases its own allocation immediately before posting
-- the same payment to the official ledger while holding the account lock.
create function public.activity_course_wallet_fence_ledger()
returns trigger language plpgsql security definer set search_path='' as $$
declare total bigint; allocated bigint;
begin
 if new.amount_delta_minor>=0 and new.reverses_entry_id is null then return new; end if;
 perform 1 from public.stored_value_accounts where id=new.account_id for update;
 if not exists(select from public.activity_course_wallet_lots where account_id=new.account_id) then return new; end if;
 if new.reverses_entry_id is not null and (
   exists(select from public.activity_course_wallet_lots where credit_entry_id=new.reverses_entry_id)
   or exists(select from public.activity_course_wallet_uses where debit_entry_id=new.reverses_entry_id and state<>'reversing')
 ) then raise exception '活動儲值金請使用原交易申請沖銷'; end if;
 if new.amount_delta_minor<0 then
   select coalesce(sum(amount_delta_minor),0) into total from public.stored_value_ledger_entries where account_id=new.account_id;
   select coalesce(sum(remaining),0) into allocated from public.activity_course_wallet_lots where account_id=new.account_id;
   if total+new.amount_delta_minor<allocated then raise exception '儲值金餘額不足'; end if;
 end if;
 return new;
end;
$$;
create trigger activity_course_wallet_fence_ledger before insert on public.stored_value_ledger_entries
 for each row execute function public.activity_course_wallet_fence_ledger();

create function public.activity_course_wallet_summary(p_org uuid,p_customer uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 with lots as (select * from public.activity_course_wallet_lots where organization_id=p_org and customer_id=p_customer),
 balance as (select coalesce(sum(amount_delta_minor),0) total from public.stored_value_ledger_entries
   where organization_id=p_org and customer_id=p_customer)
 select jsonb_build_object('total',balance.total,'general',balance.total-coalesce((select sum(remaining) from lots),0),
   'lots',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'initial',l.initial_amount,
     'remaining',l.remaining,'rate',l.rate,'tier',l.tier,'receipt',t.transaction_number,'createdAt',l.created_at,
     'history',(select coalesce(jsonb_agg(x.item order by x.created_at desc),'[]'::jsonb) from
        (select u.created_at,jsonb_build_object('amount',u.amount,'original',u.amount+(select sum((p->>'saving')::bigint) from jsonb_array_elements(u.lines) p),
         'state',u.state,'receipt',u.booking_number,'createdAt',u.created_at) item
         from public.activity_course_wallet_uses u where u.lot_id=l.id and u.state in ('completed','reversed','debited')
         order by u.created_at desc limit 30) x)
    ) order by l.created_at,l.id) from lots l join public.transactions t on t.id=l.receipt_id),'[]'::jsonb))
 from balance
 where public.customer_line_membership_is_current(p_org,p_customer);
$$;

create function public.activity_course_wallet_debit(p_org uuid,p_checkout uuid,p_lot uuid,p_customer uuid,
 p_draft uuid,p_booking_customer uuid,p_lines jsonb,p_total bigint,p_app text,p_source text,p_location text,p_staff text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare lot public.activity_course_wallet_lots%rowtype; prior public.activity_course_wallet_uses%rowtype;
  identity uuid; priced jsonb; total bigint; wallet jsonb; entry uuid;
  key text:='booking-checkout:'||p_app;
  payload jsonb:=jsonb_build_array(p_lot,p_customer,p_draft,p_booking_customer,p_lines,p_total,p_app,p_source,p_location);
begin
 if p_checkout is null or p_draft is null or p_booking_customer is null or p_total is null or p_total<1
   or p_org is distinct from '62bd49b6-a4c3-4da1-b53e-4746923685f1'::uuid
   or not coalesce(public.customer_line_membership_is_current(p_org,p_customer),false)
   or public.assert_booking_source_actor(p_org,p_staff,true) is null
 then raise exception 'activity_wallet_scope'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('activity-course-wallet:'||p_draft,0));
 select * into prior from public.activity_course_wallet_uses where id=p_checkout;
 if found then
   if prior.request is distinct from payload or prior.organization_id<>p_org then raise exception 'activity_wallet_changed'; end if;
   return jsonb_build_object('state',prior.state,'lines',prior.lines,'amount',prior.amount,'effect',prior.effect);
 end if;
 select wallet_customer_id into identity from public.customer_wallet_identities
   where organization_id=p_org and booking_customer_id=public.resolve_booking_source_customer(p_org,p_source)
     and status='ACTIVE' for update;
 if identity is distinct from p_customer then raise exception 'activity_wallet_scope'; end if;
 select * into lot from public.activity_course_wallet_lots where id=p_lot and organization_id=p_org and customer_id=p_customer;
 if not found then raise exception 'activity_wallet_scope'; end if;
 perform 1 from public.stored_value_accounts where id=lot.account_id and organization_id=p_org
   and customer_id=p_customer and status='ACTIVE' and currency='TWD' for update;
 if not found then raise exception 'activity_wallet_scope'; end if;
 select * into strict lot from public.activity_course_wallet_lots where id=p_lot for update;
 if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 100
   or exists(select from jsonb_to_recordset(p_lines) l(id uuid,app text,kind text,reference text,quantity int,unit bigint,regular bigint)
     where id is null or nullif(app,'') is null or nullif(reference,'') is null or kind is distinct from 'SERVICE'
       or quantity is distinct from 1 or not coalesce(unit between 1 and 100000000,false) or regular is distinct from unit)
   or (select count(distinct x->>'id') from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines)
 then raise exception 'activity_wallet_courses_only'; end if;
 select jsonb_agg(jsonb_build_object('id',id,'app',app,'kind',kind,'reference',reference,'quantity',quantity,
      'unit',unit,'regular',regular,'saving',regular-(regular*lot.rate+50)/100) order by id),
   sum((regular*lot.rate+50)/100) into priced,total
  from jsonb_to_recordset(p_lines) l(id uuid,app text,kind text,reference text,quantity int,unit bigint,regular bigint);

 if total is distinct from p_total or lot.remaining<total then
   insert into public.activity_course_wallet_uses(id,organization_id,lot_id,booking_draft,booking_customer,effect,request,lines,amount,state)
      values(p_checkout,p_org,p_lot,p_draft,p_booking_customer,key,payload,priced,p_total,'rejected');
   return jsonb_build_object('state','rejected');
 end if;
 if exists(select from public.stored_value_ledger_entries where organization_id=p_org and effect_key=key)
 then raise exception 'activity_wallet_checkout_exists'; end if;
 update public.activity_course_wallet_lots set remaining=remaining-total where id=p_lot;
 wallet:=public.settle_booking_source_checkout('org-the-enjoye',p_source,p_app,p_location,total,p_staff);
 select id into entry from public.stored_value_ledger_entries where organization_id=p_org and effect_key=key and type='PAYMENT'
   and account_id=lot.account_id and customer_id=p_customer and amount_delta_minor=-total;
 if entry is null or wallet->>'effectKey' is distinct from key then raise exception 'activity_wallet_payment_unconfirmed'; end if;
 insert into public.activity_course_wallet_uses(id,organization_id,lot_id,booking_draft,booking_customer,effect,request,lines,amount,state,debit_entry_id)
   values(p_checkout,p_org,p_lot,p_draft,p_booking_customer,key,payload,priced,total,'debited',entry);
 return jsonb_build_object('state','debited','lines',priced,'amount',total,'effect',key);
end;
$$;

create function public.activity_course_wallet_finish(p_checkout uuid,p_evidence jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare use_row public.activity_course_wallet_uses%rowtype; debit public.stored_value_ledger_entries%rowtype;
 receipt uuid; tender jsonb; next_state text;
begin
 select * into use_row from public.activity_course_wallet_uses where id=p_checkout for update;
 if not found or use_row.state='rejected' then return 'pending'; end if;
 update public.activity_course_wallet_uses set last_checked_at=clock_timestamp() where id=p_checkout;
 if coalesce(p_evidence->>'state','') not in ('completed','voided') then return 'pending'; end if;
 receipt:=(p_evidence->>'receipt')::uuid;
 tender:=jsonb_build_array(jsonb_build_object('id',p_checkout::text||':0','method','STORED_VALUE','amount',use_row.amount));
 if receipt is null or nullif(p_evidence->>'number','') is null or nullif(p_evidence->>'paidAt','') is null
   or (p_evidence->>'draft')::uuid is distinct from use_row.booking_draft
   or (p_evidence->>'customer')::uuid is distinct from use_row.booking_customer
   or p_evidence->'lines' is distinct from use_row.lines or p_evidence->'tenders' is distinct from tender
   or p_evidence->'total' is distinct from to_jsonb(use_row.amount) or
   (use_row.booking_receipt is not null and use_row.booking_receipt<>receipt)
 then raise exception 'activity_wallet_mismatched_evidence'; end if;
 if use_row.state='reversed' then return 'reversed'; end if;
 next_state:='completed';
 if p_evidence->>'state'='voided' then
   select * into strict debit from public.stored_value_ledger_entries where id=use_row.debit_entry_id;
   perform 1 from public.stored_value_accounts where id=debit.account_id for update;
   update public.activity_course_wallet_uses set state='reversing' where id=p_checkout;
   insert into public.stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,
     transaction_id,location_id,effect_key,reason,created_by_staff_id,reverses_entry_id)
   values(debit.organization_id,debit.account_id,debit.customer_id,'REVERSAL',use_row.amount,debit.transaction_id,
     debit.location_id,'activity-course-wallet-void:'||p_checkout,'ACTIVITY_COURSE_WALLET_VOID',debit.created_by_staff_id,debit.id);
   update public.activity_course_wallet_lots set remaining=remaining+use_row.amount where id=use_row.lot_id;
   update public.transactions set status='VOIDED',voided_at=clock_timestamp(),
     voided_by=debit.created_by_staff_id,void_reason='Verified Booking activity wallet reversal'
     where id=debit.transaction_id and organization_id=debit.organization_id and status='COMPLETED';
   next_state:='reversed';
 end if;
 update public.activity_course_wallet_uses set state=next_state,booking_receipt=receipt,booking_number=p_evidence->>'number'
   where id=p_checkout;
 return next_state;
end;
$$;

create function public.activity_course_wallet_recovery_queue()
returns table(checkout_id uuid) language sql stable security definer set search_path='' as $$
 select id from public.activity_course_wallet_uses where state in ('debited','completed')
 order by last_checked_at nulls first,created_at,id limit 40
$$;

revoke all on function public.activity_course_wallet_rule(public.special_activity_current_top_up_orders),
 public.activity_course_wallet_register(),public.activity_course_wallet_fence_ledger(),
 public.activity_course_wallet_summary(uuid,uuid),
 public.activity_course_wallet_debit(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,bigint,text,text,text,text),
 public.activity_course_wallet_finish(uuid,jsonb),public.activity_course_wallet_recovery_queue()
 from public,anon,authenticated,service_role;
grant execute on function public.activity_course_wallet_summary(uuid,uuid),
 public.activity_course_wallet_debit(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,bigint,text,text,text,text),
 public.activity_course_wallet_finish(uuid,jsonb),public.activity_course_wallet_recovery_queue() to service_role;

create or replace function public.special_activity_current_top_up_draw(p_id uuid,p_org uuid,p_member uuid)
returns integer language plpgsql set search_path='' as $$
declare
  o public.special_activity_current_top_up_orders%rowtype;
  selected record; total bigint; ticket bigint; sample bigint; bytes bytea; rate integer;
begin
  select * into o from public.special_activity_current_top_up_orders
    where id=p_id and organization_id=p_org and customer_id=p_member for update;
  if not found or not coalesce(public.customer_line_membership_is_current(p_org,p_member),false)
  then raise exception 'top_up_draw_unavailable'; end if;
  if o.percent_paid is not null then return o.percent_paid; end if;
  if o.state<>'bag_paid' or o.expires_at<=clock_timestamp() then raise exception 'top_up_draw_unavailable'; end if;
  perform 1 from public.special_activity_designs where id=o.pool_id and organization_id=p_org and (status='draft' or (o.tier ? 'poolId' and id=o.activity_id)) for update;
  if not found then raise exception 'top_up_draw_unavailable'; end if;
  perform 1 from public.transactions where id=o.bag_receipt and organization_id=p_org
    and customer_id=p_member and status='COMPLETED' and voided_at is null and total_minor=(o.tier->>'price')::bigint for share;
  if not found then raise exception 'top_up_draw_unavailable'; end if;

  select sum((p.prize->>'weight')::bigint) into total from jsonb_array_elements(o.pool) with ordinality p(prize,slot)
    where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_current_top_up_orders
      where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and prize_slot=p.slot);
  if coalesce(total,0)<=0 then raise exception 'top_up_pool_sold_out'; end if;
  -- Uniform rejection sampling, identical to existing special-activity draws.
  loop
    bytes:=extensions.gen_random_bytes(4);
    sample:=get_byte(bytes,0)::bigint*16777216+get_byte(bytes,1)::bigint*65536+get_byte(bytes,2)::bigint*256+get_byte(bytes,3);
    exit when sample<4294967296::bigint-(4294967296::bigint%total);
  end loop;
  ticket:=sample%total;
  for selected in select p.prize,p.slot from jsonb_array_elements(o.pool) with ordinality p(prize,slot)
     where (p.prize->>'stock')::integer>(select count(*) from public.special_activity_current_top_up_orders
       where pool_id=o.pool_id and tier_pool_id=o.tier_pool_id and prize_slot=p.slot) order by p.slot
  loop
    if ticket<(selected.prize->>'weight')::bigint then
      rate:=100-(selected.prize->'policy'->>'amount')::integer;
      -- Round to the nearest whole TWD, ties upward. Never issue a zero-price top-up.
      update public.special_activity_current_top_up_orders
        set state='drawn',prize_slot=selected.slot,percent_paid=rate,
            principal_due=case when public.activity_course_wallet_rule(o) then o.planned else greatest(1,(o.planned*rate+50)/100) end,drawn_at=clock_timestamp()
        where id=p_id;
      return rate;
    end if;
    ticket:=ticket-(selected.prize->>'weight')::bigint;
  end loop;
  raise exception 'top_up_draw_unavailable';
end;
$$;

create or replace function public.special_activity_current_top_up_settle(
  p_id uuid,p_org uuid,p_actor text,p_method text,p_received bigint
) returns uuid language plpgsql set search_path='' as $$
declare
  o public.special_activity_current_top_up_orders%rowtype; account uuid; receipt uuid;
  saving bigint; received_at timestamptz:=clock_timestamp();
begin
  select * into o from public.special_activity_current_top_up_orders where id=p_id and organization_id=p_org for update;
  if not found or p_method is null or p_method not in ('CASH','CARD','TRANSFER','OTHER')
    or not coalesce(public.is_operational_staff_id(p_actor),false) or p_received is distinct from o.principal_due
  then raise exception 'top_up_principal_payment_invalid'; end if;
  if o.principal_receipt is not null then
    if row(o.principal_method,o.principal_confirmed_by) is distinct from row(p_method,p_actor)
    then raise exception 'top_up_order_changed' using errcode='23505'; end if;
    return o.principal_receipt;
  end if;
  if o.activity_id='d2d3351d-116b-4e9c-983e-6d6a9b1684be' and not public.activity_course_wallet_rule(o)
  then raise exception 'top_up_principal_rule_review'; end if;
  if o.state<>'drawn'
    or not coalesce(public.customer_line_membership_is_current(p_org,o.customer_id),false)
  then raise exception 'top_up_principal_payment_invalid'; end if;
  perform 1 from public.transactions where id=o.bag_receipt and organization_id=p_org
    and customer_id=o.customer_id and status='COMPLETED' and voided_at is null and total_minor=(o.tier->>'price')::bigint for share;
  if not found then raise exception 'top_up_principal_payment_invalid'; end if;

  -- Same wallet lock order as the existing manual top-up.
  perform 1 from public.customers where id=o.customer_id and organization_id=p_org and status='ACTIVE' for update;
  if not found then raise exception 'top_up_wallet_unavailable'; end if;
  if exists(select 1 from public.stored_value_accounts where organization_id=p_org and customer_id=o.customer_id
    and (status<>'ACTIVE' or currency<>'TWD')) then raise exception 'top_up_wallet_unavailable'; end if;
  select id into account from public.stored_value_accounts where organization_id=p_org
    and customer_id=o.customer_id and status='ACTIVE' and currency='TWD' for update;
  if account is null then
    insert into public.stored_value_accounts(organization_id,customer_id,currency,status)
      values(p_org,o.customer_id,'TWD','ACTIVE') returning id into account;
  end if;

  saving:=o.planned-p_received;
  insert into public.transactions(organization_id,location_id,customer_id,app_id,transaction_number,
    status,subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at)
  values(p_org,o.location_id,o.customer_id,'current-top-up:'||p_id,public.next_transaction_number(p_org,received_at),
    'COMPLETED',o.planned,saving,p_received,'TWD',p_actor,received_at) returning id into receipt;
  insert into public.transaction_items(organization_id,transaction_id,type,reference_id,name_snapshot,
    unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor)
  values(p_org,receipt,'STORED_VALUE_TOP_UP',p_id::text,'儲值自由福袋｜本次儲值',o.planned,1,o.planned,saving,p_received);
  insert into public.transaction_payments(organization_id,transaction_id,method,amount_minor,paid_at)
  values(p_org,receipt,p_method::public.payment_method,p_received,received_at);
  if saving>0 then
    insert into public.transaction_discounts(organization_id,transaction_id,type,value,label,reason,amount_applied_minor)
    values(p_org,receipt,'ORDER_FIXED',saving,'儲值自由福袋優惠',p_id::text,saving);
  end if;
  insert into public.stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,
    transaction_id,location_id,reason,effect_key,created_by_staff_id)
  values(p_org,account,o.customer_id,'TOP_UP',p_received,receipt,o.location_id,
    'CURRENT_TOP_UP_BAG_PRINCIPAL','current-top-up-principal:'||p_id,p_actor);
  if saving>0 then
    insert into public.stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,
      transaction_id,location_id,reason,effect_key,created_by_staff_id)
    values(p_org,account,o.customer_id,'ADJUSTMENT',saving,receipt,o.location_id,
      'CURRENT_TOP_UP_BAG_PROMOTION','current-top-up-promotion:'||p_id,p_actor);
  end if;

  update public.special_activity_current_top_up_orders set state='settled',principal_receipt=receipt,
    principal_method=p_method,principal_confirmed_by=p_actor,settled_at=received_at,
    unknown_stage=null,unknown_at=null where id=p_id;
  return receipt;
end;
$$;

create or replace function public.special_activity_top_up_order_response(o public.special_activity_current_top_up_orders)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',o.id,'activityId',o.activity_id,'version',o.version,'tier',o.tier->>'name',
   'courseBenefit',o.activity_id='d2d3351d-116b-4e9c-983e-6d6a9b1684be',
   'needsRuleConfirmation',o.activity_id='d2d3351d-116b-4e9c-983e-6d6a9b1684be' and not public.activity_course_wallet_rule(o),
   'state',o.state,'planned',o.planned,'bagPrice',(o.tier->>'price')::bigint,'tierId',o.tier_pool_id,'rate',o.percent_paid,'principal',o.principal_due,
   'bagReceipt',o.bag_receipt,'principalReceipt',o.principal_receipt,
   'expiresAt',o.expires_at,'unknown',o.unknown_stage,'unknownSince',o.unknown_at,
   'prize',o.pool->(o.prize_slot-1)->>'name')
$$;

create function public.activity_course_wallet_convert_legacy(p_org uuid,p_order uuid,p_actor text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.special_activity_current_top_up_orders%rowtype;
begin
 if p_order is distinct from '37efcf25-231e-4816-aeb4-2bdf29d99064'::uuid
   or not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'activity_wallet_conversion_scope' using errcode='42501'; end if;
 select * into o from public.special_activity_current_top_up_orders where id=p_order and organization_id=p_org for update;
 if not found or o.activity_id<>'d2d3351d-116b-4e9c-983e-6d6a9b1684be' or o.version<>4
   or o.planned<>6600 or o.percent_paid is distinct from 82 or o.prize_slot is distinct from 2
   or o.bag_receipt is distinct from '00e0ebdf-2b4e-4967-ae11-97690437e421'::uuid
 then raise exception 'activity_wallet_conversion_changed'; end if;
 if o.full_principal_approved_at is not null then return public.special_activity_top_up_order_response(o); end if;
 if o.state<>'drawn' or o.unknown_stage is not null or o.principal_receipt is not null
   or o.principal_due is distinct from 5412 then raise exception 'activity_wallet_conversion_requires_review'; end if;
 perform 1 from public.transactions where id=o.bag_receipt and customer_id=o.customer_id and organization_id=p_org
   and status='COMPLETED' and voided_at is null and total_minor=500 for share;
 if not found or exists(select from public.transactions where organization_id=p_org and app_id='current-top-up:'||p_order)
 then raise exception 'activity_wallet_conversion_requires_review'; end if;
 update public.special_activity_current_top_up_orders set principal_due=planned,full_principal_approved_by=p_actor,
   full_principal_approved_at=clock_timestamp() where id=p_order returning * into o;
 return public.special_activity_top_up_order_response(o);
end;
$$;
revoke all on function public.activity_course_wallet_convert_legacy(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.activity_course_wallet_convert_legacy(uuid,uuid,text) to service_role;

-- Preserve the original approved v4 and its orders. Stage the corrected terms
-- as v5 using precisely the same prizes, inventory settings and tier keys.
create function public.activity_course_wallet_publish_terms()
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; cfg jsonb; revision timestamptz; current_version int;
begin
 select * into a from public.special_activity_designs where id='d2d3351d-116b-4e9c-983e-6d6a9b1684be' for update;
 if not found then raise exception 'activity_wallet_activity_missing'; end if;
 select version,configuration into current_version,cfg from public.special_activity_qualification_versions
   where activity_id=a.id order by version desc limit 1;
 if current_version=5 and a.published_design->>'topUpDisplayVersion'='5'
   and md5(cfg::text)='fef01c386c71210cd4fe756f17e4df3d' then return a.published_design; end if;
 if current_version is distinct from 4 or md5(cfg::text) is distinct from 'fef01c386c71210cd4fe756f17e4df3d'
    or exists(select from public.special_activity_current_top_up_releases where activity_id=a.id and enabled)
 then raise exception 'activity_wallet_existing_release_changed'; end if;
 insert into public.special_activity_qualification_versions(activity_id,version,created_by,configuration)
   values(a.id,5,'activity-course-wallet-terms',cfg);
 update public.special_activity_designs set draft=draft||jsonb_build_object(
   'subtitle','全額儲值・抽主課程專屬折扣',
   'rules','A 級儲值 NT$6,600、B 級 NT$10,000、C 級 NT$20,000。各級福袋加購 NT$500，每筆限購一袋。全額支付本金後，該筆活動儲值金才入帳並取得中獎折扣。折扣限後續主課程，直到該筆活動儲值金用完。加購、精油及其他商品不打折。活動批次目前僅支援同一批次全額支付純主課程，折扣不可併用。'),
   updated_at=clock_timestamp() where id=a.id returning updated_at into revision;
 return public.special_activity_publish_top_up_display(a.organization_id,a.id,revision)->'published_design';
end;
$$;
revoke all on function public.activity_course_wallet_publish_terms() from public,anon,authenticated,service_role;
grant execute on function public.activity_course_wallet_publish_terms() to service_role;

commit;
