import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { resolveAppearanceUpload } from "@/lib/tickets/ticket-appearance";

export const dynamic = "force-dynamic";

/**
 * 活動外觀封面圖上傳／預覽。
 * 沿用既有 storage bucket special-activity-media，但路徑依店家組織分開
 * （{organization_id}/appearance/...），不硬編碼任何一家店。
 * 舊外觀設計的素材路徑與舊 media API 不受影響。
 * 會員站讀 appearance.coverPath 後，需在伺服器端用同一 bucket 換 signed URL。
 *
 * 遊戲區背景圖另外支援 gif／動態 webp／mp4／webm（kind=gameBackground）：
 * 影片上限 10 MB、gif/webp 5 MB、png/jpg 3 MB。Vercel 函式 request body
 * 上限約 4.5 MB，所以遊戲區背景改走 signed upload URL 由瀏覽器直傳
 * Supabase Storage（先 POST JSON 拿 signedUrl，再 PUT 檔案），不經本 route
 * 轉傳檔案本體。其他背景（封面／輪播／輪盤）維持原本 multipart 上傳、
 * png/jpg/webp/gif 3 MB 不變。
 */
const bucket = "special-activity-media";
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

  // 遊戲區背景圖：先驗種類／宣告大小，再發 signed upload URL 直傳。
  // 宣告大小只是第一道檢查，bucket 本身的上限是最後防線；
  // 路徑由伺服器產生（自己店 appearance/ 下），店家不能指定別店路徑。
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    let body: { kind?: unknown; fileName?: unknown; mimeType?: unknown; size?: unknown };
    try {
      body = await req.json();
    } catch {
      return reply({ error: "上傳資料格式錯誤" }, 400);
    }
    if (body.kind !== "gameBackground")
      return reply({ error: "上傳資料格式錯誤" }, 400);
    const resolved = resolveAppearanceUpload(
      {
        type: typeof body.mimeType === "string" ? body.mimeType : "",
        name: typeof body.fileName === "string" ? body.fileName : "",
      },
      true,
    );
    if (!resolved)
      return reply(
        { error: "遊戲區背景圖限 png／jpg／webp／gif／mp4／webm" },
        400,
      );
    const size = typeof body.size === "number" ? body.size : 0;
    if (!Number.isFinite(size) || size < 1 || size > resolved.maxBytes)
      return reply(
        {
          error: "遊戲區背景圖太大：影片限 10 MB、gif／webp 限 5 MB、png／jpg 限 3 MB 以內",
        },
        400,
      );
    const path = `${orgId}/appearance/${crypto.randomUUID()}.${resolved.extension}`;
    const signed = await db.storage.from(bucket).createSignedUploadUrl(path);
    if (signed.error || !signed.data)
      return reply(
        { error: "上傳失敗。先用圖片／影片網址，儲存外觀不受影響。" },
        503,
      );
    return reply({ path, signedUrl: signed.data.signedUrl, mimeType: resolved.mimeType });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return reply({ error: "圖片格式錯誤" }, 400);
  }
  const file = form.get("file");
  const resolved =
    file instanceof File
      ? resolveAppearanceUpload({ type: file.type, name: file.name }, false)
      : null;
  if (!(file instanceof File) || !resolved || file.size < 1 || file.size > resolved.maxBytes)
    return reply({ error: "圖片限 png／jpg／webp／gif，3 MB 以內" }, 400);
  const path = `${orgId}/appearance/${crypto.randomUUID()}.${resolved.extension}`;
  const uploaded = await db.storage
    .from(bucket)
    .upload(path, file, { contentType: resolved.mimeType, upsert: false });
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
    !/^[0-9a-f-]{36}\.(png|jpg|webp|gif|mp4|webm)$/.test(path.slice(prefix.length))
  )
    return reply({ error: "圖片路徑錯誤" }, 400);
  const signed = await db.storage.from(bucket).createSignedUrl(path, 3600);
  if (signed.error) return reply({ error: "圖片讀取失敗" }, 404);
  return NextResponse.redirect(signed.data.signedUrl, 302);
}
