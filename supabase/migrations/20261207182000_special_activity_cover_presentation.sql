begin;

-- Keep an initialized activity's rules and prizes frozen. Cover carousel
-- slides and timing are presentation fields already accepted by the editor.
create or replace function public.special_activity_guard_published_review()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  visual_keys text[] := array['drawEnabled','title','subtitle','button','color','cover','coverSlides','coverSeconds',
    'background','bag','character','animation','audio','count','columns','sortOrder'];
begin
  if exists(select 1 from public.special_activity_prize_inventory where activity_id=old.id)
    and (new.organization_id is distinct from old.organization_id or
         (new.published_design - visual_keys) is distinct from (old.published_design - visual_keys)) then
    raise exception 'initialized_activity_snapshot_locked';
  end if;
  return new;
end;
$$;

commit;
