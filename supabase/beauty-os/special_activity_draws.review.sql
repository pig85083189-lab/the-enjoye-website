-- Review-only migration. No draw or payment activation.
begin;
create table public.special_activity_entitlements (
 id uuid primary key default gen_random_uuid(),
 activity_id uuid not null references public.special_activity_designs(id),
 member_id text not null check(length(member_id) between 1 and 200),
 grant_key uuid not null unique,
 granted integer not null check(granted between 1 and 100),
 used integer not null default 0 check(used>=0 and used<=granted),
 created_at timestamptz not null default now(),
 unique(activity_id,member_id),
 unique(id,activity_id,member_id)
);
create table public.special_activity_prize_inventory (
 id uuid primary key default gen_random_uuid(),
 activity_id uuid not null references public.special_activity_designs(id),
 name text not null check(length(btrim(name)) between 1 and 120),
 weight integer not null check(weight between 1 and 100000),
 initial_stock integer not null check(initial_stock between 0 and 100000),
 remaining integer not null check(remaining>=0 and remaining<=initial_stock),
 unique(id,activity_id)
);
create table public.special_activity_draw_records (
 id uuid primary key default gen_random_uuid(),
 activity_id uuid not null,
 member_id text not null,
 entitlement_id uuid not null,
 prize_id uuid not null,
 request_id uuid not null,
 prize_name text not null,
 created_at timestamptz not null default now(),
 foreign key(entitlement_id,activity_id,member_id) references public.special_activity_entitlements(id,activity_id,member_id),
 foreign key(prize_id,activity_id) references public.special_activity_prize_inventory(id,activity_id),
 unique(activity_id,member_id,request_id)
);
alter table public.special_activity_entitlements enable row level security;
alter table public.special_activity_prize_inventory enable row level security;
alter table public.special_activity_draw_records enable row level security;
revoke all on public.special_activity_entitlements,public.special_activity_prize_inventory,public.special_activity_draw_records from public,anon,authenticated,service_role;
-- No runtime writes or grants until transaction and identity review.
-- All draws serialize on the activity row. No public execution grant.
create function public.special_activity_draw_review(p_activity uuid,p_member text,p_request uuid)
returns public.special_activity_draw_records
language plpgsql security invoker set search_path = '' as $activity$
declare
 a public.special_activity_designs%rowtype;
 e public.special_activity_entitlements%rowtype;
 p public.special_activity_prize_inventory%rowtype;
 result public.special_activity_draw_records%rowtype;
 total bigint;
 ticket bigint;
 entropy bytea;
 sample bigint;
 cutoff bigint;
