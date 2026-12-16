-- 預約提醒餘額變數 {{儲值餘額}} / {{套票剩餘堂數}} / {{優惠券張數}}
-- 執行位置：Finance Supabase 專案 bfzquejrtgqzzarhkiya（勿跑 Booking
-- knccefcxncglgpmvgqlp；預約與 LINE 綁定在 Booking，餘額資料在 Finance）。
--
-- 本功能不需要新表、新欄位或新 RPC：程式以既有 Finance service_role
-- server client 唯讀查詢既有表（與後台儲值顧客明細、票券結帳、會員
-- 錢包同一批表）。因此沒有要執行的 DDL；下面只有唯讀驗證，確認欄位
-- 與 service_role SELECT 權限齊全。全部唯讀，不改任何正式資料。
--
-- Rollback：本檔沒有寫入，無需 rollback。程式 rollback = 回到
-- Production commit 4fdc07ea（PR #202），或把範本中的三個餘額變數
-- 移除後儲存；已儲存的範本文字不會被程式自動改寫。

-- 第 0 段（唯讀）：需要的表與欄位是否存在。預期每一列 exists = true。
select expected.table_name, expected.column_name,
  exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = expected.table_name
      and c.column_name = expected.column_name
  ) as exists
from (values
  ('organizations', 'id'), ('organizations', 'app_id'),
  ('customers', 'id'), ('customers', 'organization_id'),
  ('customers', 'app_id'), ('customers', 'phone'),
  ('booking_source_customer_links', 'organization_id'),
  ('booking_source_customer_links', 'source_customer_key'),
  ('booking_source_customer_links', 'finance_booking_customer_id'),
  ('booking_source_customer_links', 'status'),
  ('booking_source_customer_links', 'revoked_at'),
  ('member_booking_finance_identity_links', 'organization_id'),
  ('member_booking_finance_identity_links', 'booking_customer_id'),
  ('member_booking_finance_identity_links', 'finance_customer_id'),
  ('member_booking_finance_identity_links', 'finance_confirmation_id'),
  ('member_booking_finance_identity_links', 'revoked_at'),
  ('member_finance_binding_challenges', 'id'),
  ('member_finance_binding_challenges', 'organization_id'),
  ('member_finance_binding_challenges', 'confirmed_customer_id'),
  ('member_finance_binding_challenges', 'status'),
  ('member_finance_binding_challenges', 'confirmed_at'),
  ('customer_wallet_identities', 'organization_id'),
  ('customer_wallet_identities', 'wallet_customer_id'),
  ('customer_wallet_identities', 'status'),
  ('stored_value_accounts', 'id'),
  ('stored_value_accounts', 'organization_id'),
  ('stored_value_accounts', 'customer_id'),
  ('stored_value_accounts', 'currency'),
  ('stored_value_ledger_entries', 'id'),
  ('stored_value_ledger_entries', 'organization_id'),
  ('stored_value_ledger_entries', 'account_id'),
  ('stored_value_ledger_entries', 'customer_id'),
  ('stored_value_ledger_entries', 'amount_delta_minor'),
  ('customer_packages', 'id'),
  ('customer_packages', 'organization_id'),
  ('customer_packages', 'customer_id'),
  ('customer_packages', 'status'),
  ('customer_packages', 'expires_at'),
  ('package_ledger_entries', 'id'),
  ('package_ledger_entries', 'organization_id'),
  ('package_ledger_entries', 'customer_package_id'),
  ('package_ledger_entries', 'customer_id'),
  ('package_ledger_entries', 'session_delta'),
  ('ticket_wallet_entries', 'id'),
  ('ticket_wallet_entries', 'organization_id'),
  ('ticket_wallet_entries', 'member_key'),
  ('ticket_wallet_entries', 'ticket_definition_id'),
  ('ticket_wallet_entries', 'status'),
  ('ticket_wallet_entries', 'remaining_uses'),
  ('ticket_wallet_entries', 'remaining_balance'),
  ('ticket_definitions', 'id'),
  ('ticket_definitions', 'organization_id'),
  ('ticket_definitions', 'kind'),
  ('ticket_definitions', 'expires_on')
) as expected(table_name, column_name)
order by expected.table_name, expected.column_name;

-- 第 1 段（唯讀）：service_role 是否可 SELECT 這些表。
-- 預期每一列 can_select = true；若有 false，該變數在提醒中會整行
-- 隱藏（不會顯示假 0），需另行核准後才處理權限，不要自行改 RLS。
select t.table_name,
  has_table_privilege('service_role', 'public.' || t.table_name, 'SELECT')
    as can_select
from (values
  ('organizations'), ('customers'),
  ('booking_source_customer_links'),
  ('member_booking_finance_identity_links'),
  ('member_finance_binding_challenges'),
  ('customer_wallet_identities'),
  ('stored_value_accounts'), ('stored_value_ledger_entries'),
  ('customer_packages'), ('package_ledger_entries'),
  ('ticket_wallet_entries'), ('ticket_definitions')
) as t(table_name)
order by t.table_name;
