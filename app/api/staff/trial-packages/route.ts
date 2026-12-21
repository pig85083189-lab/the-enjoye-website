import { NextResponse } from "next/server";
import {
  TrialPriceError,
  listTrialPackages,
  saveTrialPackage,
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
  console.error("[trial-packages] route_failed");
  return fail(503, "體驗套餐目前無法使用，請稍後再試");
}

/** 體驗套餐列表（服務項目→體驗套餐分頁，OWNER / MANAGER）。 */
export async function GET(request: Request) {
  const organizationId =
    new URL(request.url).searchParams.get("organizationId")?.trim() ?? "";
  if (!organizationId) return fail(400, "找不到店家資料");
  try {
    return ok(await listTrialPackages(organizationId));
  } catch (error) {
    return handleError(error);
  }
}

/** 新增／編輯體驗套餐：服務與包含課程一起寫，失敗不留半套。 */
export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return fail(403, "來源驗證失敗");
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "體驗套餐請求不正確");
  }
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  if (!organizationId) return fail(400, "找不到店家資料");
  const componentServiceIds = Array.isArray(body.componentServiceIds)
    ? body.componentServiceIds.filter(
        (id): id is string => typeof id === "string",
      )
    : [];
  try {
    return ok(
      await saveTrialPackage({
        organizationAppId: organizationId,
        serviceId:
          typeof body.serviceId === "string" && body.serviceId.trim()
            ? body.serviceId.trim()
            : undefined,
        name: typeof body.name === "string" ? body.name : "",
        componentServiceIds,
        durationMinutes:
          typeof body.durationMinutes === "number" ? body.durationMinutes : NaN,
        priceMinor: typeof body.priceMinor === "number" ? body.priceMinor : NaN,
        trialPriceEnabled: body.trialPriceEnabled === true,
        trialPriceMinor:
          typeof body.trialPriceMinor === "number" ? body.trialPriceMinor : null,
        isActive: body.isActive !== false,
      }),
    );
  } catch (error) {
    return handleError(error);
  }
}
