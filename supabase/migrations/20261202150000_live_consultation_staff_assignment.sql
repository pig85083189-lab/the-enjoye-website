-- Staff membership IDs are validated by the server against the staff auth
-- database. The finance database's old roster is not a canonical mirror.
alter table public.live_consultation_conversations
  drop constraint if exists live_consultation_conversations_assigned_membership_id_fkey;

create or replace function public.change_live_consultation_assignment(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_previous_membership_id text,
  p_previous_status text,
  p_target_membership_id text,
  p_actor_membership_id text
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.live_consultation_conversations
  set assigned_membership_id = p_target_membership_id,
      status = case
        when p_previous_status = 'completed' then 'completed'
        when p_target_membership_id is null then 'pending'
        else 'active'
      end,
      updated_at = now()
  where organization_id = p_organization_id
    and id = p_conversation_id
    and status = p_previous_status
    and assigned_membership_id is not distinct from p_previous_membership_id;

  if not found then
    return false;
  end if;

  insert into public.live_consultation_assignments
    (conversation_id, from_membership_id, to_membership_id, changed_by_membership_id)
  values
    (p_conversation_id, p_previous_membership_id, p_target_membership_id, p_actor_membership_id);
  return true;
end;
$$;

revoke all on function public.change_live_consultation_assignment(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.change_live_consultation_assignment(uuid, uuid, text, text, text, text)
  to service_role;
