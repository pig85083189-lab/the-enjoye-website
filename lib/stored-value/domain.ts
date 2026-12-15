/**
 * Stored value domain — Phase 4.9B.
 * Balance = SUM(ledger amountDelta). Never mutate a balance field.
 */

export type StoredValueAccountStatus = "ACTIVE" | "SUSPENDED" | "CLOSED";

export type StoredValueLedgerType =
  | "TOP_UP"
  | "PAYMENT"
  | "ADJUSTMENT"
  | "REVERSAL";

export interface StoredValueAccount {
  id: string;
  organizationId: string;
  customerId: string;
  currency: string;
  status: StoredValueAccountStatus;
  createdAt: string;
  updatedAt: string;
}

export interface StoredValueLedgerEntry {
  id: string;
  organizationId: string;
  accountId: string;
  customerId: string;
  type: StoredValueLedgerType;
  amountDelta: number;
  transactionId?: string;
  appointmentId?: string;
  locationId?: string;
  reason?: string;
  effectKey?: string;
  reversesEntryId?: string;
  createdByStaffId: string;
  createdAt: string;
}

export const STORED_VALUE_LEDGER_TYPE_LABEL: Record<StoredValueLedgerType, string> = {
  TOP_UP: "儲值",
  PAYMENT: "消費",
  ADJUSTMENT: "調整",
  REVERSAL: "作廢回沖",
};

/**
 * The manual top-up API / RPC record CREDIT_CARD / BANK_TRANSFER, while
 * checkout UI payment methods are CARD / TRANSFER. Sending the UI value
 * verbatim is rejected, so map at the boundary.
 */
export type StoredValueManualReceiptMethod =
  | "CASH"
  | "CREDIT_CARD"
  | "BANK_TRANSFER"
  | "OTHER";

export function storedValueManualReceiptMethod(
  method: string,
): StoredValueManualReceiptMethod | null {
  switch (method) {
    case "CASH":
    case "OTHER":
      return method;
    case "CARD":
    case "CREDIT_CARD":
      return "CREDIT_CARD";
    case "TRANSFER":
    case "BANK_TRANSFER":
      return "BANK_TRANSFER";
    default:
      return null;
  }
}
