/**
 * Checkout Workspace presentation helpers — derived view only.
 * Reads existing appointments, checkout drafts, and transactions.
 * Does not persist a second checkout status or store.
 */
import type { ScheduleAppointment } from "@/lib/appointments/domain";
import { membershipBadge } from "@/lib/customers/crm-derived";
import { remainingDue } from "@/lib/commerce/calculations";
import {
  CHECKOUT_ELIGIBLE_APPOINTMENT_STATUSES,
  DEFAULT_SERVICE_PRICE_MINOR,
  type CheckoutDraft,
  type PaymentDraft,
  type Transaction,
} from "@/lib/commerce/domain";
import type { CommerceCheckoutCandidate } from "@/lib/commerce/commerce-remote-identity";
import type { Customer } from "@/types";

export const CHECKOUT_PANEL_WIDTH_PX = 400;
export const CHECKOUT_INLINE_MIN_PX = 1200;
export const CHECKOUT_WORKSPACE_GAP_PX = 16;

export type CheckoutListFilter = "pending" | "paid" | "all";
export type CheckoutDateFilter = "today" | "7d" | "all";
export type CheckoutRowKind = "appointment" | "draft" | "transaction";

export type CheckoutWorkspaceStatusKind =
  | "pending"
  | "collected"
  | "paid"
  | "in_service"
  | "other";

export const MUTED_CHECKOUT_APPOINTMENT_STATUSES = new Set([
  "CANCELLED",
  "NO_SHOW",
  "DRAFT",
]);

export interface CheckoutCatalogHint {
  id: string;
  name: string;
  durationMinutes?: number;
  priceMinor?: number;
  serviceType?: string;
  category?: string;
}

export interface CheckoutWorkspaceStatusView {
  kind: CheckoutWorkspaceStatusKind;
  title: string;
}

export interface CheckoutWorkspaceItem {
  id: string;
  kind: CheckoutRowKind;
  appointmentId: string;
  treatmentId?: string;
  draftId: string;
  transactionId: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerInitials: string;
  membership: { id: "vip" | "new"; label: string } | null;
  serviceName: string;
  serviceCategory: string;
  durationMinutes: number | null;
  staffId?: string;
  staffName: string;
  staffInitials: string;
  startAt: string | null;
  amountMinor: number | null;
  paid: boolean;
  status: CheckoutWorkspaceStatusView;
  appointment: ScheduleAppointment | null;
  draft: CheckoutDraft | null;
  transaction: Transaction | null;
}

export interface CheckoutWorkspaceSummary {
  pending: number;
  completedService: number;
  inService: number;
  todayRevenueMinor: number;
}

function parseInstant(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function initialsFrom(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1) : "—";
}

export function isCheckoutEligibleStatus(status: string): boolean {
  return (CHECKOUT_ELIGIBLE_APPOINTMENT_STATUSES as readonly string[]).includes(
    status,
  );
}

export function isMutedCheckoutAppointmentStatus(status: string): boolean {
  return MUTED_CHECKOUT_APPOINTMENT_STATUSES.has(status);
}

export function checkoutRowId(
  kind: CheckoutRowKind,
  entityId: string,
): string {
  return `${kind}:${entityId}`;
}

export function parseCheckoutRowId(
  id: string | null,
): { kind: CheckoutRowKind; entityId: string } | null {
  if (!id || typeof id !== "string") return null;
  const split = id.indexOf(":");
  if (split <= 0) return null;
  const kind = id.slice(0, split) as CheckoutRowKind;
  const entityId = id.slice(split + 1);
  if (!entityId) return null;
  if (kind !== "appointment" && kind !== "draft" && kind !== "transaction") {
    return null;
  }
  return { kind, entityId };
}

export function deriveCheckoutRowStatus(input: {
  kind: CheckoutRowKind;
  appointmentStatus?: string;
  paid: boolean;
}): CheckoutWorkspaceStatusView {
  if (input.paid || input.kind === "transaction") {
    return { kind: "paid", title: "已結帳" };
  }
  if (input.appointmentStatus === "IN_SERVICE") {
    return { kind: "in_service", title: "服務中" };
  }
  if (input.kind === "draft" || input.appointmentStatus === "COMPLETED") {
    return { kind: "pending", title: "待結帳" };
  }
  return { kind: "other", title: "其他" };
}

