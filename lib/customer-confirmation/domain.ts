/**
 * 客人消費確認 (customer consumption confirmation) — shared contract.
 *
 * After staff checkout completes, one PENDING confirmation record is created
 * from the Booking transaction snapshot (課程/美容師/金額/付款/扣堂/儲值）.
 * The customer confirms or flags an issue from the member site; the back
 * office lists 已確認 / 未確認 / 有問題 and month-end beautician performance
 * counts ONLY customer-confirmed records. Pending/issue amounts are listed
 * separately and never enter the performance/salary basis.
 *
 * Storage: Booking Supabase project (knccefcxncglgpmvgqlp) — the customer,
 * appointment beautician and checkout transaction all live there. Finance
 * mirror receipts (stored-value debit mirrors) must NOT create a second
 * confirmation. See supabase/customer_consumption_confirmation.review.sql
 * (workspace copy: 2026-12-16-Booking-客人消費確認.sql). Until that SQL is
 * run and BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED=1, generation is off and
 * checkout behaviour is unchanged.
 */

export const CUSTOMER_CONFIRMATION_SQL_FILE =
  "2026-12-16-Booking-客人消費確認.sql";

export const CUSTOMER_CONFIRMATION_UNAVAILABLE_MESSAGE =
  `客人消費確認尚未啟用：需先在 Booking Supabase 專案執行 ${CUSTOMER_CONFIRMATION_SQL_FILE}` +
  `（一次一支，不要跑在 Finance），並開啟 BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED=1。` +
  `目前不顯示假資料，也不會產生確認紀錄。`;

export type ConfirmationStatus = "PENDING" | "CONFIRMED" | "ISSUE";

export const CONFIRMATION_STATUS_LABEL: Record<ConfirmationStatus, string> = {
  PENDING: "待確認",
  CONFIRMED: "已確認",
  ISSUE: "有問題",
};

