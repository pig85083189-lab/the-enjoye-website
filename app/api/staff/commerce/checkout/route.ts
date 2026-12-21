import {quoteActivityCourseWallet,settleActivityCourseWallet} from "@/lib/commerce/activity-course-wallet-checkout";
import {packageComponentsEnabled,quotePackageComponents,settlePackageComponents} from "@/lib/commerce/package-component-checkout";
import { readTreatmentAwardQuote, runTreatmentAwardCheckout } from "@/lib/commerce/special-activity-treatment-checkout";
import { settleFirstCourseBagCheckout } from "@/lib/commerce/course-bag-first-settlement";
import { recoverCourseBagCheckout } from "@/lib/commerce/course-bag-checkout-recovery";
import { NextResponse } from "next/server";
import { readCourseBagCheckoutQuote } from "@/lib/commerce/course-bag-checkout-quote";
import { grantSettledBookingSpend } from "@/lib/lucky-draw/booking-spend-server";
import { callBookingSourceCheckout, readBookingCheckoutSource } from "@/lib/commerce/booking-source-checkout-server";
import { linkVerifiedLineBookingSource } from "@/lib/commerce/line-verified-booking-source-server";
import {
  COMMERCE_HYDRATE_RPC,
  COMMERCE_SAVE_RPC,
  COMMERCE_SETTLE_RPC,
} from "@/lib/commerce/commerce-remote-engine";
import { isCommerceRemoteWritePilotEnabled } from "@/lib/commerce/commerce-remote-write-flag";
import { toCommerceUserMessage } from "@/lib/commerce/commerce-remote-write-errors";
import { commerceBundleFromRemoteJson } from "@/lib/persistence/commerce-mapping";
import {
  completeStoredValueDebit,
  receiptInstallIsMissing,
  storedValueEffectKey,
} from "@/lib/commerce/stored-value-debit-alignment";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createClient } from "@/lib/supabase/server";
import { ensureConfirmationForDraft } from "@/lib/customer-confirmation/server";
import { planVoidedHydrateRepair } from "@/lib/commerce/checkout-void-reopen";
import { assertTrialCheckoutReady, settleTrialCheckout, trialAppliedBlockReason } from "@/lib/trial-price/server";

export const dynamic = "force-dynamic";

const FORBIDDEN_FIELDS = ["financeCustomerId", "financeBookingCustomerId", "walletCustomerId", "customerId"];

type PaymentInput = { method?: unknown; amount?: unknown; id?: unknown; reference?: unknown; note?: unknown };

