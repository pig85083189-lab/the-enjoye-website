"use client";

import { useEffect, useState } from "react";

export type SettledAppointmentsState =
  | { status: "off" }
  | { status: "loading" }
  | { status: "data"; settledIds: ReadonlySet<string>; collectedIds: ReadonlySet<string>; complete: boolean }
  | { status: "error"; message: string };

/**
 * Ask the server which candidate appointments already have a COMPLETED
 * receipt. Bounded to the candidate ids on screen; refetches when the ids
 * change or refreshKey bumps (e.g. right after a checkout completes).
 */
export function useSettledAppointments(input: {
  organizationId: string;
  appointmentIds: readonly string[];
  enabled: boolean;
  refreshKey?: number;
}): SettledAppointmentsState {
  const idsKey = JSON.stringify([...new Set(input.appointmentIds)].sort());
  const requestKey = `${input.organizationId}:${input.refreshKey ?? 0}:${idsKey}`;
  const [result, setResult] = useState<{
    key: string;
    state: Exclude<SettledAppointmentsState, { status: "off" } | { status: "loading" }>;
  } | null>(null);

  useEffect(() => {
    if (!input.enabled || idsKey === "[]") return undefined;
    const controller = new AbortController();
    void (async () => {
      try {
        const allIds = JSON.parse(idsKey) as string[];
        const batches: string[][] = [];
        for (let i = 0; i < allIds.length; i += 500) {
          batches.push(allIds.slice(i, i + 500));
        }
        const settledIds = new Set<string>();
        const collectedIds = new Set<string>();
        let complete = true;
        for (const appointmentIds of batches) {
          const response = await fetch("/api/staff/commerce/settled-appointments", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              organizationId: input.organizationId,
              appointmentIds,
            }),
            signal: controller.signal,
          });
          const rows = (await response.json()) as {
            settledAppointmentIds?: unknown;
            collectedAppointmentIds?: unknown;
            complete?: unknown;
            error?: unknown;
          };
          if (!response.ok || !Array.isArray(rows.settledAppointmentIds)) {
            throw new Error(
              typeof rows.error === "string"
                ? rows.error
                : "結帳狀態暫時無法確認，請勿重複收款",
            );
          }
          for (const id of rows.settledAppointmentIds) {
            if (typeof id === "string") settledIds.add(id);
          }
          if (Array.isArray(rows.collectedAppointmentIds)) {
            for (const id of rows.collectedAppointmentIds) {
              if (typeof id === "string") collectedIds.add(id);
            }
          }
          if (rows.complete === false) complete = false;
        }
        if (controller.signal.aborted) return;
        setResult({
          key: requestKey,
          state: { status: "data", settledIds, collectedIds, complete },
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult({
          key: requestKey,
          state: {
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "結帳狀態暫時無法確認，請勿重複收款",
          },
        });
      }
    })();
    return () => controller.abort();
    // requestKey covers organizationId, refreshKey and the id set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.enabled, requestKey]);

  if (!input.enabled || idsKey === "[]") {
    return { status: "data", settledIds: new Set(), collectedIds: new Set(), complete: true };
  }
  if (!result || result.key !== requestKey) return { status: "loading" };
  return result.state;
}