export function itemOccursOn(item: {
  startAt: string | null;
  completedAt?: string;
  createdAt?: string;
}): Date | null {
  return (
    parseInstant(item.startAt) ??
    parseInstant(item.completedAt ?? null) ??
    parseInstant(item.createdAt ?? null)
  );
}

export function matchesCheckoutDateFilter(
  when: Date | null,
  filter: CheckoutDateFilter,
  now: Date,
): boolean {
  if (filter === "all") return true;
  if (!when) return false;
  if (filter === "today") return localDayKey(when) === localDayKey(now);
  const from = startOfLocalDay(now);
  from.setDate(from.getDate() - 6);
  const point = startOfLocalDay(when);
  return (
    point.getTime() >= from.getTime() &&
    point.getTime() <= startOfLocalDay(now).getTime()
  );
}

export function lookupServicePriceMinor(
  catalog: CheckoutCatalogHint[],
  serviceId: string,
): number | null {
  const service = catalog.find((item) => item.id === serviceId);
  if (!service) return null;
  if (typeof service.priceMinor === "number") return service.priceMinor;
  return DEFAULT_SERVICE_PRICE_MINOR;
}


// 雙/三鍵索引：預約/草稿/交易 customerId 可能是 app_id 或 db uuid，客人
// id 只保留其中一種。同時以 id / remoteDbId / remoteAppId 索引，確保
// 本機結帳路徑也帶得到客人電話姓名；同一鍵對到不同客人時移除該鍵
// （歧義不配），避免帶錯人。與 remote pilot 路徑同一套規則。
function customersByAnyId(customers: Customer[]): Map<string, Customer> {
  const byId = new Map<string, Customer>();
  const ambiguous = new Set<string>();
  for (const item of customers) {
    for (const key of [item.id, item.remoteDbId, item.remoteAppId]) {
      if (!key) continue;
      const existing = byId.get(key);
      if (existing && existing !== item) {
        byId.delete(key);
        ambiguous.add(key);
      } else if (!ambiguous.has(key)) {
        byId.set(key, item);
      }
    }
  }
  return byId;
}

export function buildCheckoutWorkspaceItems(input: {
  appointments: ScheduleAppointment[];
  transactions: Transaction[];
  openDrafts: CheckoutDraft[];
  customers: Customer[];
  catalog: CheckoutCatalogHint[];
  locationId?: string;
}): CheckoutWorkspaceItem[] {
  const locationOk = (locationId: string | undefined) =>
    !input.locationId || !locationId || locationId === input.locationId;

  const customersById = customersByAnyId(input.customers);
  const paidByAppointment = new Map<string, Transaction>();
  const txRows: CheckoutWorkspaceItem[] = [];

  for (const tx of input.transactions) {
    if (tx.status !== "COMPLETED") continue;
    if (!locationOk(tx.locationId)) continue;
    if (tx.appointmentId) paidByAppointment.set(tx.appointmentId, tx);
    if (tx.appointmentAppId) paidByAppointment.set(tx.appointmentAppId, tx);
    txRows.push(toTransactionItem(tx, customersById, input.catalog));
  }

  const openByAppointment = new Map<string, CheckoutDraft>();
  const walkInDrafts: CheckoutWorkspaceItem[] = [];
  for (const draft of input.openDrafts) {
    if (draft.status !== "OPEN" && draft.status !== "READY") continue;
    if (!locationOk(draft.locationId)) continue;
    if (draft.appointmentId) {
      openByAppointment.set(draft.appointmentId, draft);
      continue;
    }
    walkInDrafts.push(toDraftItem(draft, customersById, input.catalog));
  }

  const appointmentRows: CheckoutWorkspaceItem[] = [];
  for (const appointment of input.appointments) {
    if (!locationOk(appointment.locationId)) continue;
    if (isMutedCheckoutAppointmentStatus(appointment.status)) continue;
    if (!isCheckoutEligibleStatus(appointment.status)) continue;
    const paidTx = paidByAppointment.get(appointment.id);
    if (paidTx) continue;
    appointmentRows.push(
      toAppointmentItem({
        appointment,
        draft: openByAppointment.get(appointment.id) ?? null,
        customer: customersById.get(appointment.customerId),
        catalog: input.catalog,
      }),
    );
  }

  return [...appointmentRows, ...walkInDrafts, ...txRows].sort((a, b) => {
    const aTime = a.startAt ?? a.transaction?.completedAt ?? a.draft?.createdAt ?? "";
    const bTime = b.startAt ?? b.transaction?.completedAt ?? b.draft?.createdAt ?? "";
    return aTime.localeCompare(bTime);
  });
}

