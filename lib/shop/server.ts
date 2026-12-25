import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { isShopNotEnabledError, SHOP_NOT_ENABLED_MESSAGE } from "./domain";
import {
  logShopDbError,
  shopDbErrorUserMessage,
  type ShopDbErrorContext,
  type ShopDbErrorLike,
} from "./error-logging";

export type ShopDb = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

export const shopResponse = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
export const shopReject = (message: string, status: number, extra?: object) =>
  shopResponse({ error: message, ...extra }, status);

/**
 * Resolve staff identity + Finance organization for shop APIs.
 * Shop data lives in Finance (the-enjoye-beauty-os); the browser/auth client
 * connects to Booking, so every read/write goes through the Finance
 * service-role client here. Fail closed on any doubt.
 */
export async function shopScope(
  organizationId: unknown,
  allowed: (membership: { role: string; isActive: boolean }) => boolean,
) {
  if (typeof organizationId !== "string" || !organizationId || organizationId.length > 100) {
    return shopReject("請選擇組織", 400);
  }
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  if (auth.status !== "ok" || !allowed(auth.membership)) {
    return shopReject("無操作權限", 403);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return shopReject("正式資料庫暫時無法使用", 503);
  const org = await db
    .from("organizations")
    .select("id")
    .eq("app_id", organizationId)
    .maybeSingle();
  if (org.error) {
    return shopDbError(org.error, "無法確認正式組織", {
      operation: "shop_scope.organizations",
    });
  }
  if (!org.data) return shopReject("無法確認正式組織", 409);
  return {
    db,
    org: org.data.id as string,
    actor: auth.membership.userId,
    role: auth.membership.role,
  };
}

/**
 * Every shop DB/RPC failure goes through here: log the de-identified
 * original error (code/message/details/hint, order id prefix only) to
 * the server log for Vercel, and return the plain-language fallback
 * with the error code on screen so staff can screenshot-report it.
 * Settle/cancel logic itself is unchanged; this only stops masking
 * the real cause.
 */
export function shopDbError(
  error: ShopDbErrorLike,
  fallback: string,
  context: ShopDbErrorContext = {},
) {
  const code = logShopDbError(error, context);
  if (
    isShopNotEnabledError(
      error as { code?: string | null; message?: string | null } | null,
    )
  ) {
    return shopReject(
      shopDbErrorUserMessage(SHOP_NOT_ENABLED_MESSAGE, code),
      409,
      { shopNotEnabled: true, errorCode: code },
    );
  }
  return shopReject(shopDbErrorUserMessage(fallback, code), 409, {
    errorCode: code,
  });
}

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(value);

export const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000;

export function sameOrigin(request: Request): boolean {
  return request.headers.get("origin") === new URL(request.url).origin;
}