export interface ConfirmationItemSnapshot {
  name: string;
  type: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface ConfirmationPaymentSnapshot {
  method: string;
  amountMinor: number;
}

export const CONFIRMATION_PAYMENT_LABEL: Record<string, string> = {
  CASH: "現金",
  CARD: "信用卡",
  TRANSFER: "轉帳",
  OTHER: "其他",
  STORED_VALUE: "儲值金",
  PACKAGE: "套票扣堂",
};

export interface ConsumptionDetailSnapshot {
  transactionNumber: string;
  completedAt: string;
  customerName: string;
  /** 美容師：預約的服務美容師優先；無預約（散客）才用結帳經手人並標明。 */
  beauticianStaffId: string;
  beauticianName: string;
  beauticianSource: "APPOINTMENT" | "CHECKOUT_HANDLER";
  appointmentAppId: string | null;
  items: ConfirmationItemSnapshot[];
  payments: ConfirmationPaymentSnapshot[];
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  /** 扣堂：套票核銷堂數（0 = 本次沒有扣堂）。 */
  packageSessions: number;
  /** 本次以儲值金支付的金額（0 = 沒有用儲值）。 */
  storedValueMinor: number;
}

export interface ConsumptionConfirmation {
  id: string;
  status: ConfirmationStatus;
  customerAppId: string;
  detail: ConsumptionDetailSnapshot;
  issueNote: string | null;
  confirmedAt: string | null;
  createdAt: string;
  /** Source transaction was later voided: shown for audit, excluded from totals. */
  transactionVoided: boolean;
}

/** Booking transaction row shape used to build the snapshot (server read). */
export interface ConfirmationSourceTransaction {
  id: string;
  transaction_number: string;
  status: string;
  subtotal_minor: number;
  discount_total_minor: number;
  total_minor: number;
  created_by_staff_id: string;
  completed_at: string;
  appointment_id: string | null;
  package_redemption: { sessions?: unknown } | null;
  customer: { app_id: string | null; full_name: string | null } | null;
  items: {
    type: string;
    name_snapshot: string;
    quantity: number;
    unit_price_minor: number;
    line_total_minor: number;
    sort_order: number;
  }[];
  payments: { method: string; amount_minor: number }[];
}

export interface ConfirmationAppointmentSnapshot {
  app_id: string | null;
  staff_id: string | null;
  staff_name_snapshot: string | null;
}

const int = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;

export function buildDetailSnapshot(
  tx: ConfirmationSourceTransaction,
  appointment: ConfirmationAppointmentSnapshot | null,
  handlerName: string,
): ConsumptionDetailSnapshot {
  const payments = tx.payments.map((p) => ({
    method: p.method,
    amountMinor: int(p.amount_minor),
  }));
  const beauticianStaffId =
    appointment?.staff_id?.trim() || tx.created_by_staff_id || "";
  const beauticianName =
    appointment?.staff_name_snapshot?.trim() ||
    (appointment?.staff_id ? "" : handlerName) ||
    "未標示美容師";
  return {
    transactionNumber: tx.transaction_number,
    completedAt: tx.completed_at,
    customerName: tx.customer?.full_name?.trim() || "顧客",
    beauticianStaffId,
    beauticianName,
    beauticianSource: appointment?.staff_id
      ? "APPOINTMENT"
      : "CHECKOUT_HANDLER",
    appointmentAppId: appointment?.app_id ?? null,
    items: [...tx.items]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((i) => ({
        name: i.name_snapshot,
        type: i.type,
        quantity: int(i.quantity) || 1,
        unitPriceMinor: int(i.unit_price_minor),
        lineTotalMinor: int(i.line_total_minor),
      })),
    payments,
    subtotalMinor: int(tx.subtotal_minor),
    discountMinor: int(tx.discount_total_minor),
    totalMinor: int(tx.total_minor),
    packageSessions: Math.max(0, int(tx.package_redemption?.sessions)),
    storedValueMinor: payments
      .filter((p) => p.method === "STORED_VALUE")
      .reduce((sum, p) => sum + p.amountMinor, 0),
  };
}

export interface BeauticianConfirmationSummary {
  beauticianStaffId: string;
  beauticianName: string;
  /** 績效/薪水依據：只算客人已確認。 */
  confirmedCount: number;
  confirmedAmountMinor: number;
  /** 薪水依據：已確認紀錄中的課程（SERVICE）金額，不含商品/套票購買等。 */
  confirmedCourseAmountMinor: number;
  confirmedSessions: number;
  confirmedStoredValueMinor: number;
  /** 未確認：另外列，不進績效。 */
  pendingCount: number;
  pendingAmountMinor: number;
  pendingSessions: number;
  /** 有問題：另外列，不進績效，處理完重新待確認。 */
  issueCount: number;
  issueAmountMinor: number;
  issueSessions: number;
}

/**
 * Month-end beautician performance basis. ONLY customer-confirmed records
 * count toward performance/salary; pending and issue records are reported
 * separately per beautician. Voided transactions never count anywhere.
 */
export function summarizeBeauticianPerformance(
  rows: readonly ConsumptionConfirmation[],
): BeauticianConfirmationSummary[] {
  const byStaff = new Map<string, BeauticianConfirmationSummary>();
  for (const row of rows) {
    if (row.transactionVoided) continue;
    const key = row.detail.beauticianStaffId || row.detail.beauticianName;
    let entry = byStaff.get(key);
    if (!entry) {
      entry = {
        beauticianStaffId: row.detail.beauticianStaffId,
        beauticianName: row.detail.beauticianName,
        confirmedCount: 0,
        confirmedAmountMinor: 0,
        confirmedCourseAmountMinor: 0,
        confirmedSessions: 0,
        confirmedStoredValueMinor: 0,
        pendingCount: 0,
        pendingAmountMinor: 0,
        pendingSessions: 0,
        issueCount: 0,
        issueAmountMinor: 0,
        issueSessions: 0,
      };
      byStaff.set(key, entry);
    }
    if (row.status === "CONFIRMED") {
      entry.confirmedCount += 1;
      entry.confirmedAmountMinor += row.detail.totalMinor;
      entry.confirmedCourseAmountMinor += row.detail.items
        .filter((item) => item.type === "SERVICE")
        .reduce((sum, item) => sum + item.lineTotalMinor, 0);
      entry.confirmedSessions += row.detail.packageSessions;
      entry.confirmedStoredValueMinor += row.detail.storedValueMinor;
    } else if (row.status === "ISSUE") {
      entry.issueCount += 1;
      entry.issueAmountMinor += row.detail.totalMinor;
      entry.issueSessions += row.detail.packageSessions;
    } else {
      entry.pendingCount += 1;
      entry.pendingAmountMinor += row.detail.totalMinor;
      entry.pendingSessions += row.detail.packageSessions;
    }
  }
  return [...byStaff.values()].sort(
    (a, b) =>
      b.confirmedAmountMinor - a.confirmedAmountMinor ||
      a.beauticianName.localeCompare(b.beauticianName, "zh-Hant"),
  );
}

export interface EmployeeRosterEntry {
  staffId: string;
  displayName: string;
  role: string;
}

export type EmployeeSaleCategory = "PRODUCT" | "STORED_VALUE" | "PACKAGE";

/** One completed non-service checkout category amount for an employee. */
export interface EmployeeCategorySale {
  staffId: string;
  staffName?: string;
  category: EmployeeSaleCategory;
  amountMinor: number;
  completedAt: string;
  /** Refund adjustments deduct money in the refund period without adding a sale count. */
  countDelta?: number;
}

/** Current unpaid checkout rows for an employee; count only, never money. */
export interface EmployeePendingCheckout {
  staffId: string;
  staffName: string;
  count: number;
}

export interface EmployeeServiceStat {
  key: string;
  beauticianStaffId: string;
  beauticianName: string;
  /** 只算客人已確認的療程筆數。 */
  confirmedCount: number;
  /** 只算客人已確認的療程消費總額。 */
  confirmedAmountMinor: number;
  /** 已確認中的課程金額（薪水依據）。 */
  confirmedCourseAmountMinor: number;
  productCount: number;
  productAmountMinor: number;
  storedValueCount: number;
  storedValueAmountMinor: number;
  packageCount: number;
  packageAmountMinor: number;
  /** 目前未結帳筆數（不計入金額）。 */
  pendingCheckoutCount: number;
  totalCount: number;
  totalAmountMinor: number;
}

/** Taipei calendar date (YYYY-MM-DD) of an instant; Taipei is UTC+8 year-round. */
export function taipeiYmdOfInstant(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function emptyEmployeeStat(
  key: string,
  staffId: string,
  name: string,
): EmployeeServiceStat {
  return {
    key,
    beauticianStaffId: staffId,
    beauticianName: name || "未標示員工",
    confirmedCount: 0,
    confirmedAmountMinor: 0,
    confirmedCourseAmountMinor: 0,
    productCount: 0,
    productAmountMinor: 0,
    storedValueCount: 0,
    storedValueAmountMinor: 0,
    packageCount: 0,
    packageAmountMinor: 0,
    pendingCheckoutCount: 0,
    totalCount: 0,
    totalAmountMinor: 0,
  };
}

/**
 * Checkout employee stats. Therapy counts only customer-confirmed records;
 * product / stored-value / package counts completed non-service checkouts;
 * current unpaid rows are a count only. Every active roster employee is
 * present even at zero, and anyone with sales/pending rows is unioned in so
 * totals never lose a departed or fallback-handler employee.
 */
export function employeeServiceStats(
  rows: readonly ConsumptionConfirmation[],
  taipeiDate: string | null = null,
  roster: readonly EmployeeRosterEntry[] = [],
  categorySales: readonly EmployeeCategorySale[] = [],
  pendingCheckouts: readonly EmployeePendingCheckout[] = [],
): EmployeeServiceStat[] {
  const byKey = new Map<string, EmployeeServiceStat>();
  const ensure = (staffId: string, name: string) => {
    const key = staffId || name;
    let entry = byKey.get(key);
    if (!entry) {
      entry = emptyEmployeeStat(key, staffId, name);
      byKey.set(key, entry);
    } else if (name && entry.beauticianName === "未標示員工") {
      entry.beauticianName = name;
    }
    return entry;
  };

  for (const person of roster) {
    const staffId = person.staffId.trim();
    const name = person.displayName.trim();
    if (!staffId || !name) continue;
    // Current roster name wins over older transaction snapshots.
    ensure(staffId, name).beauticianName = name;
  }

  const scoped = taipeiDate
    ? rows.filter(
        (row) => taipeiYmdOfInstant(row.detail.completedAt) === taipeiDate,
      )
    : rows;
  for (const summary of summarizeBeauticianPerformance(scoped)) {
    if (summary.confirmedCount <= 0) continue;
    const entry = ensure(summary.beauticianStaffId, summary.beauticianName);
    entry.confirmedCount += summary.confirmedCount;
    entry.confirmedAmountMinor += summary.confirmedAmountMinor;
    entry.confirmedCourseAmountMinor += summary.confirmedCourseAmountMinor;
  }

  for (const sale of categorySales) {
    if (
      taipeiDate &&
      taipeiYmdOfInstant(sale.completedAt) !== taipeiDate
    ) {
      continue;
    }
    const amount = int(sale.amountMinor);
    if (amount === 0) continue;
    const countDelta = sale.countDelta == null ? 1 : int(sale.countDelta);
    const entry = ensure(sale.staffId.trim(), sale.staffName?.trim() ?? "");
    if (sale.category === "PRODUCT") {
      entry.productCount += countDelta;
      entry.productAmountMinor += amount;
    } else if (sale.category === "STORED_VALUE") {
      entry.storedValueCount += countDelta;
      entry.storedValueAmountMinor += amount;
    } else {
      entry.packageCount += countDelta;
      entry.packageAmountMinor += amount;
    }
  }

  for (const pending of pendingCheckouts) {
    const count = int(pending.count);
    if (count <= 0) continue;
    ensure(
      pending.staffId.trim(),
      pending.staffName.trim(),
    ).pendingCheckoutCount += count;
  }

  const stats = [...byKey.values()];
  for (const entry of stats) {
    entry.totalCount =
      entry.confirmedCount +
      entry.productCount +
      entry.storedValueCount +
      entry.packageCount;
    entry.totalAmountMinor =
      entry.confirmedAmountMinor +
      entry.productAmountMinor +
      entry.storedValueAmountMinor +
      entry.packageAmountMinor;
  }
  return stats.sort(
    (a, b) =>
      b.totalAmountMinor - a.totalAmountMinor ||
      b.totalCount - a.totalCount ||
      b.pendingCheckoutCount - a.pendingCheckoutCount ||
      a.beauticianName.localeCompare(b.beauticianName, "zh-Hant"),
  );
}

export function employeeServiceStatsTotal(
  stats: readonly EmployeeServiceStat[],
): {
  count: number;
  amountMinor: number;
  courseAmountMinor: number;
  productCount: number;
  productAmountMinor: number;
  storedValueCount: number;
  storedValueAmountMinor: number;
  packageCount: number;
  packageAmountMinor: number;
  pendingCheckoutCount: number;
  totalCount: number;
  totalAmountMinor: number;
} {
  return stats.reduce(
    (total, entry) => ({
      count: total.count + entry.confirmedCount,
      amountMinor: total.amountMinor + entry.confirmedAmountMinor,
      courseAmountMinor:
        total.courseAmountMinor + entry.confirmedCourseAmountMinor,
      productCount: total.productCount + entry.productCount,
      productAmountMinor: total.productAmountMinor + entry.productAmountMinor,
      storedValueCount: total.storedValueCount + entry.storedValueCount,
      storedValueAmountMinor:
        total.storedValueAmountMinor + entry.storedValueAmountMinor,
      packageCount: total.packageCount + entry.packageCount,
      packageAmountMinor: total.packageAmountMinor + entry.packageAmountMinor,
      pendingCheckoutCount:
        total.pendingCheckoutCount + entry.pendingCheckoutCount,
      totalCount: total.totalCount + entry.totalCount,
      totalAmountMinor: total.totalAmountMinor + entry.totalAmountMinor,
    }),
    {
      count: 0,
      amountMinor: 0,
      courseAmountMinor: 0,
      productCount: 0,
      productAmountMinor: 0,
      storedValueCount: 0,
      storedValueAmountMinor: 0,
      packageCount: 0,
      packageAmountMinor: 0,
      pendingCheckoutCount: 0,
      totalCount: 0,
      totalAmountMinor: 0,
    },
  );
}

const YM = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isValidYm(ym: string): boolean {
  return YM.test(ym);
}

/** Asia/Taipei calendar month -> UTC instant bounds [start, end). */
export function taipeiMonthBoundsUtc(ym: string): {
  startIso: string;
  endIso: string;
} {
  const match = YM.exec(ym);
  if (!match) throw new Error(`Invalid month ${JSON.stringify(ym)}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  // Taipei is UTC+8 year-round: local month start = previous day 16:00Z.
  const start = new Date(Date.UTC(year, month - 1, 1, -8, 0, 0));
  const end = new Date(Date.UTC(year, month, 1, -8, 0, 0));
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/**
 * Member-site integration contract (the-enjoye-member, separate PR).
 * The member server verifies the signed-in customer first, then calls these
 * Booking RPCs with its Booking service_role client. The browser never calls
 * them directly and never supplies another customer's id.
 */
export const MEMBER_CONFIRMATION_RPC = {
  list: "customer_list_consumption_confirmations",
  respond: "customer_respond_consumption_confirmation",
} as const;

export type MemberConfirmationResponse = "CONFIRMED" | "ISSUE";

/** Booking Supabase project origin; a fallback key for any other project
 * must never be used to write confirmations. */
export const BOOKING_SUPABASE_ORIGIN =
  "https://knccefcxncglgpmvgqlp.supabase.co";

export function parseCustomerConfirmationEnabled(
  value: string | undefined,
): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

export type BookingServiceRoleSource = "primary" | "course_cms_booking";
export type BookingServiceRoleReason =
  | "ok"
  | "missing_env"
  | "origin_mismatch"
  | "key_not_service_role";

export interface BookingServiceRoleConfig {
  configured: boolean;
  source: BookingServiceRoleSource | null;
  reason: BookingServiceRoleReason;
  /** Env names that are present (names only, never values). */
  presentEnvNames: string[];
  url: string | null;
  key: string | null;
}

function supabaseKeyRole(key: string): string {
  if (key.startsWith("sb_secret_")) return "service_role";
  if (key.startsWith("sb_publishable_")) return "anon";
  const parts = key.split(".");
  if (parts.length !== 3) return "unknown";
  try {
    const payload = JSON.parse(
      atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")),
    ) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Resolve the Booking service_role client config.
 *
 * Production may not carry NEXT_PUBLIC_SUPABASE_URL /
 * SUPABASE_SERVICE_ROLE_KEY (they can exist only on Preview) while
 * COURSE_CMS_BOOKING_SUPABASE_URL / COURSE_CMS_BOOKING_SUPABASE_KEY do
 * exist on Production. The old client required the primary pair plus a
 * publishable key and silently returned null, so no confirmation was
 * created. Accept either pair, but only when the URL origin is exactly
 * the Booking project and the key really is a service_role key — an
 * anon/publishable key must fail closed with a fixed reason code.
 */
export function resolveBookingServiceRoleConfig(
  env: Record<string, string | undefined>,
): BookingServiceRoleConfig {
  const pairs: {
    source: BookingServiceRoleSource;
    urlName: string;
    keyName: string;
  }[] = [
    {
      source: "primary",
      urlName: "NEXT_PUBLIC_SUPABASE_URL",
      keyName: "SUPABASE_SERVICE_ROLE_KEY",
    },
    {
      source: "course_cms_booking",
      urlName: "COURSE_CMS_BOOKING_SUPABASE_URL",
      keyName: "COURSE_CMS_BOOKING_SUPABASE_KEY",
    },
  ];
  const presentEnvNames = pairs.flatMap((pair) =>
    [pair.urlName, pair.keyName].filter((name) => Boolean(env[name]?.trim())),
  );
  let reason: BookingServiceRoleReason = "missing_env";
  for (const pair of pairs) {
    const url = env[pair.urlName]?.trim().replace(/\/$/, "");
    const key = env[pair.keyName]?.trim();
    if (!url || !key) continue;
    let origin = "";
    try {
      origin = new URL(url).origin;
    } catch {
      origin = "";
    }
    if (origin !== BOOKING_SUPABASE_ORIGIN) {
      reason = "origin_mismatch";
      continue;
    }
    if (supabaseKeyRole(key) !== "service_role") {
      if (reason === "missing_env") reason = "key_not_service_role";
      continue;
    }
    return {
      configured: true,
      source: pair.source,
      reason: "ok",
      presentEnvNames,
      url,
      key,
    };
  }
  return {
    configured: false,
    source: null,
    reason,
    presentEnvNames,
    url: null,
    key: null,
  };
}

/**
 * Generation planning (writer side, back office).
 *
 * The member site (the-enjoye-member bc0a669e) shows a PENDING record
 * when customer_id matches the signed-in Booking customer OR
 * customer_app_id matches, and the source transaction is COMPLETED.
 * The writer must use the same identity rule: an empty
 * customers.app_id （客人缺少會員編號） is NOT a reason to skip
 * generation — the record is still visible via customer_id. The old
 * writer skipped those customers, so after void + change service +
 * re-checkout no new PENDING record existed and the member homepage
 * showed nothing (the earlier record, created before that guard with
 * an empty customer_app_id, had been visible via customer_id).
 *
 * Re-checkout after a void normally creates a NEW transaction, hence
 * a new confirmation; the old ISSUE/voided record stays for audit and
 * never counts toward performance. If a settle path ever reuses the
 * same transaction row (void flips it back to COMPLETED with a new
 * completion/course/amount), the existing answered record must not
 * block the new consumption through the unique source_transaction_id:
 * a snapshot that no longer matches the completed transaction is
 * recreated as a fresh PENDING. An identical snapshot (duplicate
 * settle / backfill retry) is "existing" and never resets an answer.
 */
export interface ExistingConfirmationState {
  status: ConfirmationStatus;
  customerAppId: string;
  /** customer_consumption_confirmations.completed_at */
  completedAt: string;
  detail: Pick<
    ConsumptionDetailSnapshot,
    "transactionNumber" | "completedAt" | "totalMinor" | "items"
  > | null;
}

export type ConfirmationGenerationPlan =
  | { action: "create" }
  | { action: "existing" }
  | {
      action: "recreate";
      reason: "recompleted_after_answer" | "snapshot_stale";
    }
  | {
      action: "skip";
      reason: "transaction_not_completed" | "missing_customer_id";
    };

function sameInstant(a: string, b: string): boolean {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb)) return ta === tb;
  return a === b;
}

function itemsSignature(
  items: readonly ConfirmationItemSnapshot[],
): string {
  return items
    .map((item) => `${item.name}|${item.quantity}|${item.lineTotalMinor}`)
    .join(";");
}

export function planConfirmationGeneration(input: {
  transactionStatus: string;
  /** Booking customers.id — the identity key the member site matches. */
  customerId: string | null | undefined;
  /** Snapshot built from the current completed transaction. */
  detail: ConsumptionDetailSnapshot;
  existing: ExistingConfirmationState | null;
}): ConfirmationGenerationPlan {
  if (input.transactionStatus !== "COMPLETED") {
    return { action: "skip", reason: "transaction_not_completed" };
  }
  if (!input.customerId?.trim()) {
    return { action: "skip", reason: "missing_customer_id" };
  }
  const existing = input.existing;
  if (!existing) return { action: "create" };
  const old = existing.detail;
  const snapshotMatches =
    old !== null &&
    sameInstant(existing.completedAt, input.detail.completedAt) &&
    sameInstant(old.completedAt, input.detail.completedAt) &&
    old.transactionNumber === input.detail.transactionNumber &&
    old.totalMinor === input.detail.totalMinor &&
    itemsSignature(old.items) === itemsSignature(input.detail.items);
  if (snapshotMatches) return { action: "existing" };
  return {
    action: "recreate",
    reason:
      existing.status !== "PENDING"
        ? "recompleted_after_answer"
        : "snapshot_stale",
  };
}

/**
 * Member-site visibility rule, mirrored from the-enjoye-member
 * readPendingConsumptions (bc0a669e) so writer/reader stay aligned:
 * PENDING + source transaction COMPLETED + (customer_id match OR
 * non-empty customer_app_id match). An empty customer_app_id still
 * shows when customer_id matches.
 */
export function isPendingConfirmationVisibleToMember(
  row: {
    status: string;
    customerId: string;
    customerAppId: string;
    sourceTransactionStatus: string;
  },
  member: { bookingCustomerId: string; customerAppId: string | null },
): boolean {
  if (row.status !== "PENDING") return false;
  if (row.sourceTransactionStatus !== "COMPLETED") return false;
  if (row.customerId && row.customerId === member.bookingCustomerId) {
    return true;
  }
  const rowAppId = row.customerAppId.trim();
  const memberAppId = member.customerAppId?.trim() ?? "";
  return Boolean(rowAppId && memberAppId && rowAppId === memberAppId);
}

/** Fixed outcome codes for one ensure attempt; logged on every settle. */
export type ConfirmationEnsureOutcomeCode =
  | "disabled"
  | "created"
  | "recreated"
  | "existing"
  | "no_draft"
  | "no_transaction"
  | "missing_customer_id"
  /** Legacy code, no longer emitted: empty app_id no longer blocks. */
  | "missing_customer_app_id"
  | "client_unavailable"
  | "draft_lookup_failed"
  | "transaction_lookup_failed"
  | "insert_failed"
  | "forbidden"
  | "failed";

export interface ConfirmationEnsureOutcome {
  code: ConfirmationEnsureOutcomeCode;
  /** Database error code only (e.g. 42501), never a raw message. */
  errorCode?: string;
}

export const CONFIRMATION_OUTCOME_LABEL: Record<
  ConfirmationEnsureOutcomeCode,
  string
> = {
  disabled: "自動產生開關未開啟",
  created: "已產生待客人確認",
  recreated: "作廢後重新結帳，已重新產生待客人確認",
  existing: "已有確認紀錄",
  no_draft: "找不到結帳單",
  no_transaction: "找不到完成交易",
  missing_customer_id: "交易缺少顧客編號，無法產生客人確認",
  missing_customer_app_id: "客人缺少會員編號（app_id）",
  client_unavailable: "Booking 連線未設定",
  draft_lookup_failed: "讀取結帳單失敗",
  transaction_lookup_failed: "讀取交易失敗",
  insert_failed: "產生確認紀錄失敗",
  forbidden: "目前帳號沒有結帳權限",
  failed: "產生確認紀錄失敗",
};

/** Outcomes staff should be warned about after a completed checkout. */
export function isConfirmationOutcomeFailure(
  code: ConfirmationEnsureOutcomeCode,
): boolean {
  return (
    code !== "created" &&
    code !== "recreated" &&
    code !== "existing" &&
    code !== "disabled"
  );
}

export interface CustomerConfirmationDiagnostics {
  generationEnabled: boolean;
  envState: "enabled" | "missing" | "not_enabled_value";
  clientConfigured: boolean;
  clientSource: BookingServiceRoleSource | null;
  clientReason: BookingServiceRoleReason;
  presentEnvNames: string[];
  latestConfirmationAt: string | null;
  pendingCount: number | null;
}