export function toRemoteCommerceCheckoutItem(
  candidate: CommerceCheckoutCandidate,
): CheckoutWorkspaceItem {
  return {
    id: checkoutRowId("appointment", candidate.identity.appointmentId),
    kind: "appointment",
    appointmentId: candidate.identity.appointmentId,
    treatmentId: candidate.identity.treatmentId,
    draftId: "",
    transactionId: "",
    customerId: candidate.identity.customerId,
    customerName: candidate.customerName,
    customerPhone: candidate.customerPhone,
    customerInitials: initialsFrom(candidate.customerName),
    membership: null,
    serviceName: candidate.serviceName,
    serviceCategory: "",
    durationMinutes: candidate.durationMinutes || null,
    staffId: candidate.identity.staffId,
    staffName: candidate.staffName,
    staffInitials: initialsFrom(candidate.staffName),
    startAt: candidate.startAt,
    amountMinor: null,
    paid: false,
    status: { kind: "pending", title: "待結帳" },
    appointment: null,
    draft: null,
    transaction: null,
  };
}

export function buildRemoteCommerceCheckoutItems(
  candidates: CommerceCheckoutCandidate[],
  locationId?: string,
): CheckoutWorkspaceItem[] {
  return buildRemoteCommerceWorkspaceItems({ candidates, locationId });
}

export function buildRemoteCommerceWorkspaceItems(input: {
  candidates: CommerceCheckoutCandidate[];
  transactions?: Transaction[];
  customers?: Array<{ id: string; name: string; phone?: string }>;
  locationId?: string;
  /**
   * Appointment app_ids already settled by a COMPLETED transaction, resolved
   * server-side. This is the authority when the full transaction history is
   * not readable by the actor (e.g. STAFF) or a receipt lives in Finance
   * (package redemption link) instead of Booking.
   */
  settledAppointmentIds?: ReadonlySet<string>;
  /**
   * Appointment app_ids whose stored-value debit already posted in Finance
   * while the Booking draft is still open (cross-database half-completed
   * checkout). These are not unpaid: label 已收款待完成 and keep them
   * selectable so staff can finish the Booking receipt without re-debiting.
   */
  collectedAppointmentIds?: ReadonlySet<string>;
}): CheckoutWorkspaceItem[] {
  const paidByAppointment = new Map<string, Transaction>();
  const customersById = new Map((input.customers ?? []).map((row) => [row.id, row]));
  const candidateByAppointment = new Map<string, CommerceCheckoutCandidate>();
  for (const row of input.candidates) {
    // One appointment can carry several completed treatments; it is still a
    // single checkout row. First candidate wins, duplicates never render.
    if (!candidateByAppointment.has(row.identity.appointmentId)) {
      candidateByAppointment.set(row.identity.appointmentId, row);
    }
  }
  const txRows: CheckoutWorkspaceItem[] = [];
  for (const tx of input.transactions ?? []) {
    if (tx.status !== "COMPLETED") continue;
    // Appointment linkage is paid truth even when the receipt location row
    // differs from the currently selected branch. Record it before the
    // location filter below, which only controls which receipt rows render.
    if (tx.appointmentId) paidByAppointment.set(tx.appointmentId, tx);
    // History rows key appointmentId by database uuid; candidates use app_id.
    if (tx.appointmentAppId) paidByAppointment.set(tx.appointmentAppId, tx);
    if (input.locationId && tx.locationId && tx.locationId !== input.locationId) continue;
    const candidate =
      (tx.appointmentAppId
        ? candidateByAppointment.get(tx.appointmentAppId)
        : undefined) ??
      (tx.appointmentId
        ? candidateByAppointment.get(tx.appointmentId)
        : undefined);
    const customer = customersById.get(tx.customerId);
    txRows.push(
      toRemoteTransactionItem(tx, {
        customerName: customer?.name || candidate?.customerName,
        customerPhone: customer?.phone || candidate?.customerPhone,
        staffId: candidate?.identity.staffId,
        staffName: candidate?.staffName,
      }),
    );
  }

  const pending = [...candidateByAppointment.values()]
    .filter((item) => !input.locationId || item.locationId === input.locationId)
    .filter((item) => !paidByAppointment.has(item.identity.appointmentId))
    .filter((item) => !input.settledAppointmentIds?.has(item.identity.appointmentId))
    .map((item) => {
      const row = toRemoteCommerceCheckoutItem(item);
      if (input.collectedAppointmentIds?.has(item.identity.appointmentId)) {
        return { ...row, status: { kind: "collected" as const, title: "已收款待完成" } };
      }
      return row;
    });

  return [...pending, ...txRows].sort((a, b) =>
    (a.startAt ?? "").localeCompare(b.startAt ?? ""),
  );
}

