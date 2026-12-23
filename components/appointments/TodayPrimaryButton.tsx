"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { submitTreatmentRemoteCreate } from "@/features/treatments/use-treatment-remote-write";
import { setAppointmentStatus } from "@/lib/appointment-store";
import { TreatmentDuplicateError } from "@/lib/treatments/treatment-write-errors";
import { createEmptyDraft, loadDraft, saveDraft } from "@/lib/treatment-draft";
import type { TodayPrimaryAction } from "@/lib/today/today-actions";
import type { Appointment } from "@/types";

/**
 * Today primary CTA. 「開始服務」只建立療程草稿讓卡片進服務中，
 * 不直接進療程紀錄表；結帳完再填紀錄。錯誤顯示在按鈕旁。
 */
export function TodayPrimaryButton({
  appointment,
  action,
  treatmentRemoteRead = false,
  className,
}: {
  appointment: Appointment;
  action: TodayPrimaryAction;
  treatmentRemoteRead?: boolean;
  className?: string;
}) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");

  if (action.kind === "none") return null;

  if (action.kind !== "start_service") {
    return (
      <Link href={action.href} className="block">
        <Button fullWidth className={className ?? "min-h-10 px-4 text-sm"}>
          {action.label}
        </Button>
      </Link>
    );
  }

  async function startService() {
    if (starting) return;
    setStarting(true);
    setError("");
    try {
      if (treatmentRemoteRead) {
        try {
          await submitTreatmentRemoteCreate({
            locationId: appointment.locationId ?? "",
            customerId: appointment.customerId,
            serviceId: appointment.serviceId,
            staffId: appointment.staffId,
            appointmentId: appointment.id,
          });
        } catch (err) {
          // 已有草稿（例如重複點擊）視為已開始服務，卡片會刷新成服務中。
          if (!(err instanceof TreatmentDuplicateError)) throw err;
        }
      } else {
        if (!loadDraft(appointment.organizationId, appointment.id)) {
          saveDraft(
            createEmptyDraft({
              organizationId: appointment.organizationId,
              locationId: appointment.locationId,
              appointmentId: appointment.id,
              customerId: appointment.customerId,
              staffId: appointment.staffId,
              serviceId: appointment.serviceId,
            }),
          );
        }
        setAppointmentStatus(appointment.id, "in_progress", appointment.organizationId);
      }
    } catch {
      setError("開始服務失敗，請再按一次。");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div>
      <Button
        fullWidth
        className={className ?? "min-h-10 px-4 text-sm"}
        disabled={starting}
        onClick={startService}
      >
        {starting ? "開始中…" : action.label}
      </Button>
      {error ? (
        <p className="mt-1 text-xs text-red-700" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
