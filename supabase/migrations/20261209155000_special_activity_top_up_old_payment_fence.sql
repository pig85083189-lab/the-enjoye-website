begin;

create function public.special_activity_top_up_freeze_old_principal()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.activity_id='d2d3351d-116b-4e9c-983e-6d6a9b1684be'
   and new.principal_due is distinct from new.planned
   and ((new.unknown_stage='principal' and new.unknown_stage is distinct from old.unknown_stage)
     or (new.principal_receipt is not null and new.principal_receipt is distinct from old.principal_receipt)) then
   raise exception 'top_up_principal_rule_review' using errcode='23514';
 end if;
 return new;
end;
$$;
create trigger special_activity_top_up_freeze_old_principal
 before update of unknown_stage,principal_receipt on public.special_activity_current_top_up_orders
 for each row execute function public.special_activity_top_up_freeze_old_principal();

create function public.special_activity_top_up_freeze_v4_sale()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.activity_id='d2d3351d-116b-4e9c-983e-6d6a9b1684be' and new.enabled and new.version<=4 then
   raise exception 'top_up_principal_rule_review' using errcode='23514';
 end if;
 return new;
end;
$$;
create trigger special_activity_top_up_freeze_v4_sale
 before insert or update on public.special_activity_current_top_up_releases
 for each row execute function public.special_activity_top_up_freeze_v4_sale();
revoke all on function public.special_activity_top_up_freeze_old_principal(), public.special_activity_top_up_freeze_v4_sale()
 from public,anon,authenticated,service_role;
commit;
