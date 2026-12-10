begin;

-- The current public staff entry point delegates to the audited grant routine.
-- Keep the policy check under the same activity lock as qualification changes.
create or replace function public.special_activity_staff_grant(
 p_org uuid,p_activity uuid,p_member text,p_request uuid,p_quantity integer,p_actor text,p_reason text)
returns public.special_activity_entitlements language plpgsql security definer set search_path='' as $$
declare design public.special_activity_designs%rowtype;
begin
 select * into design from public.special_activity_designs
 where id=p_activity and organization_id=p_org for update;
 if not found or design.status<>'published' or design.qualification_activated_at is null
   or p_activity in ('1f394965-143c-4c0d-a24c-74ba09ecd90b','5dae009b-e979-4822-9d38-b282531e6e2b','d2d3351d-116b-4e9c-983e-6d6a9b1684be')
   or exists(select 1 from public.special_activity_qualification_versions v
     where v.activity_id=p_activity and v.configuration ?| array['topUpTiers','oilBag','courseBag'])
   or exists(select 1 from jsonb_array_elements(case when jsonb_typeof(design.published_design->'prizePool')='array'
      then design.published_design->'prizePool' else '[]'::jsonb end) p
     where p->'policy' ?| array['topUpOnly','oilPurchaseLimit'])
 then raise exception 'manual_grant_not_allowed' using errcode='23514'; end if;
 return public.special_activity_grant_audited(p_org,p_activity,p_member,p_request,p_quantity,p_actor,p_reason);
end;
$$;
revoke all on function public.special_activity_staff_grant(uuid,uuid,text,uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_staff_grant(uuid,uuid,text,uuid,integer,text,text) to service_role;

-- The known paid campaigns are fenced even before their first qualification rule is saved.
create function public.special_activity_guard_known_paid_bag_activation()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.qualification_activated_at is not null and new.qualification_activated_at is distinct from old.qualification_activated_at
   and new.id in ('1f394965-143c-4c0d-a24c-74ba09ecd90b','5dae009b-e979-4822-9d38-b282531e6e2b','d2d3351d-116b-4e9c-983e-6d6a9b1684be')
 then raise exception 'paid_bag_requires_payment' using errcode='23514'; end if;
 return new;
end;
$$;
revoke all on function public.special_activity_guard_known_paid_bag_activation() from public,anon,authenticated,service_role;
create trigger special_activity_guard_known_paid_bag_activation
 before update of qualification_activated_at on public.special_activity_designs
 for each row execute function public.special_activity_guard_known_paid_bag_activation();

commit;
