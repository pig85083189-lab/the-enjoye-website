-- 指定商品福袋抽獎：活動選購買指定商品，商品結帳買到自動抽獎。
begin;
alter table public.ticket_game_activities
  add column if not exists designated_product_id uuid,
  add column if not exists designated_product_name text;
create index if not exists ticket_game_activities_designated_product_idx
  on public.ticket_game_activities (organization_id, designated_product_id)
  where designated_product_id is not null;

-- 舊福袋商品若已連結進行中的指定商品活動，允許一般商品結帳（買了自動抽獎）；
-- 未連結的舊福袋商品仍擋下。
create or replace function public.special_activity_guard_paid_bag_receipt()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.type='PRODUCT' and (
    exists(select from public.products sku where sku.id::text=new.reference_id and sku.organization_id=new.organization_id
      and sku.app_id='special-activity-new-course-bag')
    or exists(
    select from public.special_activity_free_bag_releases r
    join public.special_activity_qualification_versions v on v.activity_id=r.activity_id and v.version=r.version
    where r.organization_id=new.organization_id and
      coalesce(v.configuration->'oilBag'->>'productId',v.configuration->'courseBag'->>'productId')=new.reference_id
  )) and not exists(
    select from public.special_activity_paid_bag_checkout_scopes permit
    join public.product_checkout_requests req on req.organization_id=permit.organization_id and req.request_id=permit.request_id
    where req.transaction_id=new.transaction_id and permit.organization_id=new.organization_id and permit.product_id::text=new.reference_id
  ) and not exists(
    select from public.ticket_game_activities a
    where a.organization_id=new.organization_id and a.status='active'
      and a.designated_product_id::text=new.reference_id
  ) then raise exception 'paid_bag_requires_dedicated_checkout' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_paid_bag_receipt()
from public,anon,authenticated,service_role;
commit;
