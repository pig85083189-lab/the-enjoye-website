import type { Product } from "./domain";
import type { InventoryMovement } from "@/lib/inventory/domain";

const endpoint = "/api/staff/products";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "正式商品操作未完成");
  return data;
}

export function loadFormalProducts(organizationId: string) {
  return request<{ products: Product[]; movements: InventoryMovement[] }>(
    endpoint + "?organizationId=" + encodeURIComponent(organizationId),
  );
}

export function writeFormalProduct(organizationId: string, body: object) {
  return request<{ id: string }>(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ organizationId, ...body }),
  });
}
