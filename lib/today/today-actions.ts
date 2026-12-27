/**
 * Today Dashboard primary CTA derivation — reuses commerce checkout nav + treatment drafts.
 * Does not invent appointment.isPaid / treatment.isPaid.
 */
import type { CanonicalAppointmentStatus } from "@/lib/appointments/domain";
import {
  resolveAppointmentCheckoutNav,
  type AppointmentCheckoutNav,
} from "@/lib/commerce/appointment-checkout-nav";
import {
  buildCommerceCheckoutHref,
  isAppointmentSettledByTransaction,
  resolveCommerceCheckoutEligibility,
} from "@/lib/commerce/commerce-remote-identity";
import {
  draftHasContent,
  getCompletedTreatmentsForCustomer,
  loadDraft,
} from "@/lib/treatment-draft";
import { isMutedAppointmentStatus } from "@/lib/treatments/treatment-today";
import type { Appointment } from "@/types";
import type { TreatmentDraft } from "@/types/treatment";

export type TodayPrimaryAction =
  | { kind: "start_service"; label: string }
  | { kind: "fill_record"; href: string; label: string }
  | { kind: "edit_record"; href: string; label: string }
  | { kind: "checkout"; href: string; label: string }
  | { kind: "view_record"; href: string; label: string }
  | { kind: "none" };

function treatmentWorkspaceHref(appointment: Appointment): string {
  return `/staff/treatments/new?customer=${appointment.customerId}&appointment=${appointment.id}`;
}

/** Appointment remote-read does not hide Treatment start / continue / record. */
export function shouldShowTodayPrimaryAction(
  kind: TodayPrimaryAction["kind"],
  readOnly: boolean,
): boolean {
  void readOnly;
  return kind !== "none";
}

export function hasOpenTreatmentDraft(
  organizationId: string,
  appointmentId: string,
): boolean {
  const draft = loadDraft(organizationId, appointmentId);
  return Boolean(draft && draft.status === "draft" && draftHasContent(draft));
}

function completedTreatmentHref(
  organizationId: string,
  appointment: Appointment,
): string | undefined {
  const list = getCompletedTreatmentsForCustomer(
    organizationId,
    appointment.customerId,
  );
  const match = list.find((t) => t.appointmentId === appointment.id);
  return match ? treatmentWorkspaceHref(appointment) : undefined;
}

export type TodayPrimaryActionOptions = {
  treatmentRemoteRead?: boolean;
  remoteTreatment?: TreatmentDraft | null;
  commerceRemoteRead?: boolean;
  allowCheckout?: boolean;
  /** appointmentId → COMPLETED Transaction id. Never inferred from Appointment status. */
  paidAppointmentIds?: ReadonlyMap<string, string>;
};

/**
 * Primary CTA for Today cards / briefing panel.
 * Flow: 開始服務 → 前往結帳 → 填寫療程紀錄 → 編輯紀錄（不鎖死）。
 */
