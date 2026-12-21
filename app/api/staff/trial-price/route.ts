import { NextResponse } from "next/server";
import { parseTrialTotalLimit } from "@/lib/trial-price/shared";
import {
  TrialPriceError,
  applyTrialPriceMode,
  getTrialPriceSettings,
  getTrialPriceStatusForDraft,
  saveTrialPriceSettings,
} from "@/lib/trial-price/server";

export const dynamic = "force-dynamic";

function fail(status: number, message: string) {
  return NextResponse.json(
    { message },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}

function ok(body: Record<string, unknown>) {
  return NextResponse.json(body, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

function handleError(error: unknown) {
  if (error instanceof TrialPriceError) return fail(error.status, error.message);
  console.error("[trial-price] route_failed");
  return fail(503, "體驗價目前無法使用，請稍後再試");
}

/** 全店共用總次數讀取（服務項目頁上方，OWNER / MANAGER）。 */
export async function GET(request: Request) {
  const organizationId = new URL(request.url).searchParams.get("organizationId")?.trim() ?? "";
  if (!organizationId) return fail(400, "找不到店家資料");
  try {
    return ok(await getTrialPriceSettings(organizationId));
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return fail(403, "來源驗證失敗");
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "體驗價請求不正確");
  }
  try {
    if (body.action === "save_settings") {
      const organizationId =
        typeof body.organizationId === "string" ? body.organizationId.trim() : "";
      const totalLimit = parseTrialTotalLimit(body.totalLimit);
      if (!organizationId) return fail(400, "找不到店家資料");
      if (totalLimit == null) return fail(400, "總次數請填 0 到 999 的整數");
      return ok(await saveTrialPriceSettings({ organizationAppId: organizationId, totalLimit }));
    }
    if (body.action === "status") {
      const draftId = typeof body.draftId === "string" ? body.draftId.trim() : "";
      if (!draftId) return fail(400, "找不到結帳資料");
      return ok({ status: await getTrialPriceStatusForDraft(draftId) });
    }
    if (body.action === "apply") {
      const draftId = typeof body.draftId === "string" ? body.draftId.trim() : "";
      const expectedUpdatedAt =
        typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
      const mode = body.mode === "trial" || body.mode === "original" ? body.mode : null;
      if (!draftId || !expectedUpdatedAt || !mode) {
        return fail(400, "體驗價請求不正確，請重新整理後再試");
      }
      return ok(await applyTrialPriceMode({ draftId, expectedUpdatedAt, mode }));
    }
    return fail(400, "體驗價請求不正確");
  } catch (error) {
    return handleError(error);
  }
}
