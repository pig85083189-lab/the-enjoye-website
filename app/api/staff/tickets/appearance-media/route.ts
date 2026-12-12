import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";

/**
 * 活動外觀封面圖上傳／預覽。
 * 沿用既有 storage bucket special-activity-media，但路徑依店家組織分開
 * （{organization_id}/appearance/...），不硬編碼任何一家店。
 * 舊外觀設計的素材路徑與舊 media API 不受影響。
 * 會員站讀 appearance.coverPath 後，需在伺服器端用同一 bucket 換 signed URL。
 */
const bucket = "special-activity-media";
const types: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

type Db = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

async function authorizedOrg(db: Db) {
  const auth = await getAuthenticatedStaffMembership();
  if (
    auth.status !== "ok" ||
    !auth.membership.isActive ||
    !["OWNER", "MANAGER"].includes(auth.membership.role)
  ) {
    return null;
  }
  const key = auth.membership.organizationId;
  if (uuidPattern.test(key)) return key;
  const found = await db.from("organizations").select("id").eq("app_id", key).maybeSingle();
  if (found.error || !found.data) return null;
  return found.data.id as string;
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin)
    return reply({ error: "無操作權限" }, 403);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const orgId = await authorizedOrg(db);
  if (!orgId) return reply({ error: "無操作權限" }, 403);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return reply({ error: "圖片格式錯誤" }, 400);
  }
  const file = form.get("file");
  if (!(file instanceof File) || !types[file.type] || file.size < 1 || file.size > 3 * 1024 * 1024)
    return reply({ error: "圖片限 png／jpg／webp／gif，3 MB 以內" }, 400);
  const path = `${orgId}/appearance/${crypto.randomUUID()}.${types[file.type]}`;
  const uploaded = await db.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (uploaded.error)
    return reply(
      { error: "上傳失敗。先用圖片網址或封面圖案，儲存外觀不受影響。" },
      503,
    );
  return reply({ path });
}

export async function GET(req: Request) {
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const orgId = await authorizedOrg(db);
  if (!orgId) return reply({ error: "無操作權限" }, 403);
  const path = new URL(req.url).searchParams.get("path") ?? "";
  const prefix = `${orgId}/appearance/`;
  if (
    !path.startsWith(prefix) ||
    !/^[0-9a-f-]{36}\.(png|jpg|webp|gif)$/.test(path.slice(prefix.length))
  )
    return reply({ error: "圖片路徑錯誤" }, 400);
  const signed = await db.storage.from(bucket).createSignedUrl(path, 3600);
  if (signed.error) return reply({ error: "圖片讀取失敗" }, 404);
  return NextResponse.redirect(signed.data.signedUrl, 302);
}
