import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";

/**
 * Public read-only shop category icon image.
 *
 * Icon uploads live in the private Finance bucket
 * `special-activity-media` under {organization_id}/shop-category-icons/...;
 * shopStyle categories[].iconImageUrl points here so the member site can
 * render the image directly. Only the shop-category-icons prefix is
 * served — banners and activity media in the same bucket stay behind
 * their own routes. The path is an unguessable UUID file name and
 * category icons are public shop artwork by design. Redirects to a
 * short-lived signed URL.
 */
const bucket = "special-activity-media";
const iconPathPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/shop-category-icons\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/i;

export async function GET(request: Request) {
  const path = new URL(request.url).searchParams.get("path") ?? "";
  if (!iconPathPattern.test(path)) {
    return Response.json({ error: "圖片路徑錯誤" }, { status: 400 });
  }
  const db = createBeautyOsFinanceClient();
  if (!db) {
    return Response.json({ error: "圖片暫時無法讀取" }, { status: 503 });
  }
  const signed = await db.storage.from(bucket).createSignedUrl(path, 3600);
  if (signed.error || !signed.data?.signedUrl) {
    return Response.json({ error: "圖片讀取失敗" }, { status: 404 });
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: signed.data.signedUrl,
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