export function attachRemoteCommerceDraft(
  item: CheckoutWorkspaceItem,
  draft: CheckoutDraft | null,
  transaction: Transaction | null,
): CheckoutWorkspaceItem {
  if (!draft && !transaction) return item;
  const paid = Boolean(transaction && transaction.status === "COMPLETED");
  // A VOIDED receipt never settles the row and must not supply the
  // amount/transaction for the re-checkout attempt (原單已作廢).
  // It also must not fall back to item.transaction: that stale row
  // is the voided receipt itself and would revive 已結帳.
  const voided = transaction?.status === "VOIDED";
  const settledTransaction = paid ? transaction : null;
  return {
    ...item,
    draftId: draft?.id ?? item.draftId,
    transactionId: settledTransaction?.id ?? item.transactionId,
    amountMinor: settledTransaction?.total ?? draft?.total ?? item.amountMinor,
    paid,
    status: paid ? { kind: "paid", title: "已結帳" } : item.status,
    draft: draft ?? item.draft,
    transaction: voided ? null : settledTransaction ?? item.transaction,
  };
}

export function countRemoteCommerceCheckoutSummary(
  items: CheckoutWorkspaceItem[],
  now: Date = new Date(),
): CheckoutWorkspaceSummary {
  const todayKey = localDayKey(now);
  return {
    pending: items.filter((item) => !item.paid).length,
    completedService: items.length,
    inService: 0,
    todayRevenueMinor: items
      .filter((item) => item.paid && item.transaction)
      .filter((item) => {
        const when = parseInstant(item.transaction?.completedAt);
        return when ? localDayKey(when) === todayKey : false;
      })
      .reduce((sum, item) => sum + (item.amountMinor ?? 0), 0),
  };
}

/** Current unpaid checkout rows grouped by employee (same rows as summary.pending). */
export function countPendingCheckoutsByEmployee(
  items: readonly CheckoutWorkspaceItem[],
): Array<{ staffId: string; staffName: string; count: number }> {
  const byStaff = new Map<string, { staffId: string; staffName: string; count: number }>();
  for (const item of items) {
    if (item.paid) continue;
    const staffId = item.staffId?.trim() ?? "";
    const staffName = item.staffName.trim();
    const key = staffId || staffName || "未標示員工";
    const entry = byStaff.get(key) ?? { staffId, staffName, count: 0 };
    if (!entry.staffName && staffName) entry.staffName = staffName;
    entry.count += 1;
    byStaff.set(key, entry);
  }
  return [...byStaff.values()];
}

