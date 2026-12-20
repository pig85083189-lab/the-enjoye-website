import { canManageShop } from "@/lib/staff-auth/operational-capabilities";
import {
  SHOP_CATEGORY_ICON_IMAGE_PATH,
  SHOP_CATEGORY_ICON_MAX_BYTES,
} from "@/lib/shop/shop-style";
import { sameOrigin, shopReject, shopResponse, shopScope } from "@/lib/shop/server";

export const dynamic = "force-dynamic";

/**
 * 商城分類圖示圖片上傳 (OWNER/MANAGER, canManageShop — same gate as the
 * banner upload; permission is not widened).
 *
 * Reuses the existing Finance storage bucket `special-activity-media`
 * (no new bucket or SQL), under a shop-only prefix
 * {organization_id}/shop-category-icons/... so the public proxy
 * (/api/public/shop-category-icon-image) can serve category icons
 * without exposing activity media or banners. Returns the public proxy
 * URL to store as categories[].iconImageUrl in shopStyle; the emoji in
 * categories[].icon stays as the fallback. Square transparent PNG
 * 256x256 is recommended in the UI; png/jpg/webp/gif up to 1 MB here.
 */
const bucket = "special-activity-media";
const types: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export async function POST(request: Request) {
  if (!sameOrigin(request)) return shopReject("無效的請求來源", 403);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return shopReject("圖片格式錯誤", 400);
  }
  const context = await shopScope(form.get("organizationId"), canManageShop);
  if (context instanceof Response) return context;
  const { db, org } = context;

  const file = form.get("file");
  if (
    !(file instanceof File) ||
    !types[file.type] ||
    file.size < 1 ||
    file.size > SHOP_CATEGORY_ICON_MAX_BYTES
  ) {
    return shopReject(
      "圖示圖片限 png／jpg／webp／gif，1 MB 以內（建議正方形透明 PNG 256×256）",
      400,
    );
  }
  const path = `${org}/shop-category-icons/${crypto.randomUUID()}.${types[file.type]}`;
  const uploaded = await db.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (uploaded.error) {
    return shopReject("圖示圖片上傳失敗，請稍後再試；已儲存的圖示不受影響。", 503);
  }
  const origin = new URL(request.url).origin;
  return shopResponse({
    path,
    imageUrl: `${origin}${SHOP_CATEGORY_ICON_IMAGE_PATH}?path=${encodeURIComponent(path)}`,
  });
}
