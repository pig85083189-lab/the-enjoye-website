begin;

-- Cloud qualification settings are the source of truth for this activity type.
create function public.special_activity_top_up_admin_summary(p_org uuid,p_activities uuid[])
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(a.id::text,jsonb_build_object(
   'version',v.version,
   'displayVersion',a.published_design->'topUpDisplayVersion',
   'approved',coalesce(r.version=v.version and approval.published_snapshot=a.published_design,false),
   'salesEnabled',coalesce(r.enabled,false),
   'tiers',(select jsonb_agg(jsonb_build_object(
     'id',coalesce(t->>'poolId',t->>'poolActivityId'),'name',t->>'name',
     'minimum',t->>'minimum','maximum',t->>'maximum','price',t->'price',
     'prizes',(select jsonb_agg(jsonb_build_object(
       'name',p->>'name','rate',100-(p->'policy'->>'amount')::integer,
       'stock',p->'stock','remaining',greatest(0,(p->>'stock')::integer-(
         select count(*) from public.special_activity_current_top_up_orders o where o.organization_id=p_org
          and o.activity_id=a.id and o.tier_pool_id::text=coalesce(t->>'poolId',t->>'poolActivityId')
          and o.prize_slot=slot
       ))) order by slot)
       from jsonb_array_elements(coalesce(t->'prizes',legacy.draft->'prizePool','[]'::jsonb)) with ordinality prizes(p,slot))
     ) order by position)
     from jsonb_array_elements(v.configuration->'topUpTiers') with ordinality tiers(t,position)
     left join public.special_activity_designs legacy on legacy.id::text=t->>'poolActivityId' and legacy.organization_id=p_org)
 )),'{}'::jsonb)
 from public.special_activity_designs a
 cross join lateral (select version,configuration from public.special_activity_qualification_versions
   where activity_id=a.id order by version desc limit 1) v
 left join public.special_activity_current_top_up_releases r on r.activity_id=a.id and r.organization_id=p_org
 left join public.special_activity_top_up_approvals approval on approval.activity_id=r.activity_id
   and approval.version=r.version and approval.organization_id=p_org
 where a.organization_id=p_org and a.id=any(p_activities) and cardinality(p_activities)<=100
   and jsonb_typeof(v.configuration->'topUpTiers')='array'
$$;

-- Called by the manager API after it saves any edits to the presentation.
-- A version save and a display publication serialize on the same activity row.
create function public.special_activity_publish_top_up_display(p_org uuid,p_activity uuid,p_updated_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.special_activity_designs%rowtype; config jsonb; latest integer;
 pool_snapshots jsonb; tier_names jsonb; descriptions text; design jsonb; terms text;
begin
 select * into a from public.special_activity_designs
   where id=p_activity and organization_id=p_org and status<>'archived' for update;
 if not found or a.updated_at is distinct from p_updated_at
 then raise exception 'top_up_display_stale' using errcode='23514'; end if;
 select v.version,v.configuration into latest,config from public.special_activity_qualification_versions v
   where v.activity_id=p_activity order by v.version desc limit 1;
 if not coalesce(config ? 'topUpTiers',false) then return null; end if;
 if p_activity='1f394965-143c-4c0d-a24c-74ba09ecd90b' or a.qualification_activated_at is not null
   or config->>'checkoutActive' is distinct from 'false'
   or config->>'mode' is distinct from 'automatic' or config->>'runtimeVersion' is distinct from '2'
 then raise exception 'top_up_display_invalid' using errcode='23514'; end if;
 if exists(select from public.special_activity_prize_inventory where activity_id=p_activity)
 then raise exception 'top_up_display_legacy_inventory' using errcode='23514'; end if;
 if exists(select from public.special_activity_current_top_up_releases where activity_id=p_activity and organization_id=p_org and enabled)
 then raise exception 'top_up_release_snapshot_locked' using errcode='23514'; end if;
 terms:=btrim(coalesce(a.draft->>'rules',''));
 if coalesce(length(btrim(a.draft->>'title')),0)=0 or terms=''
 then raise exception 'top_up_approval_missing_terms' using errcode='23514'; end if;
 -- The old new-activity template had course-only marketing copy. Replace only
 -- those exact placeholders in the published presentation, leaving the draft untouched.
 if terms='每袋售價 NT$500，課程費用另計' then
   terms:='依本次預計儲值金額適用對應級距。福袋費用另計，每筆限購一袋。福袋付款後依該級距抽獎，再按中獎折數支付本次儲值本金，完成付款後入帳原預計儲值額度。';
 end if;
 pool_snapshots:=public.special_activity_top_up_approval_pools(p_org,p_activity,config->'topUpTiers');
 select jsonb_agg(jsonb_build_object('id',coalesce(t->>'poolId',t->>'poolActivityId'),'name',t->>'name') order by position),
   string_agg(concat(t->>'name','｜福袋 NT$ ',t->>'price','｜',
     (select string_agg(concat(p->>'name','（實付 ',100-(p->'policy'->>'amount')::int,'%）'),'、' order by slot)
      from jsonb_array_elements(pool_snapshots->coalesce(t->>'poolId',t->>'poolActivityId')) with ordinality prizes(p,slot))
   ),E'\n' order by position)
 into tier_names,descriptions
 from jsonb_array_elements(config->'topUpTiers') with ordinality tiers(t,position);
 design:=(a.draft - 'prizePool')||jsonb_build_object(
    'prizePool','[]'::jsonb,'drawEnabled',false,'rules',terms,'prizes',descriptions,
    'topUpDisplayVersion',latest,'topUpTierDisplay',tier_names);
 if a.draft->>'subtitle'='袋袋有獎・單堂最低 $1,140' then
   design:=design||jsonb_build_object('subtitle','依儲值級距抽出本次儲值折數');
 end if;
 if a.status is distinct from 'published' or a.published_design is distinct from design then
   update public.special_activity_designs set status='published',published_design=design,updated_at=clock_timestamp()
     where id=p_activity returning * into a;
 end if;
 return jsonb_build_object('id',a.id,'title',a.title,'draft',a.draft,'status',a.status,'updated_at',a.updated_at,
   'published_design',a.published_design,'qualification_activated_at',a.qualification_activated_at);
end;
$$;

revoke all on function public.special_activity_top_up_admin_summary(uuid,uuid[]),
 public.special_activity_publish_top_up_display(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.special_activity_top_up_admin_summary(uuid,uuid[]),
 public.special_activity_publish_top_up_display(uuid,uuid,timestamptz) to service_role;

commit;
