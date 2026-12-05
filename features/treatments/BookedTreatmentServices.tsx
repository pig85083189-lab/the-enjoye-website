"use client";

import { useEffect, useState } from "react";

type ServiceRow = {
  service_id: string;
  name_snapshot: string;
  price_minor: number;
  duration_minutes: number;
};

type AddonRow = {
  addon_id: string;
  name_snapshot: string;
  price_twd: number;
  duration_minutes: number;
};

type Selection = {
  appointmentId: string;
  items: { id: string; name: string; price: number; minutes: number }[];
};

export function BookedTreatmentServices({ appointmentId }: { appointmentId: string }) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ appointmentId });
    void (async () => {
      try {
        const response = await fetch(`/api/staff/appointment-addons?${query}`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Booking details unavailable");
        const { services = [], addons = [] }: { services?: ServiceRow[]; addons?: AddonRow[] } =
          await response.json();
        if (controller.signal.aborted) return;
        setSelection({
          appointmentId,
          items: [
            ...services.map(row => ({
              id: `service:${row.service_id}`,
              name: row.name_snapshot,
              price: row.price_minor,
              minutes: row.duration_minutes,
            })),
            ...addons.map(row => ({
              id: `addon:${row.addon_id}`,
              name: row.name_snapshot,
              price: row.price_twd,
              minutes: row.duration_minutes,
            })),
          ],
        });
        setFailedId(null);
      } catch {
        if (!controller.signal.aborted) setFailedId(appointmentId);
      }
    })();
    return () => controller.abort();
  }, [appointmentId]);

  if (failedId === appointmentId) {
    return <p className="mb-4 text-sm text-secondary-text" role="status">預約服務明細暫時無法載入</p>;
  }

  const items = selection?.appointmentId === appointmentId ? selection.items : [];
  if (!items.length) return null;

  return (
    <section className="mb-4 rounded-2xl bg-[#FAF7F5] px-4 py-3 text-sm">
      <h2 className="font-semibold text-text">預約服務明細</h2>
      <ul className="mt-2 space-y-2">
        {items.map(item => (
          <li key={item.id} className="flex flex-wrap justify-between gap-x-3">
            <span>{item.name}</span>
            <span className="text-secondary-text">NT$ {item.price} · {item.minutes} 分鐘</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
