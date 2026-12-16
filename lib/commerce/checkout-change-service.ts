import type { CheckoutDraft } from "./domain";

/**
 * 結帳換課程品項的資格判斷（純函式，面板與測試共用）。
 * 只允許單一主課程的療程結帳更換；商品／套票購買／儲值入帳
 * 混在同一張單時不換，避免金額與權益被孤兒化。加購（CUSTOM）
 * 可以保留，換課後付款與折扣會被清空，員工重新確認。
 */
export type ChangeServiceEligibility =
  | { ok: true }
  | { ok: false; reason: string };

export function checkoutChangeServiceEligibility(
  draft: Pick<CheckoutDraft, "status" | "items"> | null | undefined,
): ChangeServiceEligibility {
  if (!draft) return { ok: false, reason: "結帳資料尚未載入" };
  if (draft.status !== "OPEN" && draft.status !== "READY") {
    return { ok: false, reason: "已完成的結帳不能換課程" };
  }
  const services = draft.items.filter((row) => row.type === "SERVICE");
  if (services.length === 0) {
    return { ok: false, reason: "這張單沒有課程品項" };
  }
  if (services.length > 1) {
    return { ok: false, reason: "多課程結帳暫不能在此換課程，請通知主管" };
  }
  if (services[0].quantity !== 1) {
    return { ok: false, reason: "課程數量不是 1，暫不能在此換課程" };
  }
  if (
    draft.items.some(
      (row) =>
        row.type === "PRODUCT" ||
        row.type === "PACKAGE_PURCHASE" ||
        row.type === "STORED_VALUE_TOP_UP",
    )
  ) {
    return {
      ok: false,
      reason: "這張單有商品／套票／儲值品項，不能在此換課程",
    };
  }
  return { ok: true };
}

export type ChangeServiceOption = {
  id: string;
  appId: string;
  name: string;
  durationMinutes: number;
  priceMinor: number;
};

/** 搜尋過濾：名稱包含關鍵字（不分大小寫），空白關鍵字回傳全部。 */
export function filterChangeServiceOptions(
  options: ChangeServiceOption[],
  query: string,
): ChangeServiceOption[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return options;
  return options.filter((option) =>
    option.name.toLowerCase().includes(keyword),
  );
}
