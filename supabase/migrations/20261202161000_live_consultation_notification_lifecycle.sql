begin;

alter table public.live_consultation_notifications
  add column retry_key uuid,
  add column first_attempt_at timestamptz,
  add column next_attempt_at timestamptz,
  add column last_processed_at timestamptz,
  add column attempt_count integer not null default 0,
  add column outcome_uncertain boolean not null default false,
  add column failure_reason text,
  add column manually_requeued boolean not null default false;

alter table public.live_consultation_notifications
  drop constraint live_consultation_notifications_status_check,
  add constraint live_consultation_notifications_status_check
    check (status in ('pending','processing','sent','skipped','failed','uncertain','expired'));

create index live_consultation_notification_lifecycle_due
  on public.live_consultation_notifications (status, next_attempt_at, created_at)
  where channel = 'line' and status in ('pending','processing','uncertain');

create function public.live_consultation_line_claim_v2(p_message_id uuid)
returns table (lease uuid, retry uuid)
language plpgsql
set search_path = ''
as $$
declare
  conversation public.live_consultation_conversations%rowtype;
  message public.live_consultation_messages%rowtype;
  item public.live_consultation_notifications%rowtype;
  at_time timestamptz;
begin
  select * into message from public.live_consultation_messages
    where id = p_message_id and sender_kind = 'staff'
      and organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  if not found then return; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(message.conversation_id::text, 0));
  select * into conversation from public.live_consultation_conversations
    where id = message.conversation_id and organization_id = message.organization_id;
  if not found then return; end if;
  select * into item from public.live_consultation_notifications
    where message_id = p_message_id and channel = 'line' for update;
  if not found then return; end if;
  at_time := clock_timestamp();

  -- A legacy claim has no recorded network boundary. Preserve its key and stop.
  if item.status = 'pending' and item.claim_token is not null and item.retry_key is null then
    if item.claimed_at > at_time - interval '2 minutes' then return; end if;
    update public.live_consultation_notifications
      set status = 'uncertain', outcome_uncertain = true, retry_key = item.claim_token,
          first_attempt_at = item.claimed_at, last_processed_at = at_time,
          failure_reason = 'legacy_confirmation_required'
      where id = item.id;
    return;
  end if;

  if item.status = 'processing' then
    if item.claimed_at > at_time - interval '2 minutes' then return; end if;
    item.outcome_uncertain := true;
  elsif item.status not in ('pending','uncertain')
     or (item.status = 'uncertain' and item.next_attempt_at is null)
     or item.next_attempt_at > at_time then
    return;
  end if;

  if message.created_at < at_time - interval '24 hours'
     or item.first_attempt_at < at_time - interval '23 hours'
     or item.attempt_count >= (case when item.manually_requeued then 5 else 4 end)
     or conversation.member_read_at >= message.created_at then
    update public.live_consultation_notifications
      set status = case when item.outcome_uncertain then 'uncertain'
                        when conversation.member_read_at >= message.created_at then 'skipped'
                        else 'expired' end,
          outcome_uncertain = item.outcome_uncertain, next_attempt_at = null,
          failure_reason = case when item.outcome_uncertain then 'confirmation_required'
                                when conversation.member_read_at >= message.created_at then 'already_read'
                                else 'queue_expired' end,
          last_processed_at = at_time
      where id = item.id;
    return;
  end if;

  if conversation.member_presence_at >= at_time - interval '45 seconds' then
    if item.status = 'processing' then
      update public.live_consultation_notifications
        set status = 'uncertain', outcome_uncertain = true,
            next_attempt_at = at_time + interval '1 minute', last_processed_at = at_time,
            failure_reason = 'confirmation_required'
        where id = item.id;
    end if;
    return;
  end if;
  if message.created_at > at_time - interval '45 seconds' then return; end if;
  if exists (
    select 1 from public.live_consultation_notifications n
    join public.live_consultation_messages m on m.id = n.message_id
    where m.conversation_id = conversation.id and m.organization_id = conversation.organization_id
      and n.channel = 'line' and n.id <> item.id
      and (n.sent_at >= at_time - interval '5 minutes'
        or (n.claim_token is not null and n.claimed_at >= at_time - interval '5 minutes')
        or n.status = 'processing'
        or (n.status = 'uncertain' and n.next_attempt_at is not null)
        or (n.status = 'pending' and n.retry_key is not null and n.next_attempt_at is not null))
  ) then return; end if;

  return query update public.live_consultation_notifications n
    set status = 'processing', claim_token = gen_random_uuid(), claimed_at = at_time,
        retry_key = coalesce(item.retry_key, gen_random_uuid()),
        first_attempt_at = coalesce(item.first_attempt_at, at_time),
        attempt_count = item.attempt_count + 1, last_processed_at = at_time,
        outcome_uncertain = item.outcome_uncertain, next_attempt_at = null
    where n.id = item.id returning n.claim_token, n.retry_key;
