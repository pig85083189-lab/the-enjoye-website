-- =====================================================================
-- 顧客 LINE 自動綁定 identity_lookup_failed 修復（Booking SQL 部分）
-- 專案：Supabase Booking（knccefcxncglgpmvgqlp，the-enjoye-beauty-os-production）
--       不要跑在 Finance（bfzquejrtgqzzarhkiya）！
-- 日期：2026-12-16
-- 狀態：只存檔、尚未執行。先跑「第 0 段唯讀驗證」截圖回報，
--       確認後才跑第 1 段；第 1 段只補 service_role 的 SELECT 權限，
--       不改任何顧客/連結/綁定資料。
--
-- 背景與根因（程式側已修，見後台 PR）：
--   後台 loadBindings 查 line_customer_bindings 時多選了 blocked_at，
--   但 Booking 該表（migration 20261017160000）沒有 blocked_at，
--   status 也只允許 pending/active/unbound；blocked_at 是 Finance
--   那張同名表的形狀。查詢因此 42703 失敗，畫面顯示
--   identity_lookup_failed，連「verified link 指向已封存顧客」都
--   還沒判斷到。程式已移除 blocked_at 並加上步驟錯誤碼 log。
--   本 SQL 只驗證欄位/權限，並在 service_role 缺 SELECT 時補上，
--   避免同類 42501 再讓查詢失敗。
--
-- archived verified link 處理（不猜身分）：
--   verified link 指向 ARCHIVED 顧客時，程式回 identity_unmapped
--   （error_code=identity_customer_inactive），引導店內代碼流程：
--   店員在店內用八碼把 ACTIVE 顧客完成綁定後，下次 LINE 登入會
--   回 already_bound（店內確認的綁定優先於舊 archived link）。
--   不用姓名/電話/email 自動遷移 link；第 0-3 段只輸出「同組織
--   ACTIVE 候選筆數」供人工判斷，不輸出姓名/電話/email 本身。
-- =====================================================================


-- =====================================================================
-- 第 0 段：唯讀驗證（先只跑這一段，把結果截圖回報；不會改任何資料）
-- =====================================================================

-- 0-1 查詢欄位是否存在（預期：blocked_at = false，其餘 = true）
select
  exists (select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'line_customer_bindings'
            and column_name = 'blocked_at') as bindings_has_blocked_at,
  exists (select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'member_line_customer_links'
            and column_name = 'line_subject_hash') as links_has_subject_hash,
  exists (select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'member_line_customer_links'
            and column_name = 'verified_at') as links_has_verified_at,
  exists (select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'organizations'
            and column_name = 'app_id') as organizations_has_app_id,
  exists (select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'customers'
            and column_name = 'status') as customers_has_status;

-- 0-2 line_customer_bindings 的 status 約束
--     （預期只允許 pending/active/unbound，沒有 blocked）
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.line_customer_bindings'::regclass
  and pg_get_constraintdef(oid) like '%status%'
order by conname;

-- 0-3 service_role 是否有後台查詢需要的 SELECT 權限
--     （全部 true = 不用跑第 1 段；有 false 才跑第 1 段補權限）
select
  has_table_privilege('service_role', 'public.member_line_customer_links', 'select')
    as links_select,
  has_table_privilege('service_role', 'public.organizations', 'select')
    as organizations_select,
  has_table_privilege('service_role', 'public.customers', 'select')
    as customers_select,
  has_table_privilege('service_role', 'public.line_customer_bindings', 'select')
    as bindings_select,
  has_table_privilege('service_role', 'public.line_official_account_secrets', 'select')
    as official_secrets_select,
  has_function_privilege(
    'service_role',
    'public.upsert_line_customer_binding_from_login(text,text,text,text,text,text,text)',
    'execute') as auto_binding_rpc_execute;

