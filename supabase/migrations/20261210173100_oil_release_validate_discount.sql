begin;
CREATE OR REPLACE FUNCTION public.special_activity_approve_oil_cart(p_org uuid, p_activity uuid, p_version integer, p_updated timestamp with time zone, p_actor text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare design public.special_activity_designs%rowtype; cfg jsonb; pool jsonb; bag_product_id text; items jsonb; normalized jsonb;
begin
 if not coalesce(public.is_operational_staff_id(p_actor),false) then raise exception 'oil_cart_approval_forbidden'; end if;
 select * into design from public.special_activity_designs where organization_id=p_org and id=p_activity
  and status='published' and qualification_activated_at is null and updated_at=p_updated for update;
 if not found or coalesce(btrim(design.published_design->>'rules'),'')='' then raise exception 'oil_cart_publication_required'; end if;
 select v.configuration into cfg from public.special_activity_qualification_versions v where v.activity_id=p_activity and v.version=p_version
    and v.version=(select max(q.version) from public.special_activity_qualification_versions q where q.activity_id=p_activity);
 if not found or cfg->>'checkoutActive' is distinct from 'false' or not(cfg ? 'oilBag') then raise exception 'oil_cart_version_invalid'; end if;
 bag_product_id:=cfg->'oilBag'->>'productId'; items:=cfg->'oilBag'->'eligibleProducts'; pool:=design.published_design->'prizePool';
 if coalesce(cfg->>'validDays','') !~ '^[1-9][0-9]{0,3}$' or (cfg->>'validDays')::int>3650
   or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 50
   or not exists(select from public.products where id::text=bag_product_id and organization_id=p_org and is_active and currency='TWD' and price_minor=500 and category='福袋')
   or exists(select from jsonb_array_elements_text(items) i(id) where not exists(select from public.products where id::text=i.id and organization_id=p_org and is_active and currency='TWD' and price_minor>0 and category='精油'))
 then raise exception 'oil_cart_catalog_invalid'; end if;
 if jsonb_typeof(pool) is distinct from 'array' or jsonb_array_length(pool)<>4 or exists(
  select from (values ('幸福獎','20'),('暖心獎','25'),('豐盛獎','30'),('金喜大獎','40')) required(name,amount)
  where not exists(select from jsonb_array_elements(pool) p where p->'policy'->>'amount'=required.amount
    and p->'policy'->>'type'='percent_coupon'
    and coalesce(p->>'stock','')~'^[1-9][0-9]{0,5}$' and coalesce(p->>'weight','')~'^[1-9][0-9]{0,5}$')
 ) then raise exception 'oil_cart_prize_pool_invalid'; end if;
 select jsonb_agg(jsonb_set(p,'{policy}',(p->'policy')||jsonb_build_object('oilPurchaseLimit',null,'uses',1,'stackable',false,
   'items',(select jsonb_agg(jsonb_build_object('kind','product','id',id,'name',name) order by name,id)
      from public.products where organization_id=p_org and items ? id::text))) order by ord)
 into normalized from jsonb_array_elements(pool) with ordinality t(p,ord);
 insert into public.special_activity_oil_cart_releases(organization_id,activity_id,version,configuration,pool_snapshot,approved_by)
 values(p_org,p_activity,p_version,cfg||'{"oilCart":true}'::jsonb,normalized,p_actor) on conflict do nothing;
 if not found and not exists(select from public.special_activity_oil_cart_releases where organization_id=p_org and activity_id=p_activity
  and version=p_version and configuration=cfg||'{"oilCart":true}'::jsonb and pool_snapshot=normalized)
 then raise exception 'oil_cart_approval_requires_new_version'; end if;
 return true;
end;
$function$
;
commit;
