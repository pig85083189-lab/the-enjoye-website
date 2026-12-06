begin;
-- A simulated draft may be reused with new awards. Each request still owns its
-- original payload, and the per-award ledger prevents repeat redemption.
alter table public.course_bag_test_checkout_batches
  drop constraint course_bag_test_checkout_batches_draft_id_key;

create or replace function public.course_bag_test_checkout_pay_batch(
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

 perform pg_advisory_xact_lock(hashtextextended('course-bag-test-batch:'||p_request::text,0));
 select * into prior from public.course_bag_test_checkout_batches where id=p_request;
 if found then
   if (prior.draft_id,prior.member_id,prior.payload,prior.extra,prior.actor) is distinct from (p_draft,p_member,p_lines,p_extra,p_actor)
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
commit;