function fail(status: number, message: string) {
  return NextResponse.json({ message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

/**
 * 客人消費確認：結帳成功後產生待客人確認紀錄（冪等、env 開關預設關）。
 * Best-effort — confirmation failure never fails a completed checkout;
 * the back-office month backfill is the safety net.
 */
async function withCustomerConfirmation(
  response: Response,
  draftId: string,
): Promise<Response> {
  const outcome = await ensureConfirmationForDraft(draftId);
  // Every outcome is logged with a fixed code (no identifiers/messages)
  // so a missing member card can be traced to disabled / client /
  // no_transaction / missing_customer_id instead of silence.
  const log = { outcome: outcome.code, errorCode: outcome.errorCode ?? null };
  if (
    outcome.code === "created" ||
    outcome.code === "recreated" ||
    outcome.code === "existing" ||
    outcome.code === "disabled"
  ) {
    console.log("[commerce/checkout] customer_confirmation_outcome", log);
  } else {
    console.error("[commerce/checkout] customer_confirmation_outcome", log);
  }
  try {
    const payload: unknown = await response.clone().json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return response;
    }
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return NextResponse.json(
      {
        ...(payload as Record<string, unknown>),
        customerConfirmation: {
          outcome: outcome.code,
          errorCode: outcome.errorCode ?? null,
        },
      },
      { status: response.status, headers },
    );
  } catch {
    return response;
  }
}

function storedValueAmount(payments: PaymentInput[]): number | null {
  let total = 0;
  for (const payment of payments) {
    if (payment.method !== "STORED_VALUE") continue;
    if (!Number.isSafeInteger(payment.amount) || Number(payment.amount) <= 0) return null;
    total += Number(payment.amount);
  }
  return total;
}

async function proxyRpc(fn: string, args: Record<string, unknown>) {
  const user = await createClient();
  const result = await user.rpc(fn, args);
  if (result.error) throw new Error(result.error.message || "目前無法完成結帳，請稍後再試");
  return commerceBundleFromRemoteJson(result.data);
}

type CommerceBundle = ReturnType<typeof commerceBundleFromRemoteJson>;

/** Hydrate bundle plus the void flag: after a void the hydrate RPC
 *  returns no transaction (it only returns completed ones), so the
 *  panel needs this explicit signal to show 原單已作廢 and unlock. */
type HydrateBundle = CommerceBundle & { voidedReceipt?: boolean };

/**
 * 作廢後重新結帳：voiding flips the transaction to VOIDED but leaves the
 * checkout draft COMPLETED, so hydrate hands back a settled-looking
 * bundle and the panel locks on「已結帳」. The hydrate RPC only returns
 * completed transactions, so after a void bundle.transaction is null
 * (not VOIDED) while the draft is still COMPLETED — that shape is the
 * trigger. Before reopening, verify in the DB that this draft really
 * has a VOIDED transaction and no COMPLETED one (fail-closed: never
 * reopen a completed draft with no void record), then reopen it
 * (tender cleared, staff must re-pick the payment method) and
 * re-hydrate for a fresh revision, so save/settle produce a new
 * receipt and a new customer confirmation. Any doubt returns the
 * original bundle and the panel stays read-only with a plain
 *「先不要收款」notice instead of collecting against a draft the settle
 * RPC would reject. Every skip/failure logs a fixed code only — no
 * identifiers or amounts.
 */
async function repairVoidedHydrateBundle(
  bundle: CommerceBundle,
  appointmentId: string,
  treatmentId: string,
): Promise<HydrateBundle> {
  const plan = planVoidedHydrateRepair({
    draftStatus: bundle.draft.status,
    transactionStatus: bundle.transaction?.status,
  });
  if (plan !== "reopen_completed_draft") return bundle;
  const admin = createServiceRoleClient();
  if (!admin) {
    console.error("[commerce/checkout] void_repair_skipped_no_admin_client");
    return bundle;
  }
  const draftRow = await admin
    .from("checkout_drafts")
    .select("id,status")
    .eq("app_id", bundle.draft.id)
    .maybeSingle();
  if (draftRow.error) {
    console.error("[commerce/checkout] void_repair_failed_draft_read");
    return bundle;
  }
  if (!draftRow.data?.id || draftRow.data.status !== "COMPLETED") {
    console.error("[commerce/checkout] void_repair_skipped_draft_not_completed");
    return bundle;
  }
  const transactions = await admin
    .from("transactions")
    .select("status")
    .eq("checkout_draft_id", draftRow.data.id);
  if (transactions.error) {
    console.error("[commerce/checkout] void_repair_failed_transactions_read");
    return bundle;
  }
  const statuses = (transactions.data ?? []).map((row) => row.status);
  if (statuses.includes("COMPLETED")) {
    console.error("[commerce/checkout] void_repair_skipped_completed_exists");
    return bundle;
  }
  if (!statuses.includes("VOIDED")) {
    console.error("[commerce/checkout] void_repair_skipped_no_voided");
    return bundle;
  }
  // From here the void is DB-confirmed: keep voidedReceipt on the
  // bundle even if reopening fails, so the panel shows「原單已作廢，
  // 尚不能重新結帳」instead of a misleading green「已結帳」.
  const voidedBundle: HydrateBundle = { ...bundle, voidedReceipt: true };
  const cleared = await admin
    .from("checkout_payments")
    .delete()
    .eq("checkout_draft_id", draftRow.data.id);
  if (cleared.error) {
    console.error("[commerce/checkout] void_repair_failed_clear_payments");
    return voidedBundle;
  }
  const reopened = await admin
    .from("checkout_drafts")
    .update({ status: "OPEN" })
    .eq("id", draftRow.data.id)
    .eq("status", "COMPLETED")
    .select("id");
  if (reopened.error || !reopened.data?.length) {
    console.error("[commerce/checkout] void_repair_failed_reopen_draft");
    return voidedBundle;
  }
  try {
    const fresh = await proxyRpc(COMMERCE_HYDRATE_RPC, {
      p_appointment_app_id: appointmentId,
      p_treatment_app_id: treatmentId,
    });
    if (fresh.draft.status === "COMPLETED") {
      console.error("[commerce/checkout] void_repair_failed_fresh_draft_completed");
      return voidedBundle;
    }
    return {
      ...fresh,
      voidedReceipt: true,
      // Keep a voided receipt on the bundle only so the panel can
      // show「原單已作廢，可以重新結帳」; it never settles the panel.
      // Normally bundle.transaction is null here and the flag alone
      // carries the notice.
      transaction:
        fresh.transaction?.status === "COMPLETED"
          ? fresh.transaction
          : bundle.transaction,
    };
  } catch {
    console.error("[commerce/checkout] void_repair_failed_rehydrate");
    return voidedBundle;
  }
}

/**
 * Repair authorization must not depend on the finance checkout source:
 * a customer missing a member number (客人缺少會員編號) makes
 * readBookingCheckoutSource return null, which previously skipped the
 * repair entirely and left the panel locked on「已結帳」. Authorize
 * against the draft's own organization instead. Fail-closed: any
 * lookup doubt skips the repair with a fixed log code.
 */
async function canRepairVoidedDraft(draftAppId: string): Promise<boolean> {
  const admin = createServiceRoleClient();
  if (!admin) {
    console.error("[commerce/checkout] void_repair_skipped_no_admin_client");
    return false;
  }
  const draftRow = await admin
    .from("checkout_drafts")
    .select("organization_id")
    .eq("app_id", draftAppId)
    .maybeSingle();
  if (draftRow.error || !draftRow.data?.organization_id) {
    console.error("[commerce/checkout] void_repair_skipped_draft_org_not_found");
    return false;
  }
  const organization = await admin
    .from("organizations")
    .select("app_id")
    .eq("id", draftRow.data.organization_id)
    .maybeSingle();
  const organizationAppId =
    typeof organization.data?.app_id === "string"
      ? organization.data.app_id.trim()
      : "";
  if (organization.error || !organizationAppId) {
    console.error("[commerce/checkout] void_repair_skipped_org_not_found");
    return false;
  }
  const identity = await getAuthenticatedStaffMembership({
    organizationId: organizationAppId,
  });
  if (identity.status !== "ok" || !canCheckout(identity.membership)) {
    console.error("[commerce/checkout] void_repair_skipped_not_authorized");
    return false;
  }
  return true;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 結帳換課程：先以草稿所屬組織驗證員工身分、可結帳權限與門市
 * 範圍，之後才用 service_role 呼叫換課程 RPC。任一步不確定都
 * fail-closed，不改草稿。
 */
async function authorizeCheckoutDraft(draftId: string) {
  const admin = createServiceRoleClient();
  if (!admin) return { error: fail(503, "目前無法換課程，請稍後再試") };
  const draft = await admin
    .from("checkout_drafts")
    .select("id,organization_id,location_id,appointment_id,status")
    .eq("app_id", draftId)
    .maybeSingle();
  if (draft.error || !draft.data) return { error: fail(404, "找不到結帳資料") };
  const organization = await admin
    .from("organizations")
    .select("app_id")
    .eq("id", draft.data.organization_id)
    .maybeSingle();
  const organizationAppId =
    typeof organization.data?.app_id === "string"
      ? organization.data.app_id.trim()
      : "";
  if (organization.error || !organizationAppId) {
    return { error: fail(503, "目前無法換課程，請稍後再試") };
  }
  const identity = await getAuthenticatedStaffMembership({
    organizationId: organizationAppId,
  });
  if (identity.status === "unauthenticated") {
    return { error: fail(401, "沒有權限結帳") };
  }
  if (identity.status !== "ok" || !canCheckout(identity.membership)) {
    return { error: fail(403, "沒有權限結帳") };
  }
  const actor = await getServerStaffAuthUser();
  if (!actor || actor.id !== identity.membership.authUserId) {
    return { error: fail(403, "沒有權限結帳") };
  }
  const location = await admin
    .from("locations")
    .select("app_id")
    .eq("id", draft.data.location_id)
    .maybeSingle();
  const locationAppId =
    typeof location.data?.app_id === "string" ? location.data.app_id : "";
  if (location.error || !locationAppId) {
    return { error: fail(503, "目前無法換課程，請稍後再試") };
  }
  const role = identity.membership.role;
  if (
    role !== "OWNER" &&
    !identity.membership.locationIds.includes(locationAppId)
  ) {
    return { error: fail(403, "沒有權限結帳") };
  }
  return { admin, draft: draft.data, identity, locationAppId };
}

async function listChangeServices(draftId: string): Promise<Response> {
  const authorized = await authorizeCheckoutDraft(draftId);
  if ("error" in authorized && authorized.error) return authorized.error;
  const { admin, draft, identity, locationAppId } = authorized;
  if (draft.status !== "OPEN" && draft.status !== "READY") {
    return fail(409, "已完成的結帳不能換課程");
  }
  const services = await admin
    .from("services")
    .select("id,app_id,name,duration_minutes,price_minor")
    .eq("organization_id", draft.organization_id)
    .eq("is_active", true)
    .order("name")
    .limit(500);
  if (services.error || !services.data) {
    return fail(503, "課程清單載入失敗，請稍後再試");
  }
  let rows = services.data.filter(
    (row) => typeof row.price_minor === "number" && row.price_minor >= 0,
  );
  const role = identity.membership.role;
  if (
    !["OWNER", "MANAGER", "ADMIN"].includes(role) &&
    draft.appointment_id
  ) {
    const appointment = await admin
      .from("appointments")
      .select("staff_id")
      .eq("id", draft.appointment_id)
      .maybeSingle();
    if (appointment.error || !appointment.data) {
      return fail(503, "課程清單載入失敗，請稍後再試");
    }
    const qualifications = await admin
      .from("booking_staff_service_qualifications")
      .select("service_id")
      .eq("organization_id", draft.organization_id)
      .eq("location_id", locationAppId)
      .eq("staff_id", appointment.data.staff_id)
      .limit(500);
    if (qualifications.error || !qualifications.data) {
      return fail(503, "課程清單載入失敗，請稍後再試");
    }
    const allowed = new Set(qualifications.data.map((row) => row.service_id));
    rows = rows.filter((row) => allowed.has(row.id));
  }
  return NextResponse.json(
    {
      services: rows.map((row) => ({
        id: row.id,
        appId: row.app_id || row.id,
        name: row.name,
        durationMinutes: row.duration_minutes,
        priceMinor: row.price_minor,
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

async function changeCheckoutService(
  request: Request,
  draftId: string,
  expectedUpdatedAt: string,
  serviceId: string,
): Promise<Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return fail(403, "來源驗證失敗");
  }
  if (!UUID_PATTERN.test(serviceId)) return fail(400, "請選擇要換的課程");
  const authorized = await authorizeCheckoutDraft(draftId);
  if ("error" in authorized && authorized.error) return authorized.error;
  const { admin, identity } = authorized;
  const result = await admin.rpc("change_checkout_service_v1", {
    p_checkout_app_id: draftId,
    p_expected_updated_at: expectedUpdatedAt,
    p_service_id: serviceId,
    p_actor_role: identity.membership.role,
  });
  if (result.error) {
    const message = result.error.message || "";
    if (
      result.error.code === "PGRST202" ||
      result.error.code === "42883" ||
      message.includes("change_checkout_service_v1")
    ) {
      console.error("[commerce/checkout] change_service_rpc_missing");
      return fail(
        503,
        "換課程功能尚未啟用，請先在 Booking 執行換課程 SQL，先不要收款。",
      );
    }
    const known = [
      "找不到結帳資料",
      "已完成的結帳不能換課程",
      "資料已更新，請重新整理後再試",
      "這筆已經結帳，不能換課程",
      "多課程結帳暫不能在此換課程，請通知主管",
      "這張單有商品／套票／儲值品項，不能在此換課程",
      "課程數量不是 1，暫不能在此換課程",
      "找不到這堂課程，或課程已停用",
      "這堂課程尚未設定價格，不能換",
      "美容師不適用這堂課程，不能換",
    ];
    console.error("[commerce/checkout] change_service_failed");
    return fail(
      409,
      known.includes(message) ? message : "換課程未完成，請重新整理後再試",
    );
  }
  const bundle = commerceBundleFromRemoteJson(result.data);
  return NextResponse.json(
    { bundle },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(request: Request) {
  if (!isCommerceRemoteWritePilotEnabled()) return fail(403, "目前無法完成結帳，請稍後再試");
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "目前無法完成結帳，請稍後再試");
  }
  if (FORBIDDEN_FIELDS.some((field) => field in body)) return fail(400, "目前無法完成結帳，請稍後再試");
  const action = body.action;
  let checkoutStage = "request";
  try {
    const treatmentAwardsEnabled = process.env.SPECIAL_ACTIVITY_TREATMENT_CHECKOUT_ENABLED === "true";
    if (action === "activity_wallet_quote") return quoteActivityCourseWallet(body.draftId);
    if (action === "activity_award_quote") return treatmentAwardsEnabled
      ? readTreatmentAwardQuote(body.draftId) : fail(404, "療程中獎權益尚未開放");
    if (action === "package_component_quote") return quotePackageComponents(body.draftId);
    if (action === "course_bag_quote") return readCourseBagCheckoutQuote(body.draftId);
    if (action === "hydrate") {
      const appointmentId = typeof body.appointmentId === "string" ? body.appointmentId.trim() : "";
      const treatmentId = typeof body.treatmentId === "string" ? body.treatmentId.trim() : "";
      if (!appointmentId || !treatmentId) return fail(400, "目前無法完成結帳，請稍後再試");
      let bundle: HydrateBundle = await proxyRpc(COMMERCE_HYDRATE_RPC, {
        p_appointment_app_id: appointmentId,
        p_treatment_app_id: treatmentId,
      });
      const actor = await getServerStaffAuthUser();
      // 作廢後重新結帳 repair is decoupled from the finance source:
      // authorize by the draft's own organization so a customer
      // without a member number cannot block re-checkout.
      const voidPlan = planVoidedHydrateRepair({
        draftStatus: bundle.draft.status,
        transactionStatus: bundle.transaction?.status,
      });
      if (voidPlan === "reopen_completed_draft") {
        if (!actor) {
          console.error("[commerce/checkout] void_repair_skipped_no_actor");
        } else if (await canRepairVoidedDraft(bundle.draft.id)) {
          bundle = await repairVoidedHydrateBundle(bundle, appointmentId, treatmentId);
        }
      }
      const source = await readBookingCheckoutSource(bundle.draft.id);
      if (actor && source) {
        const identity = await getAuthenticatedStaffMembership({ organizationId: source.organizationAppId });
        if (identity.status === "ok" && canCheckout(identity.membership)) {
          try {
            checkoutStage = "open_finance_checkout";
        await callBookingSourceCheckout("open_booking_source_checkout", {
              organizationAppId: source.organizationAppId,
              sourceCustomerKey: source.sourceCustomerKey,
              checkoutAppId: source.checkoutAppId,
              locationAppId: source.locationAppId,
              amount: bundle.draft.total,
              staffId: identity.membership.userId,
            });
          } catch (error: unknown) {
            const message = error instanceof Error ? error.message : "";
            if (!message.includes("必須先完成顧客身分對應") && !message.includes("顧客帳號無效")) {
              console.error("[commerce/checkout] source_draft_skipped", { message: message || "open_failed" });
            }
          }
        }
      }
      return NextResponse.json({ bundle }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const draftId = typeof body.draftId === "string" ? body.draftId.trim() : "";
    if (action === "list_change_services") {
      if (!draftId) return fail(400, "目前無法完成結帳，請稍後再試");
      return listChangeServices(draftId);
    }
    const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
    if (!draftId || !expectedUpdatedAt) return fail(400, "目前無法完成結帳，請稍後再試");
    if (action === "change_service") {
      const serviceId = typeof body.serviceId === "string" ? body.serviceId.trim() : "";
      return changeCheckoutService(request, draftId, expectedUpdatedAt, serviceId);
    }

    if (action === "save") {
      const payments = Array.isArray(body.payments) ? (body.payments as PaymentInput[]) : [];
      const discounts = Array.isArray(body.discounts) ? body.discounts : [];
      if (discounts.length > 0) {
        const trialBlock = await trialAppliedBlockReason(draftId);
        if (trialBlock) return fail(409, "已選體驗價，不能再加折扣或票券；請先改回原價。");
      }
      if (payments.some((payment) => payment.method === "PACKAGE")) return fail(409, "此付款方式目前尚未開放");
      const stored = storedValueAmount(payments);
      if (stored === null) return fail(400, "付款金額不可為 0");
      if (stored > 0) {
        const source = await readBookingCheckoutSource(draftId);
        if (!source) return fail(404, "找不到結帳資料");
        const identity = await getAuthenticatedStaffMembership({ organizationId: source.organizationAppId });
        if (identity.status === "unauthenticated") return fail(401, "沒有權限結帳");
        if (identity.status !== "ok" || !canCheckout(identity.membership)) return fail(403, "沒有權限結帳");
        const actor = await getServerStaffAuthUser();
        if (!actor || actor.id !== identity.membership.authUserId) return fail(403, "沒有權限結帳");
        // The finance checkout source is a separate, staff-authorized identity
        // link. Create it only when staff intentionally chooses stored value.
        // This helper independently verifies the active booking customer,
        // confirmed cross-database pair, matching LINE identity and wallet.
        checkoutStage = "verify_line_identity";
        const link = await linkVerifiedLineBookingSource({
          organizationAppId: source.organizationAppId,
          sourceCustomerKey: source.sourceCustomerKey,
          authUserId: actor.id,
        });
        if (link.outcome === "unavailable") {
          console.error("[commerce/checkout] stored_value_identity_unavailable", { stage: link.reasonCode });
          return fail(503, "目前無法確認儲值金顧客身分，請稍後再試");
        }
        if (link.outcome !== "linked" && link.outcome !== "already_linked") {
          return fail(409, "儲值金顧客身分尚未完成安全對應，請由主管確認");
        }
        await callBookingSourceCheckout("open_booking_source_checkout", {
          organizationAppId: source.organizationAppId,
          sourceCustomerKey: source.sourceCustomerKey,
          checkoutAppId: source.checkoutAppId,
          locationAppId: source.locationAppId,
          amount: stored,
          staffId: identity.membership.userId,
        });
        checkoutStage = "save_finance_checkout";
        await callBookingSourceCheckout("save_booking_source_checkout", {
          organizationAppId: source.organizationAppId,
          sourceCustomerKey: source.sourceCustomerKey,
          checkoutAppId: source.checkoutAppId,
          locationAppId: source.locationAppId,
          amount: stored,
          staffId: identity.membership.userId,
        });
      }
      // Four arguments keep the draft's package redemption. Stored value can
      // settle only after the finance debit posts a receipt.
      checkoutStage = "save_booking_checkout";
      const bundle = await proxyRpc(COMMERCE_SAVE_RPC, {
        p_checkout_app_id: draftId,
        p_expected_updated_at: expectedUpdatedAt,
        p_payments: payments,
        p_discounts: discounts,
      });
      return NextResponse.json({ bundle }, { headers: { "Cache-Control": "private, no-store" } });
    }

    if (action === "settle") {
      const trial = body.trial === true;
      if (trial && (body.activityWallet!==undefined||body.activityAward!==undefined||body.courseBag!==undefined||body.packageComponents!==undefined))
        return fail(400,"已選體驗價，不能同時用其他優惠，先不要收款。");
      if (!trial) {
        const trialBlock = await trialAppliedBlockReason(draftId);
        if (trialBlock) return fail(409, trialBlock);
      }
      if(body.activityWallet!==undefined&&(body.activityAward!==undefined||body.courseBag!==undefined||body.packageComponents!==undefined))
        return fail(400,"請選擇一種優惠流程");
      const wallet=trial?null:await settleActivityCourseWallet(draftId,expectedUpdatedAt,body.activityWallet,
         request.headers.get("origin")===new URL(request.url).origin);
      if(wallet)return withCustomerConfirmation(wallet,draftId);
      if(body.packageComponents!==undefined&&(body.activityAward!==undefined||body.courseBag!==undefined))
        return fail(400,"請選擇一種優惠流程");
      if(!trial&&(body.packageComponents!==undefined||packageComponentsEnabled())){
        if(request.headers.get("origin")!==new URL(request.url).origin)return fail(403,"來源驗證失敗");
        const result=await settlePackageComponents(draftId,expectedUpdatedAt,body.packageComponents);
        if(result)return withCustomerConfirmation(result,draftId);
      }
      if (body.activityAward !== undefined && (!treatmentAwardsEnabled || body.courseBag !== undefined))
        return fail(409, "療程中獎權益目前無法收款");
      if (!trial && treatmentAwardsEnabled) {
        if (request.headers.get("origin") !== new URL(request.url).origin)
          return fail(403, "來源驗證失敗");
        const result = await runTreatmentAwardCheckout(draftId,expectedUpdatedAt,body.activityAward);
        if (result) return withCustomerConfirmation(result,draftId);
      }
      const booking = await createClient();
      const draft = await booking.from("checkout_drafts").select("id").eq("app_id", draftId).maybeSingle();
      const formal = body.courseBag;
      const recoveryEnabled = process.env.COURSE_BAG_FORMAL_RECOVERY_ENABLED === "true";
      if (formal !== undefined && (!recoveryEnabled || process.env.COURSE_BAG_FORMAL_SETTLEMENT_ENABLED !== "true"))
        return fail(409, "正式福袋收款尚未開放");
      if (recoveryEnabled) {
        // An enrolled draft must never fall back to a new settlement attempt.
        // An unavailable lookup is inconclusive, so no payment call is made.
        const admin = createServiceRoleClient();
        if (!admin || draft.error || !draft.data?.id)
          return fail(503, "暫時無法確認福袋結帳狀態");
        const enrollment = await admin.rpc("course_bag_find_checkout_enrollment", { p_draft: draft.data.id });
        if (enrollment.error) return fail(503, "暫時無法確認福袋結帳狀態");
        let checkoutId = enrollment.data;
        if (!checkoutId && formal !== undefined) {
          if (request.headers.get("origin") !== new URL(request.url).origin ||
              !formal || typeof formal !== "object" || Array.isArray(formal))
            return fail(400, "福袋結帳請求無效");
          const input = formal as Record<string,unknown>;
          const first = await settleFirstCourseBagCheckout(draftId, expectedUpdatedAt, input.checkoutId, input.selections);
          if (first.status !== 200 || !("checkoutId" in first))
            return fail(first.status, "福袋結帳未完成，請使用原結帳單核對");
          checkoutId = first.checkoutId;
        }
        if (checkoutId) {
          if (request.headers.get("origin") !== new URL(request.url).origin)
            return fail(403, "來源驗證失敗");
          let recovery = await recoverCourseBagCheckout(checkoutId, draft.data.id);
          // A prepared plan can survive a server interruption before booking
          // settlement. Only the original request may resume the locked RPC.
          if (recovery.status === 404 && process.env.COURSE_BAG_FORMAL_SETTLEMENT_ENABLED === "true") {
            const prior = await recovery.clone().json();
            if (prior.error === "CHECKOUT_NOT_ENROLLED") {
              const resumed = await settleFirstCourseBagCheckout(draftId,expectedUpdatedAt,checkoutId,undefined);
              if (resumed.status !== 200)
                return fail(503, "福袋結帳未完成，請使用原結帳單核對");
              recovery = await recoverCourseBagCheckout(checkoutId, draft.data.id);
            }
          }
          if (!recovery.ok)
            return fail(recovery.status, "福袋交易待確認，請使用原結帳單重試");
          const redeemed = await recovery.json();
          const read = await admin.rpc("course_bag_read_recovered_checkout", {
            p_checkout: checkoutId, p_receipt: redeemed.receiptId,
          });
          if (read.error || !read.data) return fail(503, "福袋收據暫時無法讀取，請重試");
          const bundle = commerceBundleFromRemoteJson(read.data);
          return withCustomerConfirmation(NextResponse.json({ bundle }, { headers: { "Cache-Control": "private, no-store" } }),draftId);
        }
      }
      const payments = draft.data?.id
        ? await booking.from("checkout_payments").select("method, amount_minor").eq("checkout_draft_id", draft.data.id)
        : { data: null, error: draft.error };
      if (draft.error || payments.error || !draft.data?.id) {
        if (trial) return fail(503, "體驗價結帳未完成，請重新整理後再試，先不要收款。");
        const bundle = await proxyRpc(COMMERCE_SETTLE_RPC, {
          p_checkout_app_id: draftId,
          p_expected_updated_at: expectedUpdatedAt,
        });
      await grantSettledBookingSpend(draftId);
        return withCustomerConfirmation(NextResponse.json({ bundle }, { headers: { "Cache-Control": "private, no-store" } }),draftId);
      }
      const stored = storedValueAmount(
        (payments.data ?? []).map((row) => ({ method: row.method, amount: Number(row.amount_minor) })),
      );
      if (stored === null) return fail(400, "付款金額不可為 0");
      if ((payments.data ?? []).some((row) => row.method === "PACKAGE")) return fail(409, "此付款方式目前尚未開放");
      // 體驗價：扣儲值金前先驗草稿版本／已結帳／資格，擋下時尚未扣款。
      if (trial) await assertTrialCheckoutReady({ draftId, expectedUpdatedAt });
      // Half-completed guard: a stored-value debit for this draft may
      // already be posted in Finance while the Booking draft is still open
      // (cross-database settle). If staff then changed the payment method
      // or amount, settling now would collect twice. Fail closed unless
      // the current stored-value amount matches the posted debit exactly;
      // a matching retry replays the idempotent debit and only finishes
      // the Booking receipt.
      {
        const source = await readBookingCheckoutSource(draftId);
        const finance = source ? createBeautyOsFinanceClient() : null;
        if (source && finance) {
          const financeOrg = await finance.from("organizations")
            .select("id").eq("app_id", source.organizationAppId).maybeSingle();
          if (financeOrg.error) {
            return fail(503, "暫時無法確認是否已收款，請勿重複收款，稍後再試。");
          }
          if (financeOrg.data?.id) {
            const debits = await finance.from("stored_value_ledger_entries")
              .select("amount_delta_minor")
              .eq("organization_id", financeOrg.data.id)
              .eq("type", "PAYMENT")
              .eq("effect_key", storedValueEffectKey(source.checkoutAppId));
            if (debits.error || !Array.isArray(debits.data)) {
              return fail(503, "暫時無法確認是否已收款，請勿重複收款，稍後再試。");
            }
            const posted = debits.data.reduce(
              (sum: number, row: { amount_delta_minor: number }) =>
                sum - Number(row.amount_delta_minor || 0),
              0,
            );
            if (posted > 0 && posted !== stored) {
              return fail(409, "這張單已用儲值金收款、結帳單待完成：請把付款方式改回原儲值金金額再完成結帳，先不要用其他方式重複收款，也不要作廢已收款紀錄。");
            }
          }
        }
      }
      if (stored > 0) {
        const source = await readBookingCheckoutSource(draftId);
        if (!source) return fail(404, "找不到結帳資料");
        const identity = await getAuthenticatedStaffMembership({ organizationId: source.organizationAppId });
        if (identity.status === "unauthenticated") return fail(401, "沒有權限結帳");
        if (identity.status !== "ok" || !canCheckout(identity.membership)) return fail(403, "沒有權限結帳");
        const actor = await getServerStaffAuthUser();
        if (!actor || actor.id !== identity.membership.authUserId) return fail(403, "沒有權限結帳");
        const admin = createServiceRoleClient();
        if (!admin) return fail(503, "目前無法完成結帳，請稍後再試");
        const effectKey = storedValueEffectKey(source.checkoutAppId);
        const receiptArgs = {
          p_organization_id: source.organizationId,
          p_checkout_app_id: source.checkoutAppId,
          p_source_customer_key: source.sourceCustomerKey,
          p_amount_minor: stored,
          p_effect_key: effectKey,
        };
        checkoutStage = "settle_stored_value";
        await completeStoredValueDebit({
          expectedEffectKey: effectKey,
          claim: async () => {
            const claim = await admin.rpc("claim_stored_value_debit_receipt", receiptArgs);
            if (claim.error) {
              if (receiptInstallIsMissing(claim.error)) throw new Error("此付款方式目前尚未開放");
              throw new Error("目前無法完成結帳，請稍後再試");
            }
            if (claim.data !== "PENDING" && claim.data !== "POSTED") throw new Error("儲值金收據無法確認");
            return claim.data;
          },
          debit: () => callBookingSourceCheckout("settle_booking_source_checkout", {
            organizationAppId: source.organizationAppId,
            sourceCustomerKey: source.sourceCustomerKey,
            checkoutAppId: source.checkoutAppId,
            locationAppId: source.locationAppId,
            amount: stored,
            staffId: identity.membership.userId,
          }),
          commit: async () => {
            const committed = await admin.rpc("commit_stored_value_debit_receipt", receiptArgs);
            if (committed.error || committed.data !== "POSTED") {
              throw new Error("儲值金扣款尚未對上收據，請再試一次");
            }
          },
          abandon: async () => {
            const abandoned = await admin.rpc("abandon_stored_value_debit_receipt", receiptArgs);
            if (abandoned.error || abandoned.data !== "FAILED") {
              throw new Error("目前無法完成結帳，請稍後再試");
            }
          },
        });
      }
      const settleBooking = trial
        ? settleTrialCheckout({ draftId, expectedUpdatedAt, versionPrechecked: true })
        : proxyRpc(COMMERCE_SETTLE_RPC, {
            p_checkout_app_id: draftId,
            p_expected_updated_at: expectedUpdatedAt,
          });
      const bundle = await settleBooking.catch((error: unknown) => {
        // Stored-value debit posts in Finance before the Booking draft
        // settles. If the Booking side then fails, say so plainly: the
        // money may already be collected and staff must not collect
        // again or void the Finance receipt while reconciling.
        if (stored > 0 && error instanceof Error) {
          throw new Error(
            `儲值金可能已扣款，但結帳單尚未完成：${error.message.replaceAll("重新整理", "重新確認")} 請回待結帳確認「已收款待完成」狀態，先不要重複收款。`,
          );
        }
        throw error;
      });
      await grantSettledBookingSpend(draftId);
      return withCustomerConfirmation(NextResponse.json({ bundle }, { headers: { "Cache-Control": "private, no-store" } }),draftId);
    }
    return fail(400, "目前無法完成結帳，請稍後再試");
  } catch (error: unknown) {
    const message = toCommerceUserMessage(error);
    // Diagnostics contain only the action/stage and a fixed error category.
    // Never log customer identifiers, payment payloads or raw RPC messages.
    const category = error instanceof Error && error.message.includes("必須先完成顧客身分對應")
      ? "source_link_not_resolved"
      : error instanceof Error && error.message.includes("顧客帳號無效")
        ? "finance_customer_mismatch"
        : "other_checkout_failure";
    console.error("[commerce/checkout] failed", { action: action === "save" || action === "settle" || action === "hydrate" ? action : "unknown", stage: checkoutStage, category });
    const status = message === "沒有權限結帳" ? 403 : message === "找不到結帳資料" ? 404 : 409;
    return fail(status, message);
  }
}
