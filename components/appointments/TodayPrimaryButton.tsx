"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { submitTreatmentRemoteCreate } from "@/features/treatments/use-treatment-remote-write";
import { setAppointmentStatus } from "@/lib/appointment-store";
import { emitTreatmentRemoteWriteRefresh } from "@/lib/treatments/treatment-write-refresh";
import { TreatmentDuplicateError } from "@/lib/treatments/treatment-write-errors";
import { clearDraft, createEmptyDraft, loadDraft, saveDraft } from "@/lib/treatment-draft";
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
  canCancelStart = false,
  isPaid = false,
}: {
  appointment: Appointment;
  action: TodayPrimaryAction;
  treatmentRemoteRead?: boolean;
  className?: string;
  /** OWNER/MANAGER only — server re-checks role, paid state and empty draft. */
  canCancelStart?: boolean;
  isPaid?: boolean;
}) {
  const [starting, setStarting] = useState(false);
  const [confirmingStart, setConfirmingStart] = useState(false);
  const [confirmingCancelStart, setConfirmingCancelStart] = useState(false);
  const [cancellingStart, setCancellingStart] = useState(false);
  const [cancelStartMessage, setCancelStartMessage] = useState("");
  const [error, setError] = useState("");

  if (action.kind === "none") return null;

  async function cancelStart() {
    if (cancellingStart) return;
    setCancellingStart(true);
    setCancelStartMessage("");
    try {
      if (treatmentRemoteRead) {
        const response = await fetch("/api/staff/treatments/cancel-start", {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            organizationId: appointment.organizationId,
            appointmentId: appointment.id,
          }),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(result?.error || "取消開始失敗，請再按一次。");
        }
        // Same invalidation signal start-service emits: remote treatment
        // lists (Today cards/counts, calendar quick view) refetch, the
        // deleted draft drops out, and the card returns to 已到店／開始服務
        // immediately instead of staying 服務中 until a manual reload.
        emitTreatmentRemoteWriteRefresh({
          organizationId: appointment.organizationId,
          customerId: appointment.customerId,
          appointmentId: appointment.id,
        });
      } else {
        const draft = loadDraft(appointment.organizationId, appointment.id);
        if (draft && !isEmptyLocalDraft(draft)) {
          throw new Error("療程紀錄已填寫，不能取消開始。");
        }
        clearDraft(appointment.organizationId, appointment.id);
        setAppointmentStatus(
          appointment.id,
          "ARRIVED" as Appointment["status"],
          appointment.organizationId,
        );
      }
      setConfirmingCancelStart(false);
      setCancelStartMessage("已取消開始，回到已到店。");
    } catch (err) {
      setCancelStartMessage(
        err instanceof Error ? err.message : "取消開始失敗，請再按一次。",
      );
    } finally {
      setCancellingStart(false);
    }
  }

  if (action.kind !== "start_service") {
    return (
      <div>
        <Link href={action.href} className="block">
          <Button fullWidth className={className ?? "min-h-10 px-4 text-sm"}>
            {action.label}
          </Button>
        </Link>
        {action.kind === "checkout" && canCancelStart && !isPaid ? (
          confirmingCancelStart ? (
            <div className="mt-1.5 rounded-2xl bg-[#FAF7F5] px-3 py-2.5 text-center">
              <p className="text-xs text-secondary-text">
                確定取消開始？空的療程草稿會刪除，回到已到店。
              </p>
              <div className="mt-2 flex gap-2">
                <Button
                  variant="outline"
                  className="min-h-9 flex-1 px-3 text-xs"
                  disabled={cancellingStart}
                  onClick={() => setConfirmingCancelStart(false)}
                >
                  先不要
                </Button>
                <Button
                  className="min-h-9 flex-1 px-3 text-xs"
                  disabled={cancellingStart}
                  onClick={cancelStart}
                >
                  {cancellingStart ? "取消中…" : "確認取消開始"}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              fullWidth
              className="mt-1.5 min-h-9 px-3 text-xs text-[#B15B5B]"
              onClick={() => {
                setCancelStartMessage("");
                setConfirmingCancelStart(true);
              }}
            >
              取消開始
            </Button>
          )
        ) : null}
        {cancelStartMessage ? (
          <p className="mt-1 text-xs text-red-700" role="alert">
            {cancelStartMessage}
          </p>
        ) : null}
      </div>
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
      {confirmingStart ? (
        <div className="rounded-2xl bg-[#FAF7F5] px-3 py-2.5 text-center">
          <p className="text-xs text-secondary-text">
            確定開始服務？客人到了再按。
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              variant="outline"
              className="min-h-9 flex-1 px-3 text-xs"
              disabled={starting}
              onClick={() => setConfirmingStart(false)}
            >
              先不要
            </Button>
            <Button
              className="min-h-9 flex-1 px-3 text-xs"
              disabled={starting}
              onClick={async () => {
                await startService();
                setConfirmingStart(false);
              }}
            >
              {starting ? "開始中…" : "確認開始"}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          fullWidth
          className={className ?? "min-h-10 px-4 text-sm"}
          disabled={starting}
          onClick={() => setConfirmingStart(true)}
        >
          {action.label}
        </Button>
      )}
      {error ? (
        <p className="mt-1 text-xs text-red-700" role="alert">
          {error}
        </p>
      ) : null}
      {cancelStartMessage ? (
        <p className="mt-1 text-xs text-red-700" role="alert">
          {cancelStartMessage}
        </p>
      ) : null}
    </div>
  );
}

function isEmptyLocalDraft(draft: ReturnType<typeof loadDraft>): boolean {
  if (!draft) return true;
  return (
    draft.status === "draft" &&
    draft.assessment.concerns.length === 0 &&
    !draft.assessment.clientFocus.trim() &&
    draft.bodyMarkers.length === 0 &&
    !draft.bodyMapNote.trim() &&
    draft.operations.length === 0 &&
    draft.products.length === 0 &&
    draft.photos.length === 0 &&
    !draft.professionalNote.trim() &&
    !draft.clientFeeling.trim() &&
    !draft.discomfortNote.trim()
  );
}
