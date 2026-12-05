begin;
create table public.course_bag_test_grants (
 request_id uuid primary key, member_id uuid not null references public.customers(id),
 quantity integer not null check(quantity between 1 and 10), actor text not null,
 created_at timestamptz not null default now()
);
create table public.course_bag_test_pool (
 id integer primary key, label text not null, remaining integer not null check(remaining>=0)
);
insert into public.course_bag_test_pool values
 (1,'測試優惠 NT$1,440',40),(2,'測試優惠 NT$1,340',30),
 (3,'測試優惠 NT$1,240',20),(4,'測試優惠 NT$1,140',10);
create table public.course_bag_test_results (
 id uuid primary key, member_id uuid not null references public.customers(id),
 prize_id integer not null references public.course_bag_test_pool(id),
 prize_name text not null, created_at timestamptz not null default now()
);
alter table public.course_bag_test_grants enable row level security;
alter table public.course_bag_test_pool enable row level security;
alter table public.course_bag_test_results enable row level security;
revoke all on public.course_bag_test_grants,public.course_bag_test_pool,public.course_bag_test_results
 from public,anon,authenticated,service_role;

create function public.course_bag_test_manage_grant(p_member uuid,p_request uuid,p_quantity integer,p_actor text)
returns integer language plpgsql security definer set search_path='' as $$
declare old public.course_bag_test_grants%rowtype;
begin
 if p_request is null or p_quantity is null or p_quantity not between 1 and 10
   or nullif(btrim(p_actor),'') is null then raise exception 'invalid_test_grant'; end if;
 if not exists(select from public.customers where id=p_member
   and organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' and status='ACTIVE')
 then raise exception 'invalid_test_member'; end if;
 insert into public.course_bag_test_grants(request_id,member_id,quantity,actor)
 values(p_request,p_member,p_quantity,p_actor) on conflict do nothing;
 select * into strict old from public.course_bag_test_grants where request_id=p_request;
 if (old.member_id,old.quantity,old.actor) is distinct from (p_member,p_quantity,p_actor)
 then raise exception 'test_grant_conflict'; end if;
 return old.quantity;
end;
$$;

create function public.course_bag_test_member_action(p_member uuid,p_request uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.course_bag_test_results%rowtype; prize public.course_bag_test_pool%rowtype;
 balance integer; total integer; ticket integer;
begin
 if not exists(select from public.course_bag_test_grants where member_id=p_member)
   or not exists(select from public.customers where id=p_member
      and organization_id='62bd49b6-a4c3-4da1-b53e-4746923685f1' and status='ACTIVE')
 then return null; end if;
 perform pg_advisory_xact_lock(hashtextextended('course-bag-test:'||p_member::text,0));
 select (select sum(quantity) from public.course_bag_test_grants where member_id=p_member)
   -(select count(*) from public.course_bag_test_results where member_id=p_member) into balance;
 if p_request is not null then
   select * into result from public.course_bag_test_results where id=p_request;
   if found then
     if result.member_id<>p_member then raise exception 'test_request_conflict'; end if;
   else
     if balance<=0 then raise exception 'test_no_remaining'; end if;
     perform 1 from public.course_bag_test_pool order by id for update;
     select sum(remaining) into total from public.course_bag_test_pool;
     if total<=0 then raise exception 'test_sold_out'; end if;
     ticket:=floor(random()*total)::integer;
     for prize in select * from public.course_bag_test_pool order by id loop
       if ticket<prize.remaining then
         insert into public.course_bag_test_results(id,member_id,prize_id,prize_name)
         values(p_request,p_member,prize.id,prize.label) returning * into result;
         update public.course_bag_test_pool set remaining=remaining-1 where id=prize.id;
         balance:=balance-1;
         exit;
       end if;
       ticket:=ticket-prize.remaining;
     end loop;
   end if;
 end if;
 return jsonb_build_object('remaining',balance,'prize',result.prize_name,
   'records',coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from
    (select id,prize_name,created_at from public.course_bag_test_results where member_id=p_member
      order by created_at desc limit 100) r),'[]'::jsonb));
end;
$$;
revoke all on function public.course_bag_test_manage_grant(uuid,uuid,integer,text),
 public.course_bag_test_member_action(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.course_bag_test_manage_grant(uuid,uuid,integer,text),
 public.course_bag_test_member_action(uuid,uuid) to service_role;
commit;
