import { canManageShop } from "@/lib/staff-auth/operational-capabilities";
import { SHOP_BANNER_IMAGE_PATH } from "@/lib/shop/shop-style";
import { sameOrigin, shopReject, shopResponse, shopScope } from "@/lib/shop/server";

export const dynamic = "force-dynamic";

/**
 * 商城橫幅輪播圖上傳 (OWNER/MANAGER).
 *
 * Reuses the existing Finance storage bucket `special-activity-media`
 * (same bucket as activity covers / carousel images, so no new bucket or
 * SQL), under a shop-only prefix {organization_id}/shop-banners/... so
 * the public proxy (/api/public/shop-banner-image) can serve banner
 * images without exposing activity media. Returns the public proxy URL
 * to store as banners[].imageUrl in shopStyle.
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
    file.size > 3 * 1024 * 1024
  ) {
    return shopReject("圖片限 png／jpg／webp／gif，3 MB 以內", 400);
  }
  const path = `${org}/shop-banners/${crypto.randomUUID()}.${types[file.type]}`;
  const uploaded = await db.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (uploaded.error) {
    return shopReject("橫幅圖上傳失敗，請稍後再試；已儲存的橫幅不受影響。", 503);
  }
  const origin = new URL(request.url).origin;
  return shopResponse({
    path,
    imageUrl: `${origin}${SHOP_BANNER_IMAGE_PATH}?path=${encodeURIComponent(path)}`,
  });
}