function toRemoteTransactionItem(
  tx: Transaction,
  hints?: { customerName?: string; customerPhone?: string; staffId?: string; staffName?: string },
): CheckoutWorkspaceItem {
  const primary = tx.items[0];
  const customerName = hints?.customerName?.trim() || "客戶";
  return {
    id: checkoutRowId("transaction", tx.id),
    kind: "transaction",
    appointmentId: tx.appointmentAppId ?? tx.appointmentId ?? "",
    treatmentId: tx.treatmentId,
    draftId: tx.checkoutDraftId ?? "",
    transactionId: tx.id,
    customerId: tx.customerId,
    customerName,
    customerPhone: hints?.customerPhone ?? "",
    customerInitials: initialsFrom(customerName),
    membership: null,
    serviceName: primary?.nameSnapshot || tx.transactionNumber,
    serviceCategory: "",
    durationMinutes: null,
    staffId: hints?.staffId || tx.createdByStaffId,
    staffName: hints?.staffName ?? "",
    staffInitials: initialsFrom(hints?.staffName ?? ""),
    startAt: tx.completedAt,
    amountMinor: tx.total,
    paid: true,
    status: { kind: "paid", title: "已結帳" },
    appointment: null,
    draft: null,
    transaction: tx,
  };
}

function toAppointmentItem(input: {
  appointment: ScheduleAppointment;
  draft: CheckoutDraft | null;
  customer?: Customer;
  catalog: CheckoutCatalogHint[];
}): CheckoutWorkspaceItem {
  const appointment = input.appointment;
  const customer = input.customer;
  const catalogService = input.catalog.find((item) => item.id === appointment.serviceId);
  const amountMinor =
    input.draft?.total ??
    lookupServicePriceMinor(input.catalog, appointment.serviceId);
  return {
    id: checkoutRowId("appointment", appointment.id),
    kind: "appointment",
    appointmentId: appointment.id,
    draftId: input.draft?.id ?? "",
    transactionId: "",
    customerId: appointment.customerId,
    customerName: customer?.name || appointment.customerName,
    customerPhone: customer?.phone ?? "",
    customerInitials: initialsFrom(customer?.name || appointment.customerName),
    membership: customer
      ? membershipBadge(customer)
      : appointment.membership === "vip"
        ? { id: "vip", label: "VIP" }
        : appointment.membership === "new"
          ? { id: "new", label: "新客" }
          : null,
    serviceName: catalogService?.name || appointment.serviceName,
    serviceCategory: catalogService?.category ?? "",
    durationMinutes:
      catalogService?.durationMinutes ?? appointment.durationMinutes ?? null,
    staffId: appointment.staffId,
    staffName: appointment.staffName,
    staffInitials: initialsFrom(appointment.staffName),
    startAt: appointment.startAt,
    amountMinor,
    paid: false,
    status: deriveCheckoutRowStatus({
      kind: "appointment",
      appointmentStatus: appointment.status,
      paid: false,
    }),
    appointment,
    draft: input.draft,
    transaction: null,
  };
}

function toDraftItem(
  draft: CheckoutDraft,
  customersById: Map<string, Customer>,
  catalog: CheckoutCatalogHint[],
): CheckoutWorkspaceItem {
  const customer = customersById.get(draft.customerId);
  const primary = draft.items.find((item) => item.type === "SERVICE") ?? draft.items[0];
  const catalogService = primary?.referenceId
    ? catalog.find((item) => item.id === primary.referenceId)
    : undefined;
  const name = customer?.name || draft.customerId;
  return {
    id: checkoutRowId("draft", draft.id),
    kind: "draft",
    appointmentId: "",
    draftId: draft.id,
    transactionId: "",
    customerId: draft.customerId,
    customerName: name,
    customerPhone: customer?.phone ?? "",
    customerInitials: initialsFrom(name),
    membership: customer ? membershipBadge(customer) : null,
    serviceName: primary?.nameSnapshot || "一般銷售",
    serviceCategory: catalogService?.category ?? "",
    durationMinutes: catalogService?.durationMinutes ?? null,
    staffId: draft.createdByStaffId,
    staffName: "",
    staffInitials: "",
    startAt: draft.createdAt,
    amountMinor: draft.total,
    paid: false,
    status: deriveCheckoutRowStatus({ kind: "draft", paid: false }),
    appointment: null,
    draft,
    transaction: null,
  };
}

