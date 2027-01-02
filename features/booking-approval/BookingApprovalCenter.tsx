"use client";
import { useCallback, useEffect, useState } from "react";

type Appt = {
  id: string; staffId: string; staffName: string; customerName: string;
  serviceName: string; startsAt: string; endsAt: string; status: string;
  customerNote: string | null; partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null;
  approvalStatus: string | null; requestedAt: string;
  overdue: boolean; rejectionReason: string | null;
};
type Notif = {
  id: string; appointment_id: string; kind: string; recipient_staff_id: string;
  status: string; attempts: number; last_error: string | null;
};
type Data = {
  pending: Appt[]; decided: Appt[]; notifications: Notif[];
  bindings: { staff_id: string; line_user_id_hint: string | null; status: string }[];
  staff: { user_id: string; display_name: string; role: string }[];
  ownerBinding: { staff_user_id: string; line_user_id_hint: string | null } | null;
  ownerBindingReadable: boolean;
  pushOpen: boolean; remindMinutes: number; sqlReady: boolean;
};

const PUSH_LABEL: Record<string, string> = {
  QUEUED: "待推播", SENDING: "推播中", ACCEPTED: "LINE 已推播",
  FAILED: "推播失敗", SEND_CLOSED: "推播未開啟（未發送）", UNBOUND: "收件人未綁 LINE（未發送）",
};

function when(a: Appt) {
  const f = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", month: "numeric", day: "numeric", weekday: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const e = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  return `${f.format(new Date(a.startsAt))}–${e.format(new Date(a.endsAt))}`;
}

function partyBadge(a: Appt): string | null {
  return a.partySize === 2 && (a.partyIndex === 1 || a.partyIndex === 2)
    ? `同行2人・第${a.partyIndex}位` : null;
}
function companionLine(a: Appt): string | null {
  if (!partyBadge(a)) return null;
  const companion = [a.companionServiceName, a.companionStaffName]
    .map((v) => (v ?? "").trim()).filter(Boolean).join("／");
  return companion ? `同行另一位：${companion}` : null;
}
function partySuffix(a: Appt): string {
  // Group bookings show the badge instead; legacy notes keep "N 人".
  return !partyBadge(a) && a.partySize ? `・${a.partySize} 人` : "";
}