end;
$$;

create function public.live_consultation_line_recheck_v2(p_message_id uuid, p_lease uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from public.live_consultation_notifications n
    join public.live_consultation_messages m on m.id = n.message_id
    join public.live_consultation_conversations c on c.id = m.conversation_id and c.organization_id = m.organization_id
    where n.message_id = p_message_id and n.channel = 'line' and n.status = 'processing'
      and n.claim_token = p_lease and n.claimed_at > now()-interval '2 minutes'
      and n.first_attempt_at > now()-interval '23 hours' and m.created_at > now()-interval '24 hours'
      and c.organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
      and m.sender_kind = 'staff'
      and (c.member_read_at is null or c.member_read_at < m.created_at)
      and (c.member_presence_at is null or c.member_presence_at < now()-interval '45 seconds')
  );
$$;

create function public.live_consultation_line_finish_v2(
  p_message_id uuid, p_lease uuid, p_result text, p_reason text, p_reference text
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_conversation_id uuid;
  item public.live_consultation_notifications%rowtype;
  uncertain boolean;
  schedule_retry boolean;
  at_time timestamptz;
begin
  if p_lease is null or p_result is null
     or p_result not in ('sent','failed','skipped','defer','uncertain','retry')
     or length(coalesce(p_reference,'')) > 128
     or (p_reason is not null and p_reason not in (
       'recipient_unavailable','profile_unavailable','profile_identity_mismatch',
       'credential_unavailable','profile_temporarily_unavailable','line_rejected',
       'rate_limited','provider_unavailable','network_timeout','acceptance_unconfirmed',
       'confirmation_required'
     )) then return false; end if;
  select m.conversation_id into v_conversation_id from public.live_consultation_messages m
    where m.id = p_message_id and m.sender_kind = 'staff'
      and m.organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1';
  if not found then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_conversation_id::text, 0));
  select * into item from public.live_consultation_notifications
    where message_id = p_message_id and channel = 'line' and status = 'processing'
      and claim_token = p_lease for update;
  if not found then return false; end if;

  at_time := clock_timestamp();
  uncertain := p_result <> 'sent' and (p_result = 'uncertain' or item.outcome_uncertain);
  schedule_retry := p_result in ('retry','uncertain') and item.attempt_count < 4
    and at_time < item.first_attempt_at + interval '23 hours';

  update public.live_consultation_notifications
    set status = case when uncertain then 'uncertain' when p_result = 'defer' or schedule_retry then 'pending'
                      when p_result = 'retry' then 'failed' else p_result end,
        outcome_uncertain = uncertain,
        sent_at = case when p_result = 'sent' then at_time else null end,
        failure_reason = p_reason,
        external_reference = p_reference,
        last_processed_at = at_time,
        next_attempt_at = case when p_result = 'defer' and not uncertain then at_time + interval '1 minute'
                               when schedule_retry then at_time + interval '1 minute' * power(2, item.attempt_count - 1)
                               else null end,
        attempt_count = item.attempt_count
    where id = item.id;

  if p_result = 'sent' then
    update public.live_consultation_notifications n
    set status = 'skipped', failure_reason = 'merged', last_processed_at = at_time
    from public.live_consultation_messages m
    where n.message_id = m.id and m.conversation_id = v_conversation_id
      and m.sender_kind = 'staff' and m.created_at <= item.claimed_at and n.created_at <= item.claimed_at
      and n.channel = 'line' and n.status = 'pending' and n.claim_token is null;
  end if;
  return true;
