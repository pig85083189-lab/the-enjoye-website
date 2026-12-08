begin;

-- Ordinary activation builds a generic prize pool and grants eligibility.
-- Paid bags use receipt-backed releases and may never fall into that flow.
create function public.special_activity_guard_paid_bag_generic_activation()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.qualification_activated_at is not null
    and old.qualification_activated_at is distinct from new.qualification_activated_at
    and (
      coalesce((
        select v.configuration ?| array['topUpTiers','oilBag','courseBag']
        from public.special_activity_qualification_versions v
        where v.activity_id=new.id order by v.version desc limit 1
      ),false)
      or exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(new.published_design->'prizePool')='array'
          then new.published_design->'prizePool' else '[]'::jsonb end) p
        where p->'policy' ?| array['topUpOnly','oilPurchaseLimit']
      )
    )
  then raise exception 'paid_bag_checkout_not_ready' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_paid_bag_generic_activation()
from public,anon,authenticated,service_role;
create trigger special_activity_guard_paid_bag_generic_activation
before update of qualification_activated_at on public.special_activity_designs
for each row execute function public.special_activity_guard_paid_bag_generic_activation();

create function public.special_activity_guard_paid_bag_draft_version()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.configuration ?| array['topUpTiers','oilBag','courseBag'] and
    (new.configuration->>'checkoutActive' is distinct from 'false'
      or exists(select from public.special_activity_designs a where a.id=new.activity_id and a.qualification_activated_at is not null)
      or new.activity_id='1f394965-143c-4c0d-a24c-74ba09ecd90b')
  then raise exception 'paid_bag_requires_inactive_draft' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.special_activity_guard_paid_bag_draft_version()
from public,anon,authenticated,service_role;
create trigger special_activity_guard_paid_bag_draft_version
before insert on public.special_activity_qualification_versions
for each row execute function public.special_activity_guard_paid_bag_draft_version();

commit;
