/**
 * 客人編號是 Finance 會員編號時，預約／療程遠端讀取會對不到 Booking
 * 客人（Unmapped）。這裡向伺服器查主管確認的客人連結，拿到店內／
 * 預約來源編號後重讀；查不到就回白話訊息，不把英文技術錯誤給員工看。
 */
export const CUSTOMER_NOT_LINKED_MESSAGE =
  "這位客人尚未與預約紀錄連結，暫時看不到紀錄。請主管在結帳票券區完成客人連結後再試。";

export function isUnmappedCustomerError(error: unknown): boolean {
  return error instanceof Error && /Unmapped customer/i.test(error.message);
}

export async function resolveBookingCustomerKey(customerId: string): Promise<string | null> {
  try {
    const res = await fetch(
      `/api/staff/customers/resolve-booking-key?customerId=${encodeURIComponent(customerId)}`,
      { cache: "no-store" },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { bookingCustomerKey?: unknown };
    return typeof data.bookingCustomerKey === "string" && data.bookingCustomerKey
      ? data.bookingCustomerKey
      : null;
  } catch {
    return null;
  }
}

/** 先以原編號讀；對不到客人時查連結反查編號重讀一次。 */
export async function readWithLinkedCustomerKey<T>(
  customerId: string,
  read: (key: string) => Promise<T>,
): Promise<T> {
  try {
    return await read(customerId);
  } catch (error) {
    if (!isUnmappedCustomerError(error)) throw error;
    const linkedKey = await resolveBookingCustomerKey(customerId);
    if (!linkedKey || linkedKey === customerId) {
      throw new Error(CUSTOMER_NOT_LINKED_MESSAGE);
    }
    try {
      return await read(linkedKey);
    } catch (retryError) {
      if (isUnmappedCustomerError(retryError)) {
        throw new Error(CUSTOMER_NOT_LINKED_MESSAGE);
      }
      throw retryError;
    }
  }
}
