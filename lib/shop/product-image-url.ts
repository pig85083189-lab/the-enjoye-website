/**
 * Public origin for shop product images.
 *
 * The backend's Vercel deployment / preview / git-branch domains are
 * SSO-protected (all_except_custom_domains): they load for a signed-in
 * staff member in the backend, but the member shop (and guests) cannot
 * load them. Only the production alias below is public, so uploaded
 * product image URLs must always be built on it — never on the request
 * origin, which is whatever domain the staff member happened to open
 * the backend on.
 */
export const SHOP_PRODUCT_IMAGE_PUBLIC_ORIGIN =
  "https://the-enjoye-website.vercel.app";

export const SHOP_PRODUCT_IMAGE_PATH = "/api/public/shop-product-image";

/** Absolute public proxy URL for an uploaded product image path. */
export function shopProductImageUrl(path: string): string {
  return `${SHOP_PRODUCT_IMAGE_PUBLIC_ORIGIN}${SHOP_PRODUCT_IMAGE_PATH}?path=${encodeURIComponent(path)}`;
}

/**
 * Point a stored shop-product-image URL at the public production alias.
 *
 * Repairs URLs saved while the backend was opened on a deployment /
 * preview / git-branch domain (the-enjoye-website-*.vercel.app) and
 * relative proxy paths. Anything else — external image URLs the staff
 * pasted themselves, other paths, unparseable values — is returned
 * trimmed but otherwise untouched.
 */
export function normalizeShopProductImageUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (
    trimmed === SHOP_PRODUCT_IMAGE_PATH ||
    trimmed.startsWith(`${SHOP_PRODUCT_IMAGE_PATH}?`)
  ) {
    return `${SHOP_PRODUCT_IMAGE_PUBLIC_ORIGIN}${trimmed}`;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if (url.pathname !== SHOP_PRODUCT_IMAGE_PATH) return trimmed;
  const host = url.hostname.toLowerCase();
  const isBackendHost =
    host === "the-enjoye-website.vercel.app" ||
    (host.startsWith("the-enjoye-website-") && host.endsWith(".vercel.app"));
  if (!isBackendHost) return trimmed;
  return `${SHOP_PRODUCT_IMAGE_PUBLIC_ORIGIN}${url.pathname}${url.search}`;
}
