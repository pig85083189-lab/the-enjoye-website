"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/Card";
import { loadAppointmentReminderResponses } from "@/lib/line/automations/appointment-reminder-responses-actions";
import type { AppointmentReminderResponseRow } from "@/lib/line/automations/appointment-reminder-confirm-server";
import {
  formatReminderDate, formatReminderTime,
} from "@/lib/line/automations/appointment-reminder-confirm";

/**
 * Backstage record of reminder 是/否 taps: 已確認 / 需改期.
 * Before the Booking SQL runs this shows the not-enabled hint, never a
 * fake empty list.
 */
export function LineAppointmentReminderResponsesCard({
  organizationId,
}: {
  organizationId: string;
}) {
  const [rows, setRows] = useState<AppointmentReminderResponseRow[] | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setMessage("");
    void loadAppointmentReminderResponses(organizationId).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      setRows(result.rows);
    });
    return () => {
      cancelled = true;
    };
  }, [organizationId]);

  return (
    <Card padding="md" data-line-reminder-responses>
      <h2 className="text-[15px] font-semibold text-text">預約提醒回覆</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-secondary-text">
        客人點「方便前來」會記錄已確認；點「不方便，需改期」會記錄需改期並通知主管。
      </p>
      {message ? (
        <p className="mt-3 break-words text-[13px] leading-relaxed text-secondary-text">
          {message}
        </p>
      ) : rows === null ? (
        <p className="mt-3 text-[13px] text-secondary-text">讀取中…</p>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-[13px] text-secondary-text">尚無客人回覆。</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {rows.map((row) => (
            <li
              key={row.appointmentId}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-border bg-white px-3 py-2.5"
            >
              <span
                className={
                  row.response === "CONFIRMED"
                    ? "shrink-0 rounded-full bg-[#E6F4EA] px-2.5 py-1 text-[12px] font-medium text-[#1A6B3C]"
                    : "shrink-0 rounded-full bg-[#FDECEA] px-2.5 py-1 text-[12px] font-medium text-[#B3261E]"
                }
              >
                {row.response === "CONFIRMED" ? "已確認" : "需改期"}
              </span>
              <span className="min-w-0 break-words text-[13px] text-text">
                {row.customerName || "（未填姓名）"}
                {row.serviceName ? `・${row.serviceName}` : ""}
                {row.staffName ? `・${row.staffName}` : ""}
              </span>
              <span className="min-w-0 break-words text-[12px] text-secondary-text">
                {row.startsAt
                  ? `${formatReminderDate(row.startsAt)} ${formatReminderTime(row.startsAt)}`
                  : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
