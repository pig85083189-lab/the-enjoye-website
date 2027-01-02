"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Button } from "@/components/ui/Button";
import { TodayPrimaryButton } from "@/components/appointments/TodayPrimaryButton";
import { appointmentCancelUserMessage } from "@/lib/appointments/appointment-write-cancel-ui-error";
import type { CanonicalAppointmentStatus } from "@/lib/appointments/domain";
import {
  getCommerceRevision,
  subscribeCommerce,
} from "@/lib/commerce/checkout-store";
import {
  getTreatmentDraftRevision,
  subscribeTreatmentDrafts,
} from "@/lib/treatment-draft";
import {
  resolveTodayPrimaryAction,
  shouldShowTodayPrimaryAction,
} from "@/lib/today/today-actions";
import type { Appointment } from "@/types";
import type { TreatmentDraft } from "@/types/treatment";
import { cn, formatReminderTag, MEMBERSHIP_LABEL } from "@/lib/utils";

interface AppointmentCardProps {
  appointment: Appointment;
  /** Canonical status from schedule store — preferred for checkout eligibility */
  canonicalStatus?: CanonicalAppointmentStatus;
  readOnly?: boolean;
  treatmentRemoteRead?: boolean;
  remoteTreatment?: TreatmentDraft | null;
  commerceRemoteRead?: boolean;
  allowCheckout?: boolean;
  paidAppointmentIds?: ReadonlyMap<string, string>;
  canCancelStart?: boolean;
  /** Same gate as calendar 標記未到 (role + cancellable status), resolved by TodayDashboard. */
  canMarkNoShow?: boolean;
  onMarkNoShow?: () => Promise<void>;
}

const membershipTone = {
  vip: "vip" as const,
  regular: "neutral" as const,
  new: "new" as const,
};

