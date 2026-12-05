begin;
create table public.course_bag_test_checkout_batches (
  id uuid primary key,
  draft_id uuid not null unique,
  member_id uuid not null references public.customers(id),
  actor text not null,
  payload jsonb not null,
  extra integer not null check(extra between 0 and 1000000),
  original_total bigint not null check(original_total>0),
  total bigint not null check(total>0 and total<=original_total),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.course_bag_test_checkout_batches enable row level security;
revoke all on public.course_bag_test_checkout_batches from public,anon,authenticated,service_role;
alter table public.course_bag_test_checkouts add column test_batch_id uuid
  references public.course_bag_test_checkout_batches(id);

create function public.course_bag_test_checkout_pay_batch(
 p_request uuid,p_draft uuid,p_member uuid,p_lines jsonb,p_extra integer,p_actor text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 prior public.course_bag_test_checkout_batches%rowtype;
 selected jsonb;
 item jsonb;
 regular_total bigint;
 computed bigint;
begin
 if p_request is null or p_draft is null or p_member is null or nullif(btrim(p_actor),'') is null
   or p_extra is null or p_extra not between 0 and 1000000 or jsonb_typeof(p_lines) is distinct from 'array'
 then raise exception 'course_bag_test_checkout_invalid'; end if;
 if jsonb_array_length(p_lines) not between 1 and 30 then raise exception 'course_bag_test_checkout_invalid'; end if;
 if exists(select from jsonb_array_elements(p_lines) l where
   coalesce(l->>'lineId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   or coalesce(l->>'courseId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   or coalesce(l->>'regular','') !~ '^[1-9][0-9]{0,6}$'
   or length(coalesce(btrim(l->>'name'),'')) not between 1 and 200
   or (l->>'award' is not null and l->>'award' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'))
 then raise exception 'course_bag_test_checkout_invalid'; end if;
 if (select count(distinct l->>'lineId') from jsonb_array_elements(p_lines) l)<>jsonb_array_length(p_lines)
    or (select count(*) filter(where l->>'award' is not null) from jsonb_array_elements(p_lines) l)
       <> (select count(distinct l->>'award') from jsonb_array_elements(p_lines) l)
 then raise exception 'course_bag_test_checkout_conflict'; end if;

 perform pg_advisory_xact_lock(hashtextextended('course-bag-test-batch:'||p_draft::text,0));
 select * into prior from public.course_bag_test_checkout_batches where draft_id=p_draft;
 if found then
   if (prior.id,prior.member_id,prior.payload,prior.extra,prior.actor) is distinct from (p_request,p_member,p_lines,p_extra,p_actor)
   then raise exception 'course_bag_test_checkout_conflict'; end if;
   return jsonb_build_object('receiptId',prior.id,'total',prior.total,'saved',prior.original_total-prior.total,
     'redeemedAt',prior.created_at);
 end if;
 select jsonb_agg(l order by l->>'award') into selected from jsonb_array_elements(p_lines) l where l->>'award' is not null;
 if selected is null then raise exception 'course_bag_test_checkout_invalid'; end if;
 select sum((l->>'regular')::integer)+p_extra into regular_total from jsonb_array_elements(p_lines) l;
 computed:=regular_total;
 -- All selected awards are locked in the same order. If any rejects, the
 -- entire simulated payment (including previous line redemptions) rolls back.
 for item in select value from jsonb_array_elements(selected) loop
   computed:=computed-(public.course_bag_test_checkout_pay(
     md5(p_request::text||':'||(item->>'award'))::uuid,(item->>'award')::uuid,p_member,
     (item->>'courseId')::uuid,item->>'name',(item->>'regular')::integer,0,p_actor
   )->>'discount')::bigint;
 end loop;
 insert into public.course_bag_test_checkout_batches(id,draft_id,member_id,actor,payload,extra,original_total,total)
   values(p_request,p_draft,p_member,p_actor,p_lines,p_extra,regular_total,computed) returning * into prior;
 update public.course_bag_test_checkouts c set test_batch_id=p_request
   where c.member_id=p_member and c.request_id in
     (select md5(p_request::text||':'||(line.value->>'award'))::uuid from jsonb_array_elements(selected) line);
 return jsonb_build_object('receiptId',prior.id,'total',prior.total,'saved',prior.original_total-prior.total,'redeemedAt',prior.created_at);
end;
$$;
revoke all on function public.course_bag_test_checkout_pay_batch(uuid,uuid,uuid,jsonb,integer,text)
 from public,anon,authenticated,service_role;
grant execute on function public.course_bag_test_checkout_pay_batch(uuid,uuid,uuid,jsonb,integer,text) to service_role;

create or replace function public.course_bag_test_checkout_read(p_member uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'prize',r.prize_name,'price',case r.prize_id when 1 then 1440 when 2 then 1340 when 3 then 1240 when 4 then 1140 end,
    'redeemedAt',c.created_at,'course',c.course_name,'total',coalesce(b.total,c.reward_price+c.extra_price),
    'receiptId',coalesce(b.id,c.request_id)
  ) order by r.created_at desc),'[]'::jsonb)
  from (
    select result.* from public.course_bag_test_results result
      join public.customers m on m.id=result.member_id
      where result.member_id=p_member and m.status='ACTIVE'
        and m.organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1'
      order by result.created_at desc limit 100
  ) r left join public.course_bag_test_checkouts c on c.test_award_id=r.id
    left join public.course_bag_test_checkout_batches b on b.id=c.test_batch_id;
$$;


commit;
