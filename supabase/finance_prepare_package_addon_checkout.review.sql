begin;
create or replace function public.finance_prepare_package_addon_checkout(p_actor_auth_user_id uuid,p_checkout_app_id text,p_organization_app_id text,p_location_app_id text,p_finance_customer_id uuid,p_customer_package_id uuid,p_service_id uuid,p_addons jsonb,p_payments jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.checkout_drafts; a record; p record; total bigint; paid bigint; prepared jsonb;
begin
if coalesce(nullif(current_setting('request.jwt.claim.role',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') is distinct from 'service_role' then raise exception 'service role required'; end if;
if jsonb_typeof(p_addons) is distinct from 'array' or jsonb_typeof(p_payments) is distinct from 'array' then raise exception 'invalid input'; end if;
if jsonb_array_length(p_addons) not between 1 and 20 or jsonb_array_length(p_payments) not between 1 and 10 then raise exception 'invalid count'; end if;
if exists(select 1 from jsonb_to_recordset(p_addons) x(id uuid,name text,price bigint) where id is null or name is null or length(name) not between 1 and 120 or price is null or price not between 0 and 1000000) or (select count(distinct x.id) from jsonb_to_recordset(p_addons) x(id uuid))<>jsonb_array_length(p_addons) then raise exception 'invalid addons'; end if;
if exists(select 1 from jsonb_to_recordset(p_payments) x(method text,amount bigint) where method is null or method not in ('CASH','CARD','TRANSFER','STORED_VALUE') or amount is null or amount<=0) then raise exception 'invalid payments'; end if;
select sum(x.price) into total from jsonb_to_recordset(p_addons) x(price bigint);
select sum(x.amount) into paid from jsonb_to_recordset(p_payments) x(amount bigint);
if total<=0 or paid is distinct from total then raise exception 'payment mismatch'; end if;
perform pg_advisory_xact_lock(hashtextextended('package-addon-prepare:'||p_checkout_app_id,0));
-- Repeated requests must not mutate a prepared paid draft. Reject rather than
-- silently accepting a changed cart or tender set.
if exists(select 1 from public.checkout_drafts where app_id=p_checkout_app_id and total_minor>0) then
  raise exception 'ADDON_CHECKOUT_ALREADY_PREPARED';
end if;
prepared:=public.finance_prepare_package_redemption_checkout(p_actor_auth_user_id,p_checkout_app_id,p_organization_app_id,p_location_app_id,p_finance_customer_id,p_customer_package_id,p_service_id);
select * into strict d from public.checkout_drafts where app_id=p_checkout_app_id for update;
for a in select * from jsonb_to_recordset(p_addons) x(id uuid,name text,price bigint) loop
insert into public.checkout_items(organization_id,checkout_draft_id,app_id,type,reference_id,name_snapshot,unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order) values(d.organization_id,d.id,'cli-'||gen_random_uuid()::text,'CUSTOM','booking-addon:'||a.id::text,a.name,a.price,1,a.price,0,a.price,1);
end loop;
for p in select * from jsonb_to_recordset(p_payments) x(method text,amount bigint) loop
insert into public.checkout_payments(organization_id,checkout_draft_id,app_id,method,amount_minor) values(d.organization_id,d.id,'pay-'||gen_random_uuid()::text,p.method::public.payment_method,p.amount);
end loop;
update public.checkout_drafts set subtotal_minor=total,total_minor=total,updated_at=clock_timestamp() where id=d.id returning * into d;
return jsonb_build_object('checkoutAppId',d.app_id,'expectedUpdatedAt',d.updated_at,'status',d.status);
end $$;
revoke all on function public.finance_prepare_package_addon_checkout(uuid,text,text,text,uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.finance_prepare_package_addon_checkout(uuid,text,text,text,uuid,uuid,uuid,jsonb,jsonb) to service_role;
commit;