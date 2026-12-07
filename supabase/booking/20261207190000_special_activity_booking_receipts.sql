begin;

-- Server-only receipt evidence for the finance activity reconciler.
create function public.special_activity_booking_receipts(
 p_since timestamptz,p_ids uuid[] default null,p_offset integer default 0
) returns jsonb language sql stable security invoker set search_path='' as $$
 with candidates as (
   select x.id from unnest(p_ids) as x(id)
   where cardinality(p_ids)<=120
   union all
   (select t.id from public.transactions t
    where p_ids is null and p_since is not null and p_offset between 0 and 600
      and t.organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
      and t.completed_at>=greatest(p_since,now()-interval '2 days')
      and t.status='COMPLETED' and t.treatment_id is not null
    order by t.completed_at desc,t.id offset greatest(0,p_offset) limit 60)
 ), facts as (
   select x.id,t.customer_id,t.completed_at,t.total_minor,identity_line.line_hash,items.service_keys,
      case when t.status='COMPLETED' and t.voided_at is null and t.currency='TWD'
        and tr.status='COMPLETED' and tr.completed_at is not null and tr.completed_at<=now()
        and identity_line.line_hash is not null and cardinality(items.service_keys) between 1 and 40
        and items.valid then 'COMPLETED' else 'VOIDED' end status
   from candidates x
   left join public.transactions t on t.id=x.id and t.organization_id='f59c48df-68d1-4718-822c-f03e21aa5d9d'
   left join public.treatments tr on tr.id=t.treatment_id and tr.organization_id=t.organization_id and tr.customer_id=t.customer_id
   left join lateral (
     select min(l.line_subject_hash) line_hash from public.member_line_customer_links l
     join public.customers c on c.id=l.customer_id and c.organization_id=l.organization_id and c.status='ACTIVE'
     where l.organization_id=t.organization_id and l.customer_id=t.customer_id and l.verified_at is not null
       and l.line_subject_hash ~ '^[0-9a-f]{64}$'
       and (select count(*) from public.member_line_customer_links k where k.organization_id=l.organization_id and k.customer_id=l.customer_id)=1
       and (select count(*) from public.member_line_customer_links k where k.organization_id=l.organization_id and k.line_subject_hash=l.line_subject_hash)=1
       and not exists(select from public.line_customer_bindings b where b.organization_id='org-the-enjoye'
         and (b.customer_uuid=l.customer_id or b.line_user_id_hash=l.line_subject_hash)
         and (b.unbound_at is not null or b.status in ('blocked','unbound')
           or b.customer_uuid is distinct from l.customer_id or b.line_user_id_hash is distinct from l.line_subject_hash))
   ) identity_line on true
   left join lateral (
     select array_agg(distinct i.reference_id::text order by i.reference_id::text)
        filter(where i.type='SERVICE' and nullif(i.reference_id::text,'') is not null) service_keys,
        bool_and(i.type in ('SERVICE','CUSTOM')) valid
     from public.transaction_items i where i.transaction_id=t.id and i.organization_id=t.organization_id
   ) items on true
 )
 select coalesce(jsonb_agg(to_jsonb(f)),'[]'::jsonb) from facts f;
$$;
revoke all on function public.special_activity_booking_receipts(timestamptz,uuid[],integer)
 from public,anon,authenticated,service_role;
grant execute on function public.special_activity_booking_receipts(timestamptz,uuid[],integer) to service_role;

commit;
