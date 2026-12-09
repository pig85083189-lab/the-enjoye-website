-- Keep activity funds tied to the same validated wallet as the posted ledger debit.
create or replace function public.activity_course_wallet_debit(p_org uuid,p_checkout uuid,p_lot uuid,p_customer uuid,
 p_draft uuid,p_booking_customer uuid,p_lines jsonb,p_total bigint,p_app text,p_source text,p_location text,p_staff text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare lot public.activity_course_wallet_lots%rowtype; prior public.activity_course_wallet_uses%rowtype;
  source_customer uuid; identity uuid; priced jsonb; total bigint; wallet jsonb; entry uuid;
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
 source_customer:=public.resolve_booking_source_customer(p_org,p_source);
 select wallet_customer_id into identity from public.customer_wallet_identities
   where organization_id=p_org and booking_customer_id=source_customer and status='ACTIVE' for update;
 -- Direct LINE members have no legacy wallet identity row. Use the same
 -- registered source as normal settlement, which verifies ownership again.
 if identity is null and source_customer=p_customer and exists(
   select 1 from public.booking_source_customer_links l
    where l.organization_id=p_org and l.source_customer_key=btrim(p_source)
      and l.finance_booking_customer_id=p_customer and l.status='ACTIVE'
      and l.evidence_kind='LINE_VERIFIED_SESSION' and l.revoked_at is null
 ) then identity:=source_customer; end if;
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
