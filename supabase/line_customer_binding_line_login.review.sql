-- =====================================================================
-- 顧客 LINE 登入自動綁定（後台 + Booking SQL 部分）
-- 專案：Supabase Booking（knccefcxncglgpmvgqlp，the-enjoye-beauty-os-production）
--       不要跑在 Finance（bfzquejrtgqzzarhkiya）。
-- 日期：2026-12-15
-- 狀態：Jun 已於 Booking 執行完畢（RPC 已存在）；本檔保留為紀錄，不要重跑。
--
-- 背景（Jun 已截圖確認）：LINE Login channel「THE ENJOYE Member」已連結
-- 官方帳號 @357gospk/ai，同 provider，LINE Login 的 sub 可作 Messaging
-- userId 自動綁定。本 SQL 只做 Booking 資料庫部分；會員站登入串接另案。
--
-- 設計（沿用既有八碼綁定加密方式，明文 userId 不落表、不進 RPC 參數）：
--   會員站不持有加密金鑰。LINE 登入 callback 只把新鮮的 ID token、nonce
--   與 access token 轉送後台 POST /api/line/customer-auto-binding；後台
--   向 LINE 驗證 token、由既有 verified member_line_customer_links 推導
--   顧客/組織、用官方帳號 Messaging 憑證驗證好友後，以後台既有
--   BEAUTY_OS_LINE_CREDENTIAL_KEY 做 AES-256-GCM 加密，格式
--   v1.<iv base64>.<tag base64>.<cipher base64>（key_id = 'line-cred-v1'），
--   hash = sha256(trim(userId)) hex，hint = '••••' + userId 末 4 碼，
--   再呼叫 upsert_line_customer_binding_from_login 傳 cipher/hint/hash。
--
-- 衝突一律 fail-closed、不覆寫，回傳明確 error_code：
--   line_already_bound_other_customer  同一 LINE 帳號已綁其他顧客/組織
--   customer_already_bound_other_line  同一顧客已綁其他 LINE 帳號
--   customer_has_pending_binding       同一顧客有待確認的八碼捕捉（不同 LINE）
--   pending_rebind_conflict            同一顧客有待確認的重新綁定（不同 LINE）
--   customer_not_found / location_not_found / invalid_input / unauthorized
-- 同一顧客 + 同一 LINE 重複呼叫 = 冪等成功（already_bound = true）。
--
-- 八碼綁定與解除綁定完全保留；customers.line_user_id 明文欄位不讀不寫。
-- read_line_customer_bindings 既有版本已回傳 bind_method 與 hint，
-- 本 SQL 不需修改它（第 0 段會驗證；若線上版本未回傳 bind_method，
-- 第 1 段前置檢查會 fail-closed 中止，請先確認顧客綁定 migration
-- 20261017160000 是否已在 Booking Production 執行）。
-- =====================================================================


-- =====================================================================
-- 第 0 段：唯讀驗證（先只跑這一段，把結果截圖回報；不會改任何資料）
-- =====================================================================

-- 0-1 表是否存在
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'line_customer_bindings', 'line_customer_binding_secrets',
    'line_customer_bind_challenges', 'line_customer_bind_challenge_secrets',
    'line_customer_binding_rebinds', 'line_official_accounts',
    'customers', 'organizations', 'locations'
  )
order by table_name;
-- 預期：9 張都在。缺 line_customer_* 代表顧客綁定 migration 未跑，
-- 先停，不要跑第 1 段。

-- 0-2 RPC 是否存在
select p.proname, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'start_line_customer_bind_challenge',
    'consume_line_customer_bind_challenge_public',
    'confirm_line_customer_binding', 'cancel_line_customer_rebind',
    'unbind_line_customer_binding', 'read_line_customer_bindings',
    'line_customer_binding_resolve', 'line_customer_binding_identity_taken',
    'line_customer_binding_lock_identity',
    'line_automation_schedule_recipient_ready',
    'line_automation_send_recipient_allowed',
    'upsert_line_customer_binding_from_login'
  )
order by p.proname;
-- 預期：除 upsert_line_customer_binding_from_login 外都在
-- （它由本 SQL 新增，跑之前不存在是正常的）。

