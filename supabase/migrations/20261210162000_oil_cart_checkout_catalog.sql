begin;
create function public.special_activity_oil_cart_options(p_org uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'title',a.title,
   'eligibleProducts',v.configuration->'oilBag'->'eligibleProducts')),'[]'::jsonb)
 from public.special_activity_oil_cart_releases v
 join public.special_activity_free_bag_releases r using(organization_id,activity_id,version)
 join public.special_activity_designs a on a.id=v.activity_id and a.organization_id=v.organization_id
 where v.organization_id=p_org and r.kind='oil' and r.enabled and a.status='published'
   and a.qualification_activated_at is null;
$$;
revoke all on function public.special_activity_oil_cart_options(uuid) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_oil_cart_options(uuid) to service_role;

create function public.special_activity_oil_cart_guard_legacy_sale()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.special_activity_oil_cart_releases v
    where v.organization_id=new.organization_id and v.activity_id=new.activity_id and v.version=new.version)
    and not exists(select from public.special_activity_oil_cart_intents i
      where i.organization_id=new.organization_id and i.request_id=new.request_id and i.activity_id=new.activity_id
      and i.version=new.version and i.member_id=new.customer_id and new.quantity=1 and new.configuration->'oilCart'='true'::jsonb)
 then raise exception 'oil_cart_requires_staged_payment'; end if;
 return new;
end;
$$;
create trigger special_activity_oil_cart_guard_legacy_sale before insert on public.special_activity_oil_bag_sales
 for each row execute function public.special_activity_oil_cart_guard_legacy_sale();
revoke all on function public.special_activity_oil_cart_guard_legacy_sale() from public,anon,authenticated,service_role;
commit;
