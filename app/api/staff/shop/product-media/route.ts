import { canManageShop } from "@/lib/staff-auth/operational-capabilities";
import { shopProductImageUrl } from "@/lib/shop/product-image-url";
import { sameOrigin, shopReject, shopResponse, shopScope } from "@/lib/shop/server";

export const dynamic = "force-dynamic";

/**
 * 商城商品圖片上傳 (OWNER/MANAGER, canManageShop — same gate as the
 * banner / category-icon uploads; permission is not widened).
 *
 * Reuses the existing Finance storage bucket `special-activity-media`
 * (no new bucket or SQL), under a shop-only prefix
 * {organization_id}/shop-product-images/... so the public proxy
 * (/api/public/shop-product-image) can serve product images without
 * exposing activity media, banners or icons. Returns the public proxy
 * URL; the product form fills it into 商品圖片網址 and the existing
 * product save stores it as products.image_url, which the member shop
 * already renders on the product card / detail.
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
    return shopReject("商品圖片限 png／jpg／webp／gif，3 MB 以內", 400);
  }
  const path = `${org}/shop-product-images/${crypto.randomUUID()}.${types[file.type]}`;
  const uploaded = await db.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (uploaded.error) {
    return shopReject("商品圖片上傳失敗，請稍後再試；已儲存的商品圖片不受影響。", 503);
  }
  // Never the request origin: deployment / preview domains are
  // SSO-protected, so a URL built on them shows in the backend for a
  // signed-in staff member but not in the member shop. Always return
  // the public production alias.
  return shopResponse({
    path,
    imageUrl: shopProductImageUrl(path),
  });
}