end;
$$;

create function public.live_consultation_line_requeue_v2(p_message_id uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  update public.live_consultation_notifications n
    set status = 'pending', next_attempt_at = clock_timestamp(), manually_requeued = true,
        last_processed_at = clock_timestamp()
    from public.live_consultation_messages m
    where m.id = n.message_id and m.id = p_message_id and m.sender_kind = 'staff'
      and m.organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
      and m.created_at > now()-interval '23 hours'
      and n.channel = 'line' and n.status = 'failed' and n.failure_reason = 'rate_limited'
      and n.attempt_count = 4 and not n.outcome_uncertain and not n.manually_requeued
      and n.retry_key is not null and n.first_attempt_at > now()-interval '22 hours';
  return found;
end;
$$;

revoke all on function public.live_consultation_line_claim_v2(uuid),
  public.live_consultation_line_recheck_v2(uuid,uuid),
  public.live_consultation_line_finish_v2(uuid,uuid,text,text,text),
  public.live_consultation_line_requeue_v2(uuid) from public, anon, authenticated;
grant execute on function public.live_consultation_line_claim_v2(uuid),
  public.live_consultation_line_recheck_v2(uuid,uuid),
  public.live_consultation_line_finish_v2(uuid,uuid,text,text,text),
  public.live_consultation_line_requeue_v2(uuid) to service_role;

create function public.live_consultation_line_history(
  p_start timestamptz, p_end timestamptz, p_status text, p_search text,
  p_offset integer, p_id uuid
) returns table (
  id uuid, member_label text, channel text, status text, created_at timestamptz,
  sent_at timestamptz, last_processed_at timestamptz, retry_count integer,
  failure_reason text, can_requeue boolean
)
language sql stable
set search_path = ''
as $$
  select n.message_id, label.member_label, n.channel,
         case when n.status = 'pending' and n.claim_token is not null and n.retry_key is null
              then 'processing' else n.status end,
         n.created_at, n.sent_at, coalesce(n.last_processed_at,n.claimed_at,n.sent_at),
         greatest(0,n.attempt_count-1), n.failure_reason,
         n.status = 'failed' and coalesce(n.failure_reason,'') = 'rate_limited'
           and n.retry_key is not null and n.attempt_count = 4 and not n.outcome_uncertain
           and not n.manually_requeued and m.created_at > now()-interval '23 hours'
           and n.first_attempt_at > now()-interval '22 hours'
  from public.live_consultation_notifications n
  join public.live_consultation_messages m on m.id = n.message_id
  join public.live_consultation_conversations c on c.id=m.conversation_id and c.organization_id=m.organization_id
  left join public.line_member_profiles profile on profile.line_subject_hash=c.line_subject_hash
  cross join lateral (
    select coalesce(nullif(left(trim(profile.display_name), 100), ''), '會員 ' || left(c.id::text,8)) as member_label
  ) label
  where c.organization_id = '62bd49b6-a4c3-4da1-b53e-4746923685f1'
    and n.channel = 'line' and m.sender_kind = 'staff'
    and (p_id is null or n.message_id = p_id)
    and (p_start is null or n.created_at >= p_start)
    and (p_end is null or n.created_at < p_end)
    and (p_status is null or p_status = case
      when n.status = 'pending' and n.claim_token is not null and n.retry_key is null then 'processing'
      else n.status end)
    and (p_search is null or strpos(lower(label.member_label),lower(p_search)) > 0)
  order by n.created_at desc,n.message_id desc
  limit 26 offset greatest(p_offset,0);
$$;
revoke all on function public.live_consultation_line_history(timestamptz,timestamptz,text,text,integer,uuid)
  from public, anon, authenticated;
grant execute on function public.live_consultation_line_history(timestamptz,timestamptz,text,text,integer,uuid)
  to service_role;

commit;
