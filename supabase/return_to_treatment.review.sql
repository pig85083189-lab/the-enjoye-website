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
-- Review only: do not install until cross-database payment fencing is verified.
create or replace function public.return_checkout_to_treatment(p_checkout_app_id text,p_expected_updated_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $
declare d public.checkout_drafts%rowtype; a public.appointments%rowtype; t public.treatments%rowtype; actor text;
begin
 if auth.uid() is null then raise exception 'NOT_AUTHORIZED'; end if;
 select * into d from public.checkout_drafts where app_id=p_checkout_app_id;
 if not found then raise exception 'CHECKOUT_NOT_FOUND'; end if;
 select * into a from public.appointments where id=d.appointment_id and organization_id=d.organization_id for update;
 if not found then raise exception 'APPOINTMENT_NOT_FOUND'; end if;
 select * into d from public.checkout_drafts where app_id=p_checkout_app_id and appointment_id=a.id for update;
 if not found then raise exception 'CHECKOUT_NOT_FOUND'; end if;
 actor:=public.assert_commerce_checkout_actor(d.organization_id,d.location_id);
 if p_expected_updated_at is null or d.updated_at is distinct from p_expected_updated_at or public.can_return_checkout_to_treatment(p_checkout_app_id) is distinct from true then raise exception 'CHECKOUT_LOCKED'; end if;
 select * into t from public.treatments where id=d.treatment_id and appointment_id=a.id and organization_id=d.organization_id for update;
 if not found or t.status<>'COMPLETED' or a.status<>'COMPLETED' then raise exception 'TREATMENT_LOCKED'; end if;
 -- Fail closed until all finance entry points share a verified fence.
 if current_setting('app.return_checkout_finance_fence_verified',true) is distinct from 'on' then raise exception 'FINANCE_FENCE_REQUIRED'; end if;
 update public.checkout_drafts set status='VOIDED',updated_at=clock_timestamp() where id=d.id;
 update public.treatments set status='DRAFT',completed_at=null,updated_at=clock_timestamp(),updated_by=actor where id=t.id;
 update public.appointments set status='IN_SERVICE',updated_at=clock_timestamp(),updated_by=actor where id=a.id;
 return jsonb_build_object('appointmentId',a.app_id,'treatmentId',t.app_id);
end;
$;
revoke all on function public.return_checkout_to_treatment(text,timestamptz) from public,anon,authenticated;
commit;