-- 0-4 verified link 指向非 ACTIVE 顧客的筆數與強證據候選筆數
--     （只輸出筆數，不輸出姓名/電話/email；候選筆數僅供人工判斷，
--       即使 phone/email/customer_number 恰一筆相符也不自動遷移，
--       一律走店內代碼由店員現場確認）
with stale_links as (
  select l.organization_id, l.customer_id as stale_customer_id
  from public.member_line_customer_links l
  join public.customers c
    on c.id = l.customer_id
   and c.organization_id = l.organization_id
  where l.verified_at is not null
    and c.status <> 'ACTIVE'
)
select
  (select count(*) from stale_links) as verified_links_to_non_active,
  (select count(*)
   from stale_links s
   join public.customers stale on stale.id = s.stale_customer_id
   join public.customers cand
     on cand.organization_id = s.organization_id
    and cand.status = 'ACTIVE'
    and cand.id <> s.stale_customer_id
    and nullif(regexp_replace(coalesce(stale.phone, ''), '[^0-9]', '', 'g'), '') is not null
    and regexp_replace(coalesce(cand.phone, ''), '[^0-9]', '', 'g')
        = regexp_replace(coalesce(stale.phone, ''), '[^0-9]', '', 'g')
  ) as active_candidates_same_phone,
  (select count(*)
   from stale_links s
   join public.customers stale on stale.id = s.stale_customer_id
   join public.customers cand
     on cand.organization_id = s.organization_id
    and cand.status = 'ACTIVE'
    and cand.id <> s.stale_customer_id
    and nullif(lower(btrim(coalesce(stale.email, ''))), '') is not null
    and lower(btrim(coalesce(cand.email, '')))
        = lower(btrim(coalesce(stale.email, '')))
  ) as active_candidates_same_email,
  (select count(*)
   from stale_links s
   join public.customers stale on stale.id = s.stale_customer_id
   join public.customers cand
     on cand.organization_id = s.organization_id
    and cand.status = 'ACTIVE'
    and cand.id <> s.stale_customer_id
    and nullif(btrim(coalesce(stale.customer_number, '')), '') is not null
    and btrim(coalesce(cand.customer_number, ''))
        = btrim(coalesce(stale.customer_number, ''))
  ) as active_candidates_same_customer_number;

-- 0-5 組織 app_id 形狀（預期至少一筆 org- 開頭；後台以此推導組織）
select count(*) filter (where app_id like 'org-%') as org_app_id_rows,
       count(*) as organizations_rows
from public.organizations;


-- =====================================================================
-- 第 1 段：補 service_role SELECT 權限
--         （只有第 0-3 段有 false 才跑；整段一個 transaction，
--           只加權限，不改資料、不加 blocked_at 欄位）
-- =====================================================================

begin;

grant select on public.member_line_customer_links to service_role;
grant select on public.organizations to service_role;
grant select on public.customers to service_role;
grant select on public.line_customer_bindings to service_role;
grant select on public.line_official_account_secrets to service_role;

commit;


-- =====================================================================
-- 第 2 段：執行後唯讀驗證（跑完第 1 段再跑這一段截圖回報）
--         預期：五個 select 全部 true；blocked_at 仍為 false 是正常的
--         （程式已不再查它，不要為了舊程式加欄位）。
-- =====================================================================

select
  has_table_privilege('service_role', 'public.member_line_customer_links', 'select')
    as links_select,
  has_table_privilege('service_role', 'public.organizations', 'select')
    as organizations_select,
  has_table_privilege('service_role', 'public.customers', 'select')
    as customers_select,
  has_table_privilege('service_role', 'public.line_customer_bindings', 'select')
    as bindings_select,
  has_table_privilege('service_role', 'public.line_official_account_secrets', 'select')
    as official_secrets_select,
  exists (select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'line_customer_bindings'
            and column_name = 'blocked_at') as bindings_has_blocked_at;


-- =====================================================================
-- Rollback（需要撤回第 1 段時才跑；不要和第 1 段一起跑）
-- 注意：只撤回「第 0-3 段原本是 false、第 1 段才補上」的表。
--       若某張表在第 0-3 段原本就是 true，不要 revoke 它，
--       先把該行刪掉再執行，否則會弄壞既有後台功能。
-- 本 SQL 沒有改任何資料，所以 rollback 不涉及資料還原。
-- =====================================================================

-- begin;
-- revoke select on public.member_line_customer_links from service_role;
-- revoke select on public.organizations from service_role;
-- revoke select on public.customers from service_role;
-- revoke select on public.line_customer_bindings from service_role;
-- revoke select on public.line_official_account_secrets from service_role;
-- commit;
