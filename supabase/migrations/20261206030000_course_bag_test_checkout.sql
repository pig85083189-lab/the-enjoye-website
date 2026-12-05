begin;

-- This ledger cannot reference or write any production receipt, wallet or prize.
create table public.course_bag_test_checkouts (
  request_id uuid primary key,
  test_award_id uuid not null unique references public.course_bag_test_results(id),
  member_id uuid not null references public.customers(id),
  course_id uuid not null,
  course_name text not null,
  regular_price integer not null check(regular_price between 1 and 1000000),
  extra_price integer not null check(extra_price between 0 and 1000000),
  reward_price integer not null check(reward_price in (1440,1340,1240,1140) and reward_price<=regular_price),
  actor text not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_test_checkouts enable row level security;
revoke all on public.course_bag_test_checkouts from public,anon,authenticated,service_role;

create function public.course_bag_test_checkout_read(p_member uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'prize',r.prize_name,'price',case r.prize_id when 1 then 1440 when 2 then 1340 when 3 then 1240 when 4 then 1140 end,
    'redeemedAt',c.created_at,'course',c.course_name,'total',c.reward_price+c.extra_price,
    'receiptId',c.request_id
  ) order by r.created_at desc),'[]'::jsonb)
  from (
    select result.* from public.course_bag_test_results result
      join public.customers m on m.id=result.member_id
      where result.member_id=p_member and m.status='ACTIVE'
        and m.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
      order by result.created_at desc limit 100
  ) r left join public.course_bag_test_checkouts c on c.test_award_id=r.id;
$$;

create function public.course_bag_test_checkout_pay(
  p_request uuid,p_award uuid,p_member uuid,p_course uuid,p_course_name text,
  p_regular integer,p_extra integer,p_actor text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  award public.course_bag_test_results%rowtype;
  record_row public.course_bag_test_checkouts%rowtype;
  price integer;
begin
  if p_request is null or p_course is null or p_regular is null or p_extra is null
    or p_regular not between 1 and 1000000 or p_extra not between 0 and 1000000
    or length(coalesce(btrim(p_course_name),'')) not between 1 and 200
    or nullif(btrim(p_actor),'') is null
  then raise exception 'course_bag_test_checkout_invalid'; end if;

  select r.* into award from public.course_bag_test_results r
    join public.customers m on m.id=r.member_id
    where r.id=p_award and r.member_id=p_member and m.status='ACTIVE'
      and m.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' for update of r;
  if not found then raise exception 'course_bag_test_award_unavailable'; end if;

  select * into record_row from public.course_bag_test_checkouts where request_id=p_request;
  if found then
    if (record_row.test_award_id,record_row.member_id,record_row.course_id,record_row.regular_price,record_row.extra_price,record_row.actor)
      is distinct from (p_award,p_member,p_course,p_regular,p_extra,p_actor)
    then raise exception 'course_bag_test_checkout_conflict'; end if;
  else
    if exists(select from public.course_bag_test_checkouts where test_award_id=p_award)
    then raise exception 'course_bag_test_award_used'; end if;
    price:=case award.prize_id when 1 then 1440 when 2 then 1340 when 3 then 1240 when 4 then 1140 end;
    if price is null or price>p_regular then raise exception 'course_bag_test_checkout_invalid'; end if;
    insert into public.course_bag_test_checkouts(request_id,test_award_id,member_id,course_id,course_name,
      regular_price,extra_price,reward_price,actor)
    values(p_request,p_award,p_member,p_course,p_course_name,p_regular,p_extra,price,p_actor)
    returning * into record_row;
  end if;

  return jsonb_build_object('receiptId',record_row.request_id,'regular',record_row.regular_price,
    'discount',record_row.regular_price-record_row.reward_price,'price',record_row.reward_price,
    'extra',record_row.extra_price,'total',record_row.reward_price+record_row.extra_price,'redeemedAt',record_row.created_at);
end;
$$;

revoke all on function public.course_bag_test_checkout_read(uuid),
 public.course_bag_test_checkout_pay(uuid,uuid,uuid,uuid,text,integer,integer,text)
 from public,anon,authenticated,service_role;
grant execute on function public.course_bag_test_checkout_read(uuid),
 public.course_bag_test_checkout_pay(uuid,uuid,uuid,uuid,text,integer,integer,text) to service_role;
commit;
