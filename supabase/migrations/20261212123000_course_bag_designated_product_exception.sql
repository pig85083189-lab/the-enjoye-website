-- 指定商品福袋：舊課程福袋 reservation guard 加指定商品例外。
-- 背景：course_bag_require_paid_units（20261205220000）要求課程自由福袋
-- 收據必須有等量 course_bag_units（舊流程先預約/建立單位），否則丟
-- course_bag_reservation_required。指定商品活動買福袋自動抽獎不走舊
-- reservation，因此被誤擋。商品已連結進行中指定商品活動時放行；
-- 未連結時舊行為不變，仍要求 reservation。
-- 資格過濾與商品結帳 API designatedActivities 一致：同組織、status
-- active、game_type 不是 direct、非儲值（top_up_amount 為空）、活動期間內。
begin;

create or replace function public.course_bag_require_paid_units()
returns trigger language plpgsql security definer set search_path='' as $$
declare expected bigint;
begin
  -- 指定商品例外：進行中活動的 designated_product_id 放行（自動抽獎發票券，
  -- 不建立舊 course_bag_units）。
  if exists(
    select from public.ticket_game_activities a
    where a.organization_id=new.organization_id and a.status='active'
      and a.designated_product_id::text=new.reference_id
      and a.game_type <> 'direct'
      and a.top_up_amount is null
      and (a.starts_on is null or (now() at time zone 'UTC')::date >= a.starts_on)
      and (a.ends_on is null or (now() at time zone 'UTC')::date <= a.ends_on)
  ) then return null; end if;
  select sum(i.quantity) into expected from public.transaction_items i
    where i.transaction_id=new.transaction_id and i.type='PRODUCT'
      and i.reference_id::text='5f915847-d724-44b9-b07e-06f94b1ef813';
  if (select count(*) from public.course_bag_units where transaction_id=new.transaction_id) is distinct from expected
  then raise exception 'course_bag_reservation_required' using errcode='23514'; end if;
  return null;
end;
$$;
revoke all on function public.course_bag_require_paid_units()
from public,anon,authenticated,service_role;

-- 同步收緊舊付費福袋 guard 的指定商品例外資格（原本只看 status active）：
-- direct/儲值/期間外活動即使誤選指定商品也不能繞過舊 guard，與結帳 API 一致。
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
      and a.game_type <> 'direct'
      and a.top_up_amount is null
      and (a.starts_on is null or (now() at time zone 'UTC')::date >= a.starts_on)
      and (a.ends_on is null or (now() at time zone 'UTC')::date <= a.ends_on)
  ) then raise exception 'paid_bag_requires_dedicated_checkout' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_paid_bag_receipt()
from public,anon,authenticated,service_role;
commit;