function toTransactionItem(
  tx: Transaction,
  customersById: Map<string, Customer>,
  catalog: CheckoutCatalogHint[],
): CheckoutWorkspaceItem {
  const customer = customersById.get(tx.customerId);
  const primary = tx.items[0];
  const catalogService = primary?.referenceId
    ? catalog.find((item) => item.id === primary.referenceId)
    : undefined;
  const name = customer?.name || tx.customerId;
  return {
    id: checkoutRowId("transaction", tx.id),
    kind: "transaction",
    appointmentId: tx.appointmentId ?? "",
    draftId: tx.checkoutDraftId ?? "",
    transactionId: tx.id,
    customerId: tx.customerId,
    customerName: name,
    customerPhone: customer?.phone ?? "",
    customerInitials: initialsFrom(name),
    membership: customer ? membershipBadge(customer) : null,
    serviceName: primary?.nameSnapshot || tx.transactionNumber,
    serviceCategory: catalogService?.category ?? "",
    durationMinutes: catalogService?.durationMinutes ?? null,
    staffId: tx.createdByStaffId,
    staffName: "",
    staffInitials: "",
    startAt: tx.completedAt,
    amountMinor: tx.total,
    paid: true,
    status: deriveCheckoutRowStatus({ kind: "transaction", paid: true }),
    appointment: null,
    draft: null,
    transaction: tx,
  };
}

export function itemMatchesPendingFilter(item: CheckoutWorkspaceItem): boolean {
  return !item.paid && (item.status.kind === "pending" || item.status.kind === "collected" || item.status.kind === "in_service");
}

export function filterCheckoutItems(
  items: CheckoutWorkspaceItem[],
  filter: CheckoutListFilter,
  query: string,
  dateFilter: CheckoutDateFilter,
  now: Date,
): CheckoutWorkspaceItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === "pending" && !itemMatchesPendingFilter(item)) return false;
    if (filter === "paid" && !item.paid) return false;
    const when = itemOccursOn({
      startAt: item.startAt,
      completedAt: item.transaction?.completedAt,
      createdAt: item.draft?.createdAt,
    });
    if (!matchesCheckoutDateFilter(when, dateFilter, now)) return false;
    if (!q) return true;
    return (
      item.customerName.toLowerCase().includes(q) ||
      item.serviceName.toLowerCase().includes(q) ||
      item.staffName.toLowerCase().includes(q)
    );
  });
}

export function countCheckoutSummary(
  items: CheckoutWorkspaceItem[],
  appointments: ScheduleAppointment[],
  now: Date,
): CheckoutWorkspaceSummary {
  const todayAppointments = appointments.filter((item) => {
    const start = parseInstant(item.startAt);
    return start ? localDayKey(start) === localDayKey(now) : false;
  });
  const pending = items.filter((item) => {
    const when = itemOccursOn({
      startAt: item.startAt,
      completedAt: item.transaction?.completedAt,
      createdAt: item.draft?.createdAt,
    });
    return itemMatchesPendingFilter(item) && matchesCheckoutDateFilter(when, "today", now);
  });
  const todayRevenueMinor = items
    .filter((item) => item.paid && item.transaction)
    .filter((item) => {
      const when = parseInstant(item.transaction?.completedAt);
      return when ? localDayKey(when) === localDayKey(now) : false;
    })
    .reduce((sum, item) => sum + (item.amountMinor ?? 0), 0);

  return {
    pending: pending.length,
    completedService: todayAppointments.filter((item) => item.status === "COMPLETED")
      .length,
    inService: todayAppointments.filter((item) => item.status === "IN_SERVICE").length,
    todayRevenueMinor,
  };
}

