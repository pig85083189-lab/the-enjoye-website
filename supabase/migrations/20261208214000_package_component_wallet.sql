begin;
create function public.package_component_wallet(p_checkout uuid,p_app text,p_source text,p_location text,p_staff text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.package_component_checkouts%rowtype;
  amount bigint;
  booking_member uuid;
  wallet_member uuid;
  effect text:='booking-checkout:'||p_app;
  result jsonb;
begin
  select * into strict c from public.package_component_checkouts where id=p_checkout for update;
  if c.state<>'held' then raise exception 'package_component_not_held'; end if;
  select sum((t->>'amount')::bigint) into amount from jsonb_array_elements(c.tenders) t where t->>'method'='STORED_VALUE';
  if amount is null or amount<=0 or c.organization_id<>'62bd49b6-a4c3-4da1-b53e-4746923685f1' then
    raise exception 'package_component_wallet_scope';
  end if;
  if c.wallet_effect is not null then
    if c.wallet_effect<>effect then raise exception 'package_component_wallet_scope'; end if;
    return jsonb_build_object('effect',effect,'amount',amount);
  end if;
  booking_member:=public.resolve_booking_source_customer(c.organization_id,p_source);
  select w.wallet_customer_id into wallet_member from public.customer_wallet_identities w
    where w.organization_id=c.organization_id and w.booking_customer_id=booking_member and w.status='ACTIVE' for update;
  if wallet_member is distinct from c.customer_id then raise exception 'package_component_wallet_scope'; end if;
  begin
    result:=public.settle_booking_source_checkout('org-the-enjoye',p_source,p_app,p_location,amount,p_staff);
  exception when raise_exception then
    -- Only the authoritative insufficient-balance exception proves that the
    -- debit did not occur. All uncertain results keep the original hold.
    if sqlerrm<>'儲值金餘額不足' or exists(select from public.stored_value_ledger_entries
      where organization_id=c.organization_id and effect_key=effect and type='PAYMENT') then raise; end if;
    update public.package_component_checkouts set state='rejected' where id=p_checkout;
    return jsonb_build_object('state','rejected');
  end;
  if result->>'effectKey' is distinct from effect or not exists(select from public.stored_value_ledger_entries
    where organization_id=c.organization_id and customer_id=wallet_member and effect_key=effect
      and type='PAYMENT' and amount_delta_minor=-amount) then raise exception 'package_component_wallet_pending'; end if;
  update public.package_component_checkouts set wallet_effect=effect where id=p_checkout;
  return jsonb_build_object('effect',effect,'amount',amount);
end;
$$;
revoke all on function public.package_component_wallet(uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.package_component_wallet(uuid,text,text,text,text) to service_role;
commit;