export function AppointmentCard({
  appointment,
  canonicalStatus,
  readOnly = false,
  treatmentRemoteRead = false,
  remoteTreatment = null,
  commerceRemoteRead = false,
  allowCheckout,
  paidAppointmentIds,
  canCancelStart = false,
  canMarkNoShow = false,
  onMarkNoShow,
}: AppointmentCardProps) {
  const [confirmingNoShow, setConfirmingNoShow] = useState(false);
  const [markingNoShow, setMarkingNoShow] = useState(false);
  const [noShowMessage, setNoShowMessage] = useState("");
  useSyncExternalStore(subscribeCommerce, getCommerceRevision, () => "");
  useSyncExternalStore(
    subscribeTreatmentDrafts,
    () => getTreatmentDraftRevision(appointment.organizationId),
    () => "",
  );

  const isCompleted =
    remoteTreatment?.status === "completed" || appointment.status === "completed";
  const isInProgress =
    remoteTreatment?.status === "draft" ||
    (!remoteTreatment && appointment.status === "in_progress");
  const primary = resolveTodayPrimaryAction(appointment, canonicalStatus, {
    treatmentRemoteRead,
    remoteTreatment,
    commerceRemoteRead,
    allowCheckout,
    paidAppointmentIds,
  });
  const hidePrimary = !shouldShowTodayPrimaryAction(primary.kind, readOnly);
  const customerHref = `/staff/customers/${appointment.customerId}`;
  const isPaid = Boolean(paidAppointmentIds?.has(appointment.id));
  const recordPending = isPaid && remoteTreatment?.status !== "completed";

  return (
    <Card
      padding="none"
      className={cn(
        "overflow-hidden transition-opacity",
        isCompleted && "opacity-70",
        isInProgress &&
          "border-primary/40 shadow-[0_1px_3px_rgba(201,121,125,0.12)] ring-1 ring-primary/10",
      )}
    >
      <div
        className={cn(
          "relative grid gap-3 p-4",
          "sm:grid-cols-[4.5rem_minmax(0,1fr)_auto] sm:items-start sm:gap-x-4",
          isInProgress && "bg-primary-light/25",
        )}
      >
        {isInProgress ? (
          <span
            className="absolute inset-y-0 left-0 w-1 bg-primary"
            aria-hidden
          />
        ) : null}

        <time
          className={cn(
            "font-display text-xl font-medium tracking-tight tabular-nums text-text sm:pt-0.5 sm:text-2xl",
            isCompleted && "text-secondary-text",
          )}
        >
          {appointment.time}
        </time>

        <div className="min-w-0 space-y-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <h3
              className={cn(
                "text-base font-semibold text-text sm:text-[17px]",
                isCompleted && "text-secondary-text",
              )}
            >
              {appointment.customerName}
            </h3>
            <Badge
              tone={membershipTone[appointment.membership]}
              className="px-2 py-0.5 text-[11px] font-medium"
            >
              {MEMBERSHIP_LABEL[appointment.membership]}
            </Badge>
          </div>

          <p className="text-sm leading-snug text-secondary-text">
            <span className="line-clamp-2">
              {appointment.serviceName}
              <span className="mx-1.5 text-border">·</span>
              {appointment.durationMinutes}分鐘
            </span>
          </p>

          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={appointment.status} />
            {recordPending ? (
              <span className="inline-flex items-center rounded-full bg-[#F6E3C8] px-2 py-0.5 text-[11px] font-medium text-[#8A5A1D]">
                待填紀錄
              </span>
            ) : isPaid ? (
              <span className="inline-flex items-center rounded-full bg-[#E8F3EC] px-2 py-0.5 text-[11px] font-medium text-[#4F7A5C]">
                已結帳
              </span>
            ) : null}
            {appointment.notes.map((note) => (
              <span
                key={note}
                className="inline-flex max-w-[14rem] items-center truncate rounded-full border border-border bg-[#FAF7F5] px-2 py-0.5 text-[11px] font-medium text-secondary-text"
              >
                {formatReminderTag(note)}
              </span>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5 sm:min-w-[7.5rem] sm:items-stretch">
          {hidePrimary ? null : (
            <TodayPrimaryButton
              appointment={appointment}
              action={primary}
              treatmentRemoteRead={treatmentRemoteRead}
              canCancelStart={canCancelStart}
              isPaid={isPaid}
            />
          )}
          {canMarkNoShow && onMarkNoShow && !isInProgress && !isCompleted ? (
            confirmingNoShow ? (
              <div className="rounded-2xl bg-[#FAF7F5] px-3 py-2.5 text-center">
                <p className="text-xs text-secondary-text">
                  確定標記這位客人未到？時段會釋放
                </p>
                <div className="mt-2 flex gap-2">
                  <Button
                    variant="outline"
                    className="min-h-9 flex-1 px-3 text-xs"
                    disabled={markingNoShow}
                    onClick={() => setConfirmingNoShow(false)}
                  >
                    先不要
                  </Button>
                  <Button
                    className="min-h-9 flex-1 px-3 text-xs"
                    disabled={markingNoShow}
                    onClick={async () => {
                      if (markingNoShow) return;
                      setMarkingNoShow(true);
                      setNoShowMessage("");
                      try {
                        await onMarkNoShow();
                        setConfirmingNoShow(false);
                        setNoShowMessage("已標記未到，時段已釋放。");
                      } catch (err) {
                        setNoShowMessage(
                          appointmentCancelUserMessage(err).replaceAll(
                            "取消",
                            "標記未到",
                          ),
                        );
                      } finally {
                        setMarkingNoShow(false);
                      }
                    }}
                  >
                    {markingNoShow ? "標記中…" : "確認標記未到"}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="outline"
                fullWidth
                className="min-h-9 px-3 text-xs text-[#B15B5B]"
                onClick={() => {
                  setNoShowMessage("");
                  setConfirmingNoShow(true);
                }}
              >
                標記未到
              </Button>
            )
          ) : null}
          {noShowMessage ? (
            <p className="text-xs text-red-700" role="alert">
              {noShowMessage}
            </p>
          ) : null}
          <Link
            href={customerHref}
            className="inline-flex min-h-9 items-center justify-center gap-1 whitespace-nowrap text-sm text-secondary-text transition-colors hover:text-primary"
          >
            客戶資料
            <ArrowRight className="h-3.5 w-3.5 opacity-70" aria-hidden />
          </Link>
        </div>
      </div>
    </Card>
  );
}