export function BookingApprovalCenter() {
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [bindCode, setBindCode] = useState<{ staffId: string; code: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/staff/booking-approvals", { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) { setMessage(body.message ?? "讀取失敗"); return; }
    setData(body as Data);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(payload: Record<string, unknown>, key: string) {
    setBusy(key); setMessage("");
    try {
      const res = await fetch("/api/staff/booking-approvals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      const push = body.push ? `；${body.push.message}` : "";
      setMessage(`${body.message ?? (res.ok ? "完成" : "失敗")}${push}`);
      if (body.code) setBindCode({ staffId: String(payload.staffId), code: body.code });
      await load();
    } finally { setBusy(""); }
  }

  if (!data) return <main className="mx-auto max-w-3xl p-4"><h1 className="text-xl font-bold">預約審核</h1><p className="mt-3 text-sm">{message || "載入中…"}</p></main>;

  const notifFor = (id: string) => data.notifications.filter((n) => n.appointment_id === id);
  const bound = new Set(data.bindings.filter((b) => b.status === "active").map((b) => b.staff_id));

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-4 pb-24">
      <header>
        <h1 className="text-xl font-bold">預約審核</h1>
        <p className="mt-1 text-sm opacity-80">
          客人預約後會推播官方 LINE 給已綁定主管（客人／員工／時間／課程），主管在 LINE 按「確定通過」或「拒絕」，也可以在這裡審核；通過後自動推播員工，拒絕會通知已綁定客人。待審核期間時段保留。
          {!data.pushOpen && " 目前 LINE 推播開關未開啟：通過後只會記錄「未發送」，不會假裝已推播。"}
          {!data.sqlReady && " 資料表尚未就緒，請先執行 Booking SQL。"}
        </p>
        {message && <p role="status" className="mt-2 rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{message}</p>}
      </header>

      <section className="space-y-3">
        <h2 className="font-semibold">待審核（{data.pending.length}）</h2>
        {data.pending.length === 0 && <p className="text-sm opacity-70">目前沒有待審核預約。</p>}
        {data.pending.map((a) => (
          <article key={a.id} className="rounded-2xl border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{a.customerName || "客人"}</strong>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">待審核・時段保留</span>
              {partyBadge(a) && <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">{partyBadge(a)}</span>}
              {a.overdue && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800">逾時未審（超過 {data.remindMinutes} 分鐘）</span>}
              {!bound.has(a.staffId) && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs">員工未綁 LINE</span>}
              {notifFor(a.id).some((n) => n.kind === "MANAGER_NEW" && n.status === "ACCEPTED")
                && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-900">已推播主管 LINE</span>}
            </div>
            <p className="mt-2 text-sm">{when(a)}・{a.serviceName}{partySuffix(a)}・員工 {a.staffName}</p>
            {companionLine(a) && <p className="mt-1 text-sm font-medium">{companionLine(a)}</p>}
            {a.customerNote && <p className="mt-1 text-sm opacity-80">備註：{a.customerNote}</p>}
            <div className="mt-3 flex gap-2">
              <button disabled={busy === a.id} onClick={() => void act({ action: "approve", appointmentId: a.id }, a.id)}
                className="min-h-11 flex-1 rounded-xl bg-emerald-600 px-4 font-semibold text-white disabled:opacity-50">通過並推播員工</button>
              <button disabled={busy === a.id}
                onClick={() => { const reason = window.prompt("拒絕原因（可留空）") ?? undefined;
                  if (reason !== undefined) void act({ action: "reject", appointmentId: a.id, reason }, a.id); }}
                className="min-h-11 flex-1 rounded-xl border border-red-300 px-4 font-semibold text-red-700 disabled:opacity-50">拒絕・釋放時段</button>
            </div>
          </article>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">員工／主管 LINE 綁定</h2>
        <p className="text-sm opacity-80">產生綁定碼後，請對方在 10 分鐘內把碼傳到官方 LINE。主管（OWNER／MANAGER）綁定後才會收到新預約審核按鈕，也才能在 LINE 內通過／拒絕。已綁定：{bound.size} 人。
          {data.ownerBindingReadable
            ? (data.ownerBinding
              ? ` 既有店長綁定：已綁（${data.ownerBinding.line_user_id_hint ?? "••••"}），主管通知會一併送到該 LINE。`
              : " 既有店長綁定：未綁，請用下方綁定碼綁定主管。")
            : " 既有店長綁定狀態讀不到（需先執行主管 LINE 審核 SQL），不代表未綁。"}</p>
        <div className="flex flex-wrap gap-2">
          {data.staff.map((s) => (
            <button key={s.user_id} disabled={busy === s.user_id}
              onClick={() => void act({ action: "start_staff_bind", staffId: s.user_id }, s.user_id)}
              className="min-h-11 rounded-xl border px-3 text-sm disabled:opacity-50">
              {s.display_name}（{s.role}）{bound.has(s.user_id) ? "・已綁" : "・產生綁定碼"}
            </button>
          ))}
        </div>
        {bindCode && <p className="rounded-lg bg-emerald-50 p-3 text-sm">綁定碼：<strong className="text-lg tracking-widest">{bindCode.code}</strong>（10 分鐘內傳到官方 LINE）</p>}
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">最近審核結果</h2>
        {data.decided.length === 0 && <p className="text-sm opacity-70">尚無紀錄。</p>}
        {data.decided.map((a) => (
          <article key={a.id} className="rounded-2xl border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{a.customerName || "客人"}</strong>
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs">
                {a.approvalStatus === "APPROVED" ? "已通過・預約成立" : "已拒絕・時段釋放"}
              </span>
              {partyBadge(a) && <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">{partyBadge(a)}</span>}
            </div>
            <p className="mt-2 text-sm">{when(a)}・{a.serviceName}{partySuffix(a)}・員工 {a.staffName}</p>
            {companionLine(a) && <p className="mt-1 text-sm font-medium">{companionLine(a)}</p>}
            {a.customerNote && <p className="mt-1 text-sm opacity-80">備註：{a.customerNote}</p>}
            {a.rejectionReason && <p className="mt-1 text-sm opacity-80">拒絕原因：{a.rejectionReason}</p>}
            {notifFor(a.id).map((n) => (
              <div key={n.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span>{n.kind === "STAFF_APPROVED" ? "員工推播" : "主管逾時提醒"}：{PUSH_LABEL[n.status] ?? n.status}
                  {n.attempts > 0 ? `（嘗試 ${n.attempts} 次）` : ""}</span>
                {n.last_error && <span className="opacity-70">{n.last_error}</span>}
                {n.status !== "ACCEPTED" && (
                  <button disabled={busy === n.id} onClick={() => void act({ action: "retry_push", notificationId: n.id }, n.id)}
                    className="min-h-9 rounded-lg border px-3 disabled:opacity-50">重試推播</button>
                )}
              </div>
            ))}
          </article>
        ))}
      </section>
    </main>
  );
}