-- 0-3 bind_method 現有約束與 verified/active 約束
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.line_customer_bindings'::regclass
order by conname;
-- 預期：line_customer_bindings_method_check 為 bind_method = 'webhook_code'；
-- line_customer_bindings_verified_active 要求 confirmed_by 非空。

-- 0-4 加密格式約束（secrets cipher 必須 v1. 開頭）
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.line_customer_binding_secrets'::regclass
order by conname;

-- 0-5 read RPC 是否回傳 bind_method、收件人檢查現有條件
select
  pg_get_functiondef('public.read_line_customer_bindings(text)'::regprocedure)
    like '%bind_method%' as read_returns_bind_method,
  pg_get_functiondef(
    'public.line_automation_schedule_recipient_ready(text,text)'::regprocedure)
    like '%webhook_code%' as recipient_requires_webhook_code;

-- 0-6 現有綁定筆數（只看數量，不看任何 userId/hint）
select bind_method, status, verified, count(*) as rows
from public.line_customer_bindings
group by bind_method, status, verified
order by bind_method, status, verified;

select count(*) as verified_active_with_secret
from public.line_customer_bindings b
where b.verified is true and b.status = 'active'
  and b.confirmed_at is not null and b.captured_at is not null
  and exists (
    select 1 from public.line_customer_binding_secrets s
    where s.binding_id = b.id and s.organization_id = b.organization_id
      and s.line_user_id_cipher like 'v1.%'
  );


-- =====================================================================
-- 第 1 段：正式變更（第 0 段全數符合預期才跑；整段一個 transaction，
-- 前置檢查不過會 raise exception 整段 rollback，不會半套）
-- =====================================================================

begin;

-- 1-0 前置檢查（fail-closed）
do $$
declare
  v_missing text;
begin
  select string_agg(t, ', ') into v_missing
  from unnest(array[
    'line_customer_bindings', 'line_customer_binding_secrets',
    'line_customer_binding_rebinds', 'customers', 'organizations'
  ]) as t
  where to_regclass('public.' || t) is null;
  if v_missing is not null then
    raise exception '前置不足：缺表 %。請先確認顧客綁定 migration 20261017160000 已在 Booking 執行，本 SQL 中止。', v_missing;
  end if;

  select string_agg(c, ', ') into v_missing
  from unnest(array[
    'id', 'organization_id', 'customer_id', 'customer_app_id', 'customer_uuid',
    'line_user_id_hint', 'line_user_id_hash', 'line_user_id_cipher', 'key_id',
    'bind_method', 'verified', 'status', 'captured_at', 'bound_at',
    'confirmed_at', 'confirmed_by', 'unbound_at', 'pending_expires_at',
    'created_at', 'updated_at'
  ]) as c
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'line_customer_bindings' and column_name = c
  );
  if v_missing is not null then
    raise exception '前置不足：line_customer_bindings 缺欄位 %，本 SQL 中止。', v_missing;
  end if;

  if to_regprocedure('public.line_customer_binding_resolve(text,text)') is null
     or to_regprocedure('public.line_customer_binding_identity_taken(text,text,text)') is null
     or to_regprocedure('public.line_customer_binding_lock_identity(text)') is null
     or to_regprocedure('public.line_automation_schedule_recipient_ready(text,text)') is null
     or to_regprocedure('public.read_line_customer_bindings(text)') is null then
    raise exception '前置不足：缺既有綁定/收件人 RPC，本 SQL 中止。';
  end if;

  if pg_get_functiondef('public.read_line_customer_bindings(text)'::regprocedure)
       not like '%bind_method%' then
    raise exception '前置不足：read_line_customer_bindings 未回傳 bind_method，後台無法顯示自動綁定，本 SQL 中止。';
  end if;

  if pg_get_functiondef(
       'public.line_automation_schedule_recipient_ready(text,text)'::regprocedure)
       not like '%webhook_code%' then
    raise exception '前置不足：收件人檢查函式內容與預期不同（無 webhook_code 條件），請先人工確認，本 SQL 中止。';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.line_customer_binding_secrets'::regclass
      and pg_get_constraintdef(oid) like '%v1.%'
  ) then
    raise exception '前置不足：secrets 表缺 cipher v1. 格式約束，本 SQL 中止。';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.line_customer_bindings'::regclass
      and conname = 'line_customer_bindings_org_customer_key'
  ) then
    raise exception '前置不足：缺 line_customer_bindings_org_customer_key 唯一約束，本 SQL 中止。';
  end if;

  if to_regprocedure('public.line_automation_schedule_customer_belongs(text,text)') is null then
    raise exception '前置不足：缺 line_automation_schedule_customer_belongs，本 SQL 中止。';
  end if;