begin
 if p_request is null or p_member is null or length(p_member)=0 then raise exception 'invalid_request'; end if;
 select * into a from public.special_activity_designs where id=p_activity for update;
 if not found then raise exception 'activity_not_found'; end if;
 select * into result from public.special_activity_draw_records where activity_id=p_activity and member_id=p_member and request_id=p_request;
 if found then return result; end if;
 if a.status<>'published' or a.published_design->>'drawEnabled' is distinct from 'true' then raise exception 'draw_disabled'; end if;
 if nullif(a.published_design->>'startsAt','') is not null and now()<((a.published_design->>'startsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'not_started'; end if;
 if nullif(a.published_design->>'endsAt','') is not null and now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'ended'; end if;
 select * into e from public.special_activity_entitlements where activity_id=p_activity and member_id=p_member for update;
 if not found or e.used>=e.granted or e.used>=coalesce((a.published_design->>'maxEntries')::integer,1) then raise exception 'no_entitlement'; end if;
 perform id from public.special_activity_prize_inventory where activity_id=p_activity order by id for update;
 select sum(weight) into total from public.special_activity_prize_inventory where activity_id=p_activity and remaining>0;
 if coalesce(total,0)<=0 then raise exception 'sold_out'; end if;
 -- Uniform rejection sampling over 32 random bits.
 if total>4294967296 then raise exception 'weight_limit'; end if;
 cutoff:=4294967296::bigint-(4294967296::bigint%total);
 loop
 entropy:=extensions.gen_random_bytes(4);
 sample:=get_byte(entropy,0)::bigint*16777216+get_byte(entropy,1)::bigint*65536+get_byte(entropy,2)::bigint*256+get_byte(entropy,3)::bigint;
 exit when sample<cutoff;
 end loop;
 ticket:=sample%total;
 for p in select * from public.special_activity_prize_inventory where activity_id=p_activity and remaining>0 order by id loop
 if ticket<p.weight then
 update public.special_activity_prize_inventory set remaining=remaining-1 where id=p.id and remaining>0;
 if not found then raise exception 'stock_conflict'; end if;
 update public.special_activity_entitlements set used=used+1 where id=e.id and used<granted;
 if not found then raise exception 'entitlement_conflict'; end if;
 insert into public.special_activity_draw_records(activity_id,member_id,entitlement_id,prize_id,request_id,prize_name)
 values(p_activity,p_member,e.id,p.id,p_request,p.name) returning * into result;
 return result;
 end if;
 ticket:=ticket-p.weight;
 end loop;
 raise exception 'selection_failed';
end;
$activity$;
revoke all on function public.special_activity_draw_review(uuid,text,uuid) from public,anon,authenticated,service_role;
-- Requires pgcrypto in extensions schema; verify before installation.
-- Runtime execution remains revoked pending identity and transaction tests.
-- Manual entitlement grant: server must verify staff role and canonical member identity.
create function public.special_activity_grant_review(p_org uuid,p_activity uuid,p_member text,p_grant_key uuid,p_count integer)
returns public.special_activity_entitlements
language plpgsql security invoker set search_path='' as $activity$
declare
 a public.special_activity_designs%rowtype;
 e public.special_activity_entitlements%rowtype;
begin
 if p_org is null or p_activity is null or p_member is null or length(btrim(p_member)) not between 1 and 200 or p_grant_key is null or p_count is null or p_count not between 1 and 100 then raise exception 'invalid_grant'; end if;
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found then raise exception 'activity_not_found'; end if;
 select * into e from public.special_activity_entitlements where grant_key=p_grant_key;
 if found then
 if e.activity_id<>p_activity or e.member_id<>p_member or e.granted<>p_count then raise exception 'grant_key_conflict'; end if;
 return e;
 end if;
 if a.status<>'published' or a.published_design->>'eligibility' is distinct from 'manual' then raise exception 'manual_grant_not_allowed'; end if;
 if nullif(a.published_design->>'endsAt','') is not null and now()>=((a.published_design->>'endsAt')::timestamp at time zone 'Asia/Taipei') then raise exception 'ended'; end if;
 if p_count>coalesce((a.published_design->>'maxEntries')::integer,1) then raise exception 'entry_limit'; end if;
 if exists(select 1 from public.special_activity_entitlements where activity_id=p_activity and member_id=p_member) then raise exception 'already_granted'; end if;
 insert into public.special_activity_entitlements(activity_id,member_id,grant_key,granted) values(p_activity,p_member,p_grant_key,p_count) returning * into e;
 return e;
end;
$activity$;
revoke all on function public.special_activity_grant_review(uuid,uuid,text,uuid,integer) from public,anon,authenticated,service_role;
-- Initialize once from the exact published snapshot; never refill on retry.
create function public.special_activity_initialize_pool_review(p_org uuid,p_activity uuid,p_version timestamptz)
returns integer
language plpgsql security invoker set search_path='' as $activity$
declare
 a public.special_activity_designs%rowtype;
 item jsonb;
 n integer;
begin
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found then raise exception 'activity_not_found'; end if;
 if a.status<>'published' or a.updated_at is distinct from p_version then raise exception 'version_conflict'; end if;
 if a.published_design->>'drawEnabled'='true' then raise exception 'draw_already_enabled'; end if;
 if exists(select 1 from public.special_activity_prize_inventory where activity_id=p_activity) then raise exception 'pool_already_initialized'; end if;
 if jsonb_typeof(a.published_design->'prizePool') is distinct from 'array' then raise exception 'invalid_pool'; end if;
 n:=jsonb_array_length(a.published_design->'prizePool');
 if n not between 1 and 50 then raise exception 'invalid_pool_size'; end if;
 for item in select value from jsonb_array_elements(a.published_design->'prizePool') loop
 if jsonb_typeof(item->'name') is distinct from 'string' or jsonb_typeof(item->'weight') is distinct from 'number' or jsonb_typeof(item->'stock') is distinct from 'number' then raise exception 'invalid_prize'; end if;
 insert into public.special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining)
 values(p_activity,btrim(item->>'name'),(item->>'weight')::integer,(item->>'stock')::integer,(item->>'stock')::integer);
 end loop;
 if not exists(select 1 from public.special_activity_prize_inventory where activity_id=p_activity and remaining>0) then raise exception 'empty_stock'; end if;
 return n;
end;
$activity$;
revoke all on function public.special_activity_initialize_pool_review(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
-- Freeze the published rules once inventory exists. Draft editing remains possible.
create function public.special_activity_guard_published_review()
returns trigger language plpgsql security invoker set search_path='' as $activity$
begin
 if exists(select 1 from public.special_activity_prize_inventory where activity_id=old.id) then
 if new.organization_id is distinct from old.organization_id or
 (new.published_design - 'drawEnabled') is distinct from (old.published_design - 'drawEnabled') then
 raise exception 'initialized_activity_snapshot_locked';
 end if;
 end if;
 return new;
end;
$activity$;
revoke all on function public.special_activity_guard_published_review() from public,anon,authenticated,service_role;
create trigger special_activity_guard_published before update on public.special_activity_designs
for each row execute function public.special_activity_guard_published_review();

create function public.special_activity_enable_draw_review(p_org uuid,p_activity uuid,p_version timestamptz)
returns integer language plpgsql security invoker set search_path='' as $activity$
declare a public.special_activity_designs%rowtype; n integer;
begin
 select * into a from public.special_activity_designs where id=p_activity and organization_id=p_org for update;
 if not found or a.status<>'published' or a.updated_at is distinct from p_version then raise exception 'version_conflict'; end if;
 if a.published_design->>'eligibility' is distinct from 'manual' then raise exception 'unsupported_eligibility'; end if;
 if a.published_design->>'drawEnabled'='true' then raise exception 'draw_already_enabled'; end if;
 n:=public.special_activity_initialize_pool_review(p_org,p_activity,p_version);
 update public.special_activity_designs set published_design=jsonb_set(published_design,'{drawEnabled}','true'::jsonb),updated_at=clock_timestamp() where id=p_activity;
 return n;
end;
$activity$;
revoke all on function public.special_activity_enable_draw_review(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
-- The invoker trigger must be able to inspect inventory during existing staff updates.
grant select on public.special_activity_prize_inventory to service_role;
commit;