export function remapCheckoutSelection(
  items: CheckoutWorkspaceItem[],
  selectedId: string | null,
): string | null {
  if (!selectedId) return null;
  if (items.some((item) => item.id === selectedId)) return selectedId;
  const parsed = parseCheckoutRowId(selectedId);
  if (!parsed) return selectedId;
  if (parsed.kind === "appointment") {
    return (
      items.find(
        (item) =>
          item.appointmentId === parsed.entityId ||
          item.transaction?.appointmentAppId === parsed.entityId,
      )?.id ?? selectedId
    );
  }
  if (parsed.kind === "draft") {
    return items.find((item) => item.draftId === parsed.entityId)?.id ?? selectedId;
  }
  return selectedId;
}

export function resolveSelectedCheckout(
  items: CheckoutWorkspaceItem[],
  selectedId: string | null,
): CheckoutWorkspaceItem | null {
  if (!selectedId) return null;
  const remapped = remapCheckoutSelection(items, selectedId);
  return items.find((item) => item.id === remapped) ?? null;
}

export function shouldResetCheckoutSelection(input: {
  selectedId: string | null;
  visibleItems: CheckoutWorkspaceItem[];
}): boolean {
  if (!input.selectedId) return false;
  return !input.visibleItems.some((item) => item.id === input.selectedId);
}

export function shouldRenderCheckoutPanel(
  selected: CheckoutWorkspaceItem | null,
): boolean {
  return selected !== null;
}

export function isInlineCheckoutPanelViewport(widthPx: number): boolean {
  return widthPx >= CHECKOUT_INLINE_MIN_PX;
}

export function checkoutListPresentation(
  widthPx: number,
): "desktop-rows" | "mobile-cards" {
  return isInlineCheckoutPanelViewport(widthPx) ? "desktop-rows" : "mobile-cards";
}

export function isCheckoutRowKeyboardActivation(key: string): boolean {
  return key === "Enter" || key === " ";
}

export function checkoutRemainingDue(
  total: number,
  payments: PaymentDraft[],
): number {
  if (payments.length === 0) return total;
  return remainingDue(total, payments);
}

export function canConfirmCheckoutPayment(input: {
  itemCount: number;
  total: number;
  payments: PaymentDraft[];
}): boolean {
  if (input.itemCount <= 0) return false;
  return checkoutRemainingDue(input.total, input.payments) === 0;
}

export function mixedPaymentRemaining(
  total: number,
  parts: Partial<Record<"CASH" | "CARD" | "TRANSFER" | "OTHER" | "STORED_VALUE", number>>,
): number {
  return (
    total -
    (parts.CASH ?? 0) -
    (parts.CARD ?? 0) -
    (parts.TRANSFER ?? 0) -
    (parts.OTHER ?? 0) -
    (parts.STORED_VALUE ?? 0)
  );
}

export function isMixedPaymentComplete(
  total: number,
  parts: Partial<Record<"CASH" | "CARD" | "TRANSFER" | "OTHER" | "STORED_VALUE", number>>,
): boolean {
  return mixedPaymentRemaining(total, parts) === 0;
}

export function checkoutVisitCountLabel(
  totalVisits: number | undefined,
): string | null {
  if (!totalVisits || totalVisits <= 0) return null;
  return `第 ${totalVisits} 次來店`;
}

/** Line discounts applied by package redemption (not order promotions). */
export function packageRedemptionDiscountMinor(
  draft: CheckoutDraft | null,
): number {
  if (!draft?.packageRedemption) return 0;
  return draft.items
    .filter((item) => item.type === "SERVICE")
    .reduce((sum, item) => sum + item.discountAmount, 0);
}

export function storedValuePaymentMinor(payments: PaymentDraft[]): number {
  return payments
    .filter((item) => item.method === "STORED_VALUE")
    .reduce((sum, item) => sum + item.amount, 0);
}

export function promotionDiscountMinor(draft: CheckoutDraft | null): number {
  if (!draft) return 0;
  return Math.max(0, draft.discountTotal - packageRedemptionDiscountMinor(draft));
}