export function resolveTodayPrimaryAction(
  appointment: Appointment,
  canonicalStatus: CanonicalAppointmentStatus | string | undefined,
  options?: TodayPrimaryActionOptions,
): TodayPrimaryAction {
  const status = canonicalStatus ?? appointment.status;
  if (isMutedAppointmentStatus(status)) {
    return { kind: "none" };
  }

  if (options?.commerceRemoteRead) {
    return resolveRemoteCommerceTodayPrimaryAction(appointment, status, options);
  }

  const checkoutNav: AppointmentCheckoutNav = resolveAppointmentCheckoutNav(
    appointment.organizationId,
    appointment.id,
    status,
  );
  const workspace = treatmentWorkspaceHref(appointment);
  const remoteTreatment = options?.treatmentRemoteRead
    ? options.remoteTreatment ?? null
    : undefined;
  const openDraft =
    remoteTreatment !== undefined
      ? remoteTreatment?.status === "draft"
      : hasOpenTreatmentDraft(appointment.organizationId, appointment.id);
  const isInService =
    appointment.status === "in_progress" ||
    status === "IN_SERVICE" ||
    remoteTreatment?.status === "draft";
  const isCompleted =
    appointment.status === "completed" ||
    status === "COMPLETED" ||
    remoteTreatment?.status === "completed";

  if (isCompleted) {
    if (checkoutNav.kind === "checkout") {
      return { kind: "checkout", href: checkoutNav.href, label: "前往結帳" };
    }
    if (checkoutNav.kind === "view_transaction") {
      const treatmentHref =
        remoteTreatment?.status === "completed"
          ? `/staff/treatments/${remoteTreatment.id}`
          : completedTreatmentHref(appointment.organizationId, appointment);
      return treatmentHref
        ? { kind: "edit_record", href: treatmentHref, label: "編輯紀錄" }
        : { kind: "view_record", href: checkoutNav.href, label: "查看紀錄" };
    }
    if (remoteTreatment?.status === "completed") {
      return { kind: "edit_record", href: workspace, label: "編輯紀錄" };
    }
    if (remoteTreatment?.status === "draft" || openDraft) {
      return { kind: "fill_record", href: workspace, label: "填寫療程紀錄" };
    }
    return { kind: "none" };
  }

  if (isInService || openDraft) {
    // 先結帳、再填紀錄：服務中未結帳一律前往結帳，不先進紀錄表。
    return {
      kind: "checkout",
      href:
        checkoutNav.kind === "checkout"
          ? checkoutNav.href
          : buildCommerceCheckoutHref({ appointmentId: appointment.id }),
      label: "前往結帳",
    };
  }

  return { kind: "start_service", label: "開始服務" };
}

function settledRecordAction(
  appointment: Appointment,
  treatment: TreatmentDraft | null,
  paidAppointmentIds?: ReadonlyMap<string, string>,
): TodayPrimaryAction {
  const workspace = treatmentWorkspaceHref(appointment);
  if (treatment?.status === "completed") {
    return { kind: "edit_record", href: workspace, label: "編輯紀錄" };
  }
  // 已結帳但紀錄未完成（或尚未建立）：待填紀錄，隨時可回來補。
  if (treatment?.status === "draft" || paidAppointmentIds?.has(appointment.id)) {
    return { kind: "fill_record", href: workspace, label: "填寫療程紀錄" };
  }
  return { kind: "none" };
}

function resolveRemoteCommerceTodayPrimaryAction(
  appointment: Appointment,
  status: CanonicalAppointmentStatus | string,
  options: TodayPrimaryActionOptions,
): TodayPrimaryAction {
  const workspace = treatmentWorkspaceHref(appointment);
  const treatment = options.remoteTreatment ?? null;
  if (isAppointmentSettledByTransaction(options.paidAppointmentIds, appointment.id)) {
    return settledRecordAction(appointment, treatment, options.paidAppointmentIds);
  }
  const eligibility = resolveCommerceCheckoutEligibility({
    appointmentStatus: status,
    treatmentStatus: treatment?.status,
    appointmentId: appointment.id,
    treatmentId: treatment?.id,
    customerId: appointment.customerId,
    serviceId: appointment.serviceId,
  });
  const openDraft = treatment?.status === "draft";
  const isInService =
    appointment.status === "in_progress" ||
    status === "IN_SERVICE" ||
    openDraft;
  const isCompleted =
    appointment.status === "completed" ||
    status === "COMPLETED" ||
    treatment?.status === "completed";
  // 先結帳、再填紀錄：已開始服務（或已完成）但未結帳，主按鈕一律
  // 「前往結帳」。療程資料尚未載入／資格欄位不齊時也不退回紀錄表，
  // 結帳頁以 appointment 為準並在該頁驗證。
  if (isInService || isCompleted || eligibility.eligible) {
    if (options.allowCheckout === false) {
      return treatment?.status === "completed"
        ? { kind: "edit_record", href: workspace, label: "編輯紀錄" }
        : { kind: "fill_record", href: workspace, label: "填寫療程紀錄" };
    }
    return {
      kind: "checkout",
      href: buildCommerceCheckoutHref({
        appointmentId: appointment.id,
        treatmentId: treatment?.id,
      }),
      label: "前往結帳",
    };
  }
  return { kind: "start_service", label: "開始服務" };
}