end $$;

-- 1-1 放寬 bind_method：加入 'line_login'（既有只允許 'webhook_code'）
do $$
declare
  r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.line_customer_bindings'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%bind_method%'
      and conname like '%method%'
  loop
    execute format('alter table public.line_customer_bindings drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.line_customer_bindings
  add constraint line_customer_bindings_method_check
  check (bind_method in ('webhook_code', 'line_login'));

-- 1-2 verified/active 約束：line_login 自動綁定沒有店員現場確認，
--     confirmed_by 必須為 null；webhook_code 維持 confirmed_by 非空。
alter table public.line_customer_bindings
  drop constraint if exists line_customer_bindings_verified_active;

alter table public.line_customer_bindings
  add constraint line_customer_bindings_verified_active
  check (
    (
      verified is true
      and status = 'active'
      and bound_at is not null
      and confirmed_at is not null
      and pending_expires_at is null
      and (
        (bind_method = 'webhook_code' and confirmed_by is not null)
        or (bind_method = 'line_login' and confirmed_by is null)
      )
    )
    or (
      verified is not true
      and confirmed_at is null
      and confirmed_by is null
      and (
        (status = 'pending' and bound_at is null)
        or status = 'unbound'
      )
    )
  );

-- 1-3 自動化收件人檢查放寬 bind_method（其餘條件與既有版本完全相同：
--     verified + active + confirmed_at + captured_at + secret 存在，
--     且顧客屬於該組織；不讀 customers.line_user_id）
create or replace function public.line_automation_schedule_recipient_ready(
  p_organization_id text,
  p_customer_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.line_automation_schedule_customer_belongs(p_organization_id, p_customer_id) then
    return false;
  end if;
  if to_regclass('public.line_customer_bindings') is null then
    return false;
  end if;
  return exists (
    select 1
    from public.line_customer_bindings b
    where b.organization_id = p_organization_id
      and (
        b.customer_id = p_customer_id
        or b.customer_uuid::text = p_customer_id
      )
      and b.verified is true
      and b.status = 'active'
      and b.confirmed_at is not null
      and b.captured_at is not null
      and b.bind_method in ('webhook_code', 'line_login')
      and exists (
        select 1
        from public.line_customer_binding_secrets s
        where s.binding_id = b.id
          and s.organization_id = b.organization_id
      )
  );
end;
$$;

comment on function public.line_automation_schedule_recipient_ready(text, text) is
  'Trusted recipient check. webhook_code (in-person confirmed) or line_login (LINE Login auto-bind, same provider as Messaging). Never reads customers.line_user_id.';

revoke all on function public.line_automation_schedule_recipient_ready(text, text)
  from public, anon, authenticated;

-- 1-4 新增 service-role-only RPC：LINE 登入自動綁定
--     參數只收 cipher/hint/hash，不收明文 userId。
create or replace function public.upsert_line_customer_binding_from_login(
  p_organization_id text,
  p_location_id text,
  p_customer_id text,
  p_line_user_id_cipher text,
  p_line_user_id_hint text,
  p_line_user_id_hash text,
  p_key_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer_id text;
  v_customer_uuid uuid;
  v_existing public.line_customer_bindings%rowtype;
  v_rebind_hash text;
  v_binding_id text;
  v_location_ok boolean;
begin
  -- 只允許 service_role（後台 server）或 SQL Editor 的 postgres 呼叫
  if coalesce(auth.role(), '') <> 'service_role'
     and session_user <> 'postgres' then
    return jsonb_build_object('ok', false, 'error_code', 'unauthorized');
  end if;

  if p_organization_id is null or p_organization_id not like 'org-%'
     or p_customer_id is null or btrim(p_customer_id) = ''
     or p_line_user_id_cipher is null
     or p_line_user_id_cipher !~ '^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$'
     or p_line_user_id_hint is null
     or p_line_user_id_hint !~ '^••••.{4}$'
     or p_line_user_id_hash is null
     or p_line_user_id_hash !~ '^[0-9a-f]{64}$'
     or p_key_id is null or btrim(p_key_id) = '' then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_input');
  end if;

  -- 顧客必須屬於該組織且為 ACTIVE（沿用既有 resolve）
  select r.customer_id, r.customer_uuid
    into v_customer_id, v_customer_uuid
  from public.line_customer_binding_resolve(p_organization_id, btrim(p_customer_id)) r;
  if v_customer_id is null then
    return jsonb_build_object('ok', false, 'error_code', 'customer_not_found');
  end if;

  -- location 有傳才驗（綁定表本身不存 location；驗不過 fail-closed）
  if p_location_id is not null and btrim(p_location_id) <> '' then
    if to_regclass('public.locations') is null
       or not exists (
         select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'locations'
           and column_name in ('app_id', 'organization_id')
         having count(*) = 2
       ) then
      return jsonb_build_object('ok', false, 'error_code', 'location_unverifiable');
    end if;
    execute $q$
      select exists (
        select 1
        from public.locations l
        join public.organizations o on o.id = l.organization_id
        where o.app_id = $1
          and (l.app_id = $2 or l.id::text = $2)
      )
    $q$ into v_location_ok using p_organization_id, btrim(p_location_id);
    if not coalesce(v_location_ok, false) then
      return jsonb_build_object('ok', false, 'error_code', 'location_not_found');
    end if;
  end if;

  perform public.line_customer_binding_lock_identity(p_line_user_id_hash);

  select * into v_existing
  from public.line_customer_bindings b
  where b.organization_id = p_organization_id
    and (b.customer_id = v_customer_id or b.customer_uuid = v_customer_uuid)
  for update;

  -- 同一 LINE 已綁其他顧客/組織（含 pending 與待確認 rebind）→ 不覆寫
  if public.line_customer_binding_identity_taken(
       p_organization_id, v_customer_id, p_line_user_id_hash) then
    return jsonb_build_object('ok', false,
      'error_code', 'line_already_bound_other_customer');
  end if;

  if v_existing.id is not null then
    if v_existing.status = 'active' and v_existing.verified is true then
      if v_existing.line_user_id_hash = p_line_user_id_hash then
        -- 冪等：同一顧客同一 LINE。只補缺漏的 secret，不覆寫既有綁定。
        insert into public.line_customer_binding_secrets (
          binding_id, organization_id, line_user_id_cipher, key_id, updated_at
        ) values (
          v_existing.id, p_organization_id, p_line_user_id_cipher, p_key_id, now()
        )
        on conflict (binding_id) do nothing;
        return jsonb_build_object(
          'ok', true, 'already_bound', true,
          'binding_id', v_existing.id, 'customer_id', v_customer_id,
          'bind_method', v_existing.bind_method,
          'hint', v_existing.line_user_id_hint,
          'verified', true, 'status', 'active');
      end if;
      return jsonb_build_object('ok', false,
        'error_code', 'customer_already_bound_other_line');
    end if;

    if v_existing.status = 'pending'
       and v_existing.line_user_id_hash is distinct from p_line_user_id_hash then
      return jsonb_build_object('ok', false,
        'error_code', 'customer_has_pending_binding');
    end if;

    select rb.line_user_id_hash into v_rebind_hash
    from public.line_customer_binding_rebinds rb
    where rb.binding_id = v_existing.id and rb.expires_at > now();
    if v_rebind_hash is not null
       and v_rebind_hash is distinct from p_line_user_id_hash then
      return jsonb_build_object('ok', false,
        'error_code', 'pending_rebind_conflict');
    end if;
    if v_rebind_hash is not null then
      delete from public.line_customer_binding_rebinds
      where binding_id = v_existing.id;
    end if;
  end if;

  v_binding_id := coalesce(
    v_existing.id,
    'lcb-' || substr(md5(p_organization_id || ':' || v_customer_id), 1, 20));

  begin
    insert into public.line_customer_bindings (
      id, organization_id, customer_id, customer_app_id, customer_uuid,
      line_user_id_hint, line_user_id_hash, line_user_id_cipher, key_id,
      bind_method, verified, status, captured_at, bound_at, confirmed_at,
      confirmed_by, unbound_at, pending_expires_at, created_at, updated_at
    ) values (
      v_binding_id, p_organization_id, v_customer_id, v_customer_id,
      v_customer_uuid,
      p_line_user_id_hint, p_line_user_id_hash, p_line_user_id_cipher, p_key_id,
      'line_login', true, 'active', now(), now(), now(),
      null, null, null, now(), now()
    )
    on conflict on constraint line_customer_bindings_org_customer_key do update
      set customer_app_id = excluded.customer_app_id,
          customer_uuid = excluded.customer_uuid,
          line_user_id_hint = excluded.line_user_id_hint,
          line_user_id_hash = excluded.line_user_id_hash,
          line_user_id_cipher = excluded.line_user_id_cipher,
          key_id = excluded.key_id,
          bind_method = 'line_login',
          verified = true,
          status = 'active',
          captured_at = now(),
          bound_at = now(),
          confirmed_at = now(),
          confirmed_by = null,
          unbound_at = null,
          pending_expires_at = null,
          updated_at = now()
      where line_customer_bindings.status is distinct from 'active'
         or line_customer_bindings.verified is not true;
  exception
    when unique_violation then
      return jsonb_build_object('ok', false,
        'error_code', 'line_already_bound_other_customer');
  end;

  insert into public.line_customer_binding_secrets (
    binding_id, organization_id, line_user_id_cipher, key_id, updated_at
  ) values (
    v_binding_id, p_organization_id, p_line_user_id_cipher, p_key_id, now()
  )
  on conflict (binding_id) do update
    set line_user_id_cipher = excluded.line_user_id_cipher,
        key_id = excluded.key_id,
        organization_id = excluded.organization_id,
        updated_at = now();

  return jsonb_build_object(
    'ok', true, 'already_bound', false,
    'binding_id', v_binding_id, 'customer_id', v_customer_id,
    'bind_method', 'line_login', 'hint', p_line_user_id_hint,
    'verified', true, 'status', 'active');
end;
$$;

comment on function public.upsert_line_customer_binding_from_login(
  text, text, text, text, text, text, text) is
  'Service-role only. LINE Login auto-bind (same provider sub = Messaging userId). Cipher/hint/hash only, never plaintext user id. Conflicts fail closed without overwriting.';

revoke all on function public.upsert_line_customer_binding_from_login(
  text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.upsert_line_customer_binding_from_login(
  text, text, text, text, text, text, text)
  to service_role;

commit;


-- =====================================================================
-- 第 2 段：執行後驗證（唯讀）
-- =====================================================================

select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.line_customer_bindings'::regclass
  and conname in (
    'line_customer_bindings_method_check',
    'line_customer_bindings_verified_active')
order by conname;
-- 預期：method 含 webhook_code 與 line_login；
-- verified_active 含 line_login + confirmed_by is null 分支。

select
  to_regprocedure(
    'public.upsert_line_customer_binding_from_login(text,text,text,text,text,text,text)')
    is not null as rpc_exists,
  has_function_privilege('service_role',
    'public.upsert_line_customer_binding_from_login(text,text,text,text,text,text,text)',
    'execute') as service_role_can_execute,
  has_function_privilege('authenticated',
    'public.upsert_line_customer_binding_from_login(text,text,text,text,text,text,text)',
    'execute') as authenticated_can_execute,
  pg_get_functiondef(
    'public.line_automation_schedule_recipient_ready(text,text)'::regprocedure)
    like '%line_login%' as recipient_allows_line_login;
-- 預期：true / true / false / true


-- =====================================================================
-- Rollback（不要整份一起跑；需要回復時才單獨執行下面註解內的 SQL）
-- 注意：若已有 bind_method='line_login' 的列（即使已解除綁定），
-- method 約束不可直接收回只允許 webhook_code，否則加約束會失敗；
-- 因此 rollback 只移除 RPC 並把收件人檢查收回 webhook_code，
-- 保留放寬後的約束與既有綁定資料（line_login 列將不再被視為可推播收件人）。
-- =====================================================================
-- begin;
-- drop function if exists public.upsert_line_customer_binding_from_login(
--   text, text, text, text, text, text, text);
-- -- 收件人檢查收回：把 1-3 函式內 bind_method in ('webhook_code','line_login')
-- -- 改回 bind_method = 'webhook_code' 後重跑該 create or replace 段，
-- -- 並重新 revoke all ... from public, anon, authenticated;
-- commit;
