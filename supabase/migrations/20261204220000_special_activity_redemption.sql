begin;

alter table public.special_activity_draw_records
  add column expires_at timestamptz,
  add column review_required boolean not null default false;

create function public.special_activity_prize_records(p_org uuid,p_activity uuid,p_member uuid,p_offset integer)
returns table(id uuid,member_id text,member_name text,prize_name text,created_at timestamptz,
  expires_at timestamptz,status text,redeemed_at timestamptz,redeemed_by text,redemption_reason text)
language sql stable security definer set search_path='' as $$
  select d.id,d.member_id,c.full_name,d.prize_name,d.created_at,d.expires_at,
    case when d.redeemed_at is not null then 'redeemed'
         when d.review_required or c.id is null then 'review'
         when d.expires_at<=now() then 'expired' else 'pending' end,
    d.redeemed_at,d.redeemed_by,d.redemption_reason
  from public.special_activity_draw_records d
  join public.special_activity_designs a on a.id=d.activity_id and a.organization_id=p_org
  left join public.customers c on c.id::text=d.member_id and c.organization_id=a.organization_id
  where d.activity_id=p_activity and (p_member is null or d.member_id=p_member::text)
  order by d.created_at desc,d.id desc
  limit 26 offset greatest(0,p_offset);
$$;

create or replace function public.special_activity_redeem_manual_review(p_org uuid,p_draw uuid,p_actor text,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(length(btrim(p_actor)),0) not between 1 and 200
     or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then return false; end if;
  update public.special_activity_draw_records d set
    redeemed_at=clock_timestamp(),redeemed_by=btrim(p_actor),redemption_reason=btrim(p_reason)
  from public.special_activity_designs a
  where a.id=d.activity_id and a.organization_id=p_org and d.id=p_draw and d.redeemed_at is null
    and not d.review_required and (d.expires_at is null or d.expires_at>clock_timestamp())
    and exists(select 1 from public.customers c where c.organization_id=p_org and c.id::text=d.member_id);
  return found;
end;
$$;

revoke all on function public.special_activity_prize_records(uuid,uuid,uuid,integer),
 public.special_activity_redeem_manual_review(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.special_activity_prize_records(uuid,uuid,uuid,integer),
 public.special_activity_redeem_manual_review(uuid,uuid,text,text) to service_role;
grant select(expires_at,review_required) on public.special_activity_draw_records to service_role;
commit;
