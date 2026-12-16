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
import { createClient } from "@/lib/supabase/server";
import { ensureConfirmationForDraft } from "@/lib/customer-confirmation/server";
import { planVoidedHydrateRepair } from "@/lib/commerce/checkout-void-reopen";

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
  // no_transaction / missing_customer_app_id instead of silence.
  const log = { outcome: outcome.code, errorCode: outcome.errorCode ?? null };
  if (
    outcome.code === "created" ||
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

/**
 * 作廢後重新結帳：voiding flips the transaction to VOIDED but leaves the
 * checkout draft COMPLETED, so hydrate hands back a settled-looking
 * bundle and the panel locks on「已結帳」. When the bundle's only
 * transaction is VOIDED, reopen that draft (tender cleared, staff must
 * re-pick the payment method) and re-hydrate for a fresh revision, so
 * save/settle produce a new receipt and a new customer confirmation.
 * Fail-closed: any doubt (a COMPLETED transaction still exists, a read
 * or write fails) returns the original bundle, and the panel stays
 * read-only with a plain「先不要收款」notice instead of collecting
 * against a draft the settle RPC would reject.
 */
async function repairVoidedHydrateBundle(
  bundle: CommerceBundle,
  appointmentId: string,
  treatmentId: string,
): Promise<CommerceBundle> {
  const plan = planVoidedHydrateRepair({
    draftStatus: bundle.draft.status,
    transactionStatus: bundle.transaction?.status,
  });
  if (plan !== "reopen_completed_draft") return bundle;
  const admin = createServiceRoleClient();
  if (!admin) return bundle;
  const draftRow = await admin
    .from("checkout_drafts")
    .select("id,status")
    .eq("app_id", bundle.draft.id)
    .maybeSingle();
  if (draftRow.error || !draftRow.data?.id || draftRow.data.status !== "COMPLETED") {
    return bundle;
  }
  const completed = await admin
    .from("transactions")
    .select("id")
    .eq("checkout_draft_id", draftRow.data.id)
    .eq("status", "COMPLETED")
    .limit(1);
  if (completed.error || (completed.data?.length ?? 0) > 0) return bundle;
  const cleared = await admin
    .from("checkout_payments")
    .delete()
    .eq("checkout_draft_id", draftRow.data.id);
  if (cleared.error) return bundle;
  const reopened = await admin
    .from("checkout_drafts")
    .update({ status: "OPEN" })
    .eq("id", draftRow.data.id)
    .eq("status", "COMPLETED")
    .select("id");
  if (reopened.error || !reopened.data?.length) return bundle;
  try {
    const fresh = await proxyRpc(COMMERCE_HYDRATE_RPC, {
      p_appointment_app_id: appointmentId,
      p_treatment_app_id: treatmentId,
    });
    if (fresh.draft.status === "COMPLETED") return bundle;
    return {
      ...fresh,
      // Keep the voided receipt on the bundle only so the panel can
      // show「原單已作廢，可以重新結帳」; it never settles the panel.
      transaction:
        fresh.transaction?.status === "COMPLETED"
          ? fresh.transaction
          : bundle.transaction,
    };
  } catch {
    return bundle;
  }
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
      let bundle = await proxyRpc(COMMERCE_HYDRATE_RPC, {
        p_appointment_app_id: appointmentId,
        p_treatment_app_id: treatmentId,
      });
      const actor = await getServerStaffAuthUser();
      const source = await readBookingCheckoutSource(bundle.draft.id);
      if (actor && source) {
        const identity = await getAuthenticatedStaffMembership({ organizationId: source.organizationAppId });
        if (identity.status === "ok" && canCheckout(identity.membership)) {
          bundle = await repairVoidedHydrateBundle(bundle, appointmentId, treatmentId);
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
    const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
    if (!draftId || !expectedUpdatedAt) return fail(400, "目前無法完成結帳，請稍後再試");

    if (action === "save") {
      const payments = Array.isArray(body.payments) ? (body.payments as PaymentInput[]) : [];
      const discounts = Array.isArray(body.discounts) ? body.discounts : [];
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
      if(body.activityWallet!==undefined&&(body.activityAward!==undefined||body.courseBag!==undefined||body.packageComponents!==undefined))
        return fail(400,"請選擇一種優惠流程");
      const wallet=await settleActivityCourseWallet(draftId,expectedUpdatedAt,body.activityWallet,
         request.headers.get("origin")===new URL(request.url).origin);
      if(wallet)return withCustomerConfirmation(wallet,draftId);
      if(body.packageComponents!==undefined&&(body.activityAward!==undefined||body.courseBag!==undefined))
        return fail(400,"請選擇一種優惠流程");
      if(body.packageComponents!==undefined||packageComponentsEnabled()){
        if(request.headers.get("origin")!==new URL(request.url).origin)return fail(403,"來源驗證失敗");
        const result=await settlePackageComponents(draftId,expectedUpdatedAt,body.packageComponents);
        if(result)return withCustomerConfirmation(result,draftId);
      }
      if (body.activityAward !== undefined && (!treatmentAwardsEnabled || body.courseBag !== undefined))
        return fail(409, "療程中獎權益目前無法收款");
      if (treatmentAwardsEnabled) {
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
      const bundle = await proxyRpc(COMMERCE_SETTLE_RPC, {
        p_checkout_app_id: draftId,
        p_expected_updated_at: expectedUpdatedAt,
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
