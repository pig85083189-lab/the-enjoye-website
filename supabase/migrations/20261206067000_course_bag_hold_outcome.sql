begin;
create table public.course_bag_hold_rejections (
  checkout_id uuid primary key,
  rejected_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_hold_rejections enable row level security;
revoke all on public.course_bag_hold_rejections from public,anon,authenticated,service_role;

create function public.course_bag_request_checkout_hold(
  p_checkout uuid,p_draft uuid,p_finance_customer uuid,p_booking_customer uuid,
  p_staff text,p_original_total bigint,p_lines jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare total bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('course-bag-hold:'||p_checkout::text,0));
  if exists(select from public.course_bag_hold_rejections where checkout_id=p_checkout)
    then return jsonb_build_object('state','rejected'); end if;
  begin
    total := public.course_bag_hold_checkout_batch(p_checkout,p_draft,p_finance_customer,
      p_booking_customer,p_staff,p_original_total,p_lines);
  exception when raise_exception or unique_violation then
    if sqlerrm not in ('course_bag_award_unavailable','course_bag_course_ineligible')
      and sqlstate <> '23505' then raise; end if;
    -- The failed subtransaction has rolled back all its own reservations.
    -- An existing enrollment is ambiguous and cannot authorize release.
    if exists(select from public.course_bag_checkout_intents where checkout_id=p_checkout)
      then raise; end if;
    insert into public.course_bag_hold_rejections(checkout_id) values(p_checkout);
    return jsonb_build_object('state','rejected');
  end;
  return jsonb_build_object('state','held','total',total);
end;
$$;
revoke all on function public.course_bag_request_checkout_hold(uuid,uuid,uuid,uuid,text,bigint,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_request_checkout_hold(uuid,uuid,uuid,uuid,text,bigint,jsonb) to service_role;
-- Keep all future holds behind the same lock and durable rejection marker.
revoke execute on function public.course_bag_hold_checkout_batch(uuid,uuid,uuid,uuid,text,bigint,jsonb) from service_role;
commit;
