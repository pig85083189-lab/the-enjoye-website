begin;

-- The coordinator must supply original prices from the locked booking draft.
create function public.course_bag_hold_checkout_batch(
  p_checkout uuid, p_draft uuid, p_finance_customer uuid,
  p_booking_customer uuid, p_staff text, p_original_total bigint, p_lines jsonb
) returns bigint language plpgsql security definer set search_path='' as $$
declare
  item record;
  total bigint := p_original_total;
  line_count integer;
  selected_original bigint;
begin
  if p_booking_customer is null or p_original_total is null or p_original_total <= 0
    or jsonb_typeof(p_lines) is distinct from 'array'
  then raise exception 'course_bag_checkout_invalid'; end if;
  line_count := jsonb_array_length(p_lines);
  if line_count not between 1 and 30 then raise exception 'course_bag_checkout_invalid'; end if;

  select sum(original_price::bigint) into selected_original
  from jsonb_to_recordset(p_lines) as x(original_price integer);
  if selected_original is null or selected_original > p_original_total
    then raise exception 'course_bag_checkout_invalid'; end if;

  for item in
    select * from jsonb_to_recordset(p_lines) as x(
      line_id uuid, course_id uuid, purchase_id uuid, award_position integer, original_price integer
    ) order by purchase_id,award_position,line_id
  loop
    total := total - item.original_price + public.course_bag_hold_checkout_line(
      p_checkout,p_draft,item.line_id,item.course_id,p_finance_customer,
      item.purchase_id,item.award_position,item.original_price,p_staff,false
    );
  end loop;

  if (select count(*) from public.course_bag_checkout_reservations where checkout_id=p_checkout) <> line_count
    or (select count(distinct x.line_id) from jsonb_to_recordset(p_lines) as x(line_id uuid)) <> line_count
  then raise exception 'course_bag_checkout_conflict'; end if;

  insert into public.course_bag_checkout_payment_plans(checkout_id,booking_customer_id,expected_total,award_count)
  values(p_checkout,p_booking_customer,total,line_count)
  on conflict(checkout_id) do nothing;
  if not exists(select 1 from public.course_bag_checkout_payment_plans p
    where p.checkout_id=p_checkout and p.booking_customer_id=p_booking_customer
      and p.expected_total=total and p.award_count=line_count)
  then raise exception 'course_bag_payment_plan_mismatch'; end if;
  return total;
end;
$$;
revoke all on function public.course_bag_hold_checkout_batch(uuid,uuid,uuid,uuid,text,bigint,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.course_bag_hold_checkout_batch(uuid,uuid,uuid,uuid,text,bigint,jsonb) to service_role;
commit;
