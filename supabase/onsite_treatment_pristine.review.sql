begin;
create function public.onsite_treatment_is_pristine(t public.treatments)
returns boolean language sql immutable set search_path='' as $$
select coalesce(t.status='DRAFT' and t.completed_at is null
and t.assessment='{}'::jsonb and t.body_markers='[]'::jsonb
and t.operations='[]'::jsonb and t.products='[]'::jsonb
and t.follow_up='{}'::jsonb and t.skipped_steps='[]'::jsonb
and t.suggested_tracking_areas='[]'::jsonb and t.selected_quick_phrases='[]'::jsonb
and t.photo_meta='[]'::jsonb and t.note_manually_edited=false
and t.quick_record_applied_at is null
and coalesce(trim(t.professional_note),'')=''
and coalesce(trim(t.client_feeling),'')=''
and coalesce(trim(t.body_map_note),'')=''
and coalesce(trim(t.discomfort_note),'')='',false)
$$;
revoke all on function public.onsite_treatment_is_pristine(public.treatments) from public,anon,authenticated;
grant execute on function public.onsite_treatment_is_pristine(public.treatments) to service_role;
commit;