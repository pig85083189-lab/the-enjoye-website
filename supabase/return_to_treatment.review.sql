begin;
create or replace function public.can_return_checkout_to_treatment(p_checkout_app_id text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.checkout_drafts%rowtype;
begin
 if auth.uid() is null then return false; end if;
 select * into d from public.checkout_drafts where app_id=p_checkout_app_id;
 if not found then return false; end if;
 perform public.assert_commerce_checkout_actor(d.organization_id,d.location_id);
 return coalesce(d.status='OPEN'
 and d.appointment_id is not null and d.treatment_id is not null
 and (d.package_redemption is null or d.package_redemption='null'::jsonb)
 and not exists(select 1 from public.transactions where checkout_draft_id=d.id or (organization_id=d.organization_id and appointment_id=d.appointment_id))
 and not exists(select 1 from public.checkout_payments where checkout_draft_id=d.id)
 and not exists(select 1 from public.stored_value_debit_receipts where organization_id=d.organization_id and checkout_app_id=d.app_id),false);
end;
$$;
revoke all on function public.can_return_checkout_to_treatment(text) from public, anon;
grant execute on function public.can_return_checkout_to_treatment(text) to authenticated;
commit;
