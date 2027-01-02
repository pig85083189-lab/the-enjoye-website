"use client";
import { useCallback, useEffect, useState } from "react";

type Settings = {
  enabled: boolean;
  serviceStartTime: string;
  serviceEndTime: string;
  answerCourses: boolean;
  answerStoreInfo: boolean;
  answerAvailability: boolean;
  handoffOnBooking: boolean;
  storeAddress: string;
  storeHoursText: string;
  storePhone: string;
  toneExamples: string;
  extraHandoffKeywords: string;
};
type Recent = {
  id: string;
  category: string;
  outcome: string;
  customer_text: string;
  reply_text: string | null;
  handoff_reason: string | null;
  manager_notified: boolean;
  created_at: string;
  learned?: boolean;
};
type Data = {
  ready: boolean;
  settings: Settings;
  anthropicKeyConfigured: boolean;
  today: { conversations: number; aiReplied: number; handoffs: number };
  recent: Recent[];
  learningReady?: boolean;
};

const CATEGORY_LABEL: Record<string, string> = {
  course_price: "課程／價格",
  store_info: "地址／營業",
  booking: "預約詢問",
  complaint: "客訴",
  refund: "退款",
  body_condition: "身體狀況",
  discount: "折扣要求",
  non_text: "非文字訊息",
  unknown: "轉真人",
};
const OUTCOME_LABEL: Record<string, string> = {
  AI_REPLIED: "AI 已回",
  HANDOFF: "已轉真人",
  REPLY_FAILED: "回覆失敗",
};

const card = "rounded-2xl border border-[#E8DDD3] bg-white p-4 shadow-sm";
const label = "text-sm font-semibold text-[#4A3428]";
const hint = "mt-1 text-xs leading-5 text-[#8A7364]";
const input =
  "mt-1 min-h-11 w-full rounded-xl border border-[#E0D2C4] bg-[#FAF7F5] px-3 py-2 text-base text-[#4A3428] outline-none focus:border-[#B08968]";

function Toggle(props: {
  checked: boolean;
  onChange: (value: boolean) => void;
  title: string;
  description: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-h-11 items-start gap-3 py-2">
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
        className="mt-1 h-5 w-5 shrink-0 accent-[#8A5A44]"
      />
      <span>
        <span className={label}>{props.title}</span>
        <span className="block text-xs leading-5 text-[#8A7364]">{props.description}</span>
      </span>
    </label>
  );
}

export function LineAiCustomerServiceCenter() {
  const [data, setData] = useState<Data | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [learnMessages, setLearnMessages] = useState<Record<string, string>>({});
  const [learningId, setLearningId] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/staff/line-ai-customer-service", { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      setMessage(body.message ?? "讀取失敗，請重新整理");
      return;
    }
    setData(body as Data);
    setSettings((body as Data).settings);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!settings) return;
    setSaving(true);
    setSaveMessage("");
    try {
      const res = await fetch("/api/staff/line-ai-customer-service", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_settings", settings }),
      });
      const body = await res.json().catch(() => ({}));
      setSaveMessage(body.message ?? (res.ok ? "已儲存" : "儲存失敗"));
      if (res.ok && body.settings) setSettings(body.settings as Settings);
      if (res.ok) await load();
    } catch {
      setSaveMessage("儲存失敗，請檢查網路後再試");
    } finally {
      setSaving(false);
    }
  }

  async function teach(row: Recent, action: "save_example" | "mark_good") {
    setLearningId(row.id);
    setLearnMessages((m) => ({ ...m, [row.id]: "" }));
    try {
      const res = await fetch("/api/staff/line-ai-customer-service", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          conversationId: row.id,
          staffReply: drafts[row.id] ?? "",
        }),
      });
      const body = await res.json().catch(() => ({}));
      setLearnMessages((m) => ({
        ...m,
        [row.id]: body.message ?? (res.ok ? "存好了，AI 會照這樣學" : "儲存失敗"),
      }));
      if (res.ok) await load();
    } catch {
      setLearnMessages((m) => ({ ...m, [row.id]: "儲存失敗，請檢查網路後再試" }));
    } finally {
      setLearningId("");
    }
  }

  if (!data || !settings) {
    return (
      <main className="mx-auto max-w-3xl p-4">
        <h1 className="text-xl font-bold text-[#4A3428]">LINE AI 客服</h1>
        <p className="mt-3 text-sm text-[#8A7364]">{message || "載入中…"}</p>
      </main>
    );
  }

  const patch = (part: Partial<Settings>) => setSettings({ ...settings, ...part });

  return (
    <main className="mx-auto max-w-3xl space-y-4 bg-[#FAF7F5] p-4 pb-24">
      <header>
        <h1 className="text-xl font-bold text-[#4A3428]">LINE AI 客服</h1>
        <p className="mt-1 text-sm leading-6 text-[#8A7364]">
          客人 LINE 問課程、價格、空位、地址由 AI 先回；客訴、退款、身體狀況、折扣要求一律先安撫再轉真人並通知主管。
          價格以後台課程為準，不確定就轉真人，不給折扣、不承諾退款、不保證療效，預約仍由主管確認。
        </p>
        {message && (
          <p role="status" className="mt-2 rounded-xl bg-amber-100 p-3 text-sm text-amber-900">
            {message}
          </p>
        )}
        {!data.ready && (
          <p role="status" className="mt-2 rounded-xl bg-amber-100 p-3 text-sm text-amber-900">
            資料表尚未就緒：請先在 Booking Supabase（the-enjoye-beauty-os-production）執行 LINE AI
            客服 SQL，再重新整理。在此之前 AI 不會回覆客人。
          </p>
        )}
        {data.ready && !data.anthropicKeyConfigured && (
          <p role="status" className="mt-2 rounded-xl bg-amber-100 p-3 text-sm text-amber-900">
            AI 金鑰（ANTHROPIC_API_KEY）尚未設定：就算開啟開關，AI 也無法回答，客人訊息會改為轉真人並通知主管。
          </p>
        )}
      </header>

      <section className={card} aria-label="今日數字">
        <div className="grid grid-cols-3 gap-3 text-center">
          <div>
            <p className="text-2xl font-bold text-[#4A3428]">{data.today.conversations}</p>
            <p className="text-xs text-[#8A7364]">今日對話</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-[#4A3428]">{data.today.aiReplied}</p>
            <p className="text-xs text-[#8A7364]">AI 已回</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-[#B3543F]">{data.today.handoffs}</p>
            <p className="text-xs text-[#8A7364]">轉真人</p>
          </div>
        </div>
      </section>

      <section className={card}>
        <Toggle
          checked={settings.enabled}
          onChange={(enabled) => patch({ enabled })}
          title="開啟 AI 客服"
          description="關閉時 AI 完全不回覆，客人訊息維持真人處理。開啟後記得按下方儲存。主管自己的 LINE 已綁定、AI 不會回覆；要自己測試請傳「測試：課程多少錢」。"
        />
        <div className="mt-2 grid grid-cols-2 gap-3">
          <div>
            <label className={label} htmlFor="ai-start">服務開始</label>
            <input
              id="ai-start"
              type="time"
              value={settings.serviceStartTime}
              onChange={(e) => patch({ serviceStartTime: e.target.value })}
              className={input}
            />
          </div>
          <div>
            <label className={label} htmlFor="ai-end">服務結束</label>
            <input
              id="ai-end"
              type="time"
              value={settings.serviceEndTime}
              onChange={(e) => patch({ serviceEndTime: e.target.value })}
              className={input}
            />
          </div>
        </div>
        <p className={hint}>台北時間。服務時間外客人訊息會回覆休息中並通知主管，不會被忽略。</p>
      </section>

      <section className={card}>
        <h2 className={label}>回答範圍</h2>
        <Toggle
          checked={settings.answerCourses}
          onChange={(answerCourses) => patch({ answerCourses })}
          title="課程與價格"
          description="只引用後台課程與價格，後台沒有的價格不回答、轉真人。"
        />
        <Toggle
          checked={settings.answerStoreInfo}
          onChange={(answerStoreInfo) => patch({ answerStoreInfo })}
          title="地址與營業資訊"
          description="使用下方填寫的店家資訊，未填寫就轉真人。"
        />
        <Toggle
          checked={settings.answerAvailability}
          onChange={(answerAvailability) => patch({ answerAvailability })}
          title="空位詢問"
          description="AI 只詢問希望的課程與時段，不成立預約、不保證有空位。"
        />
        <Toggle
          checked={settings.handoffOnBooking}
          onChange={(handoffOnBooking) => patch({ handoffOnBooking })}
          title="預約詢問通知主管"
          description="客人想預約時通知主管確認時段（預約仍由主管審核）。"
        />
      </section>

      <section className={card}>
        <h2 className={label}>轉真人條件（固定開啟）</h2>
        <p className={hint}>
          客訴、退款、身體狀況、折扣要求一律轉真人並通知已綁定 LINE 的主管，這四項不能關閉。
          客訴會先道歉安撫再通知主管。
        </p>
        <div className="mt-3">
          <label className={label} htmlFor="ai-keywords">額外轉真人關鍵字</label>
          <textarea
            id="ai-keywords"
            value={settings.extraHandoffKeywords}
            onChange={(e) => patch({ extraHandoffKeywords: e.target.value })}
            placeholder="例如：加盟、批發、媒體採訪（用逗號或換行分隔）"
            rows={2}
            className={input}
          />
        </div>
      </section>

      <section className={card}>
        <h2 className={label}>店家資訊（AI 回答地址時使用）</h2>
        <div className="mt-2 space-y-3">
          <div>
            <label className={label} htmlFor="ai-address">店家地址</label>
            <input
              id="ai-address"
              value={settings.storeAddress}
              onChange={(e) => patch({ storeAddress: e.target.value })}
              placeholder="未填寫時，問地址會轉真人"
              className={input}
            />
          </div>
          <div>
            <label className={label} htmlFor="ai-hours">營業時間說明</label>
            <input
              id="ai-hours"
              value={settings.storeHoursText}
              onChange={(e) => patch({ storeHoursText: e.target.value })}
              placeholder="例如：週一至週六 10:00–20:30，週日公休"
              className={input}
            />
          </div>
          <div>
            <label className={label} htmlFor="ai-phone">聯絡電話</label>
            <input
              id="ai-phone"
              value={settings.storePhone}
              onChange={(e) => patch({ storePhone: e.target.value })}
              className={input}
            />
          </div>
          <div>
            <label className={label} htmlFor="ai-tone">語氣範例</label>
            <textarea
              id="ai-tone"
              value={settings.toneExamples}
              onChange={(e) => patch({ toneExamples: e.target.value })}
              placeholder="貼 1–3 句希望 AI 模仿的回覆語氣（不要寫價格或承諾）"
              rows={3}
              className={input}
            />
          </div>
        </div>
      </section>

      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={saving || !data.ready}
          onClick={() => void save()}
          className="min-h-11 flex-1 rounded-xl bg-[#8A5A44] px-4 font-semibold text-white disabled:opacity-50"
        >
          {saving ? "儲存中…" : "儲存設定"}
        </button>
        {saveMessage && (
          <p role="status" className="text-sm font-semibold text-[#4A3428]">
            {saveMessage}
          </p>
        )}
      </div>

      <section className={card}>
        <h2 className={label}>最近對話</h2>
        <p className={hint}>
          在每則下面寫「如果是我們會怎麼回復」存起來，AI 之後遇到類似問題會參考你們的語氣寫法；價格還是以後台為準。
        </p>
        {data.learningReady === false && data.recent.length > 0 && (
          <p role="status" className="mt-2 rounded-xl bg-amber-100 p-3 text-sm text-amber-900">
            學習功能尚未啟用：請先在 Booking Supabase（the-enjoye-beauty-os-production）執行 LINE AI
            學習範例 SQL，再重新整理。
          </p>
        )}
        {data.recent.length === 0 && (
          <p className="mt-2 text-sm text-[#8A7364]">目前還沒有 AI 客服對話紀錄。</p>
        )}
        <div className="mt-2 space-y-3">
          {data.recent.map((row) => (
            <article key={row.id} className="rounded-xl bg-[#FAF7F5] p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full bg-[#EFE3D8] px-2 py-0.5 font-semibold text-[#8A5A44]">
                  {CATEGORY_LABEL[row.category] ?? row.category}
                </span>
                <span className="rounded-full bg-white px-2 py-0.5 text-[#8A7364]">
                  {OUTCOME_LABEL[row.outcome] ?? row.outcome}
                </span>
                {row.manager_notified && (
                  <span className="rounded-full bg-white px-2 py-0.5 text-[#8A7364]">
                    已通知主管
                  </span>
                )}
                <span className="text-[#8A7364]">
                  {new Intl.DateTimeFormat("zh-TW", {
                    timeZone: "Asia/Taipei",
                    month: "numeric",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  }).format(new Date(row.created_at))}
                </span>
              </div>
              <p className="mt-2 text-sm text-[#4A3428]">客人：{row.customer_text}</p>
              {row.reply_text && (
                <p className="mt-1 text-sm text-[#8A7364]">回覆：{row.reply_text}</p>
              )}
              <div className="mt-3">
                <label className={label} htmlFor={`learn-${row.id}`}>
                  如果是我們會怎麼回復
                  {row.learned && (
                    <span className="ml-2 rounded-full bg-[#E4EFE2] px-2 py-0.5 text-xs font-semibold text-[#4F7A4A]">
                      已學
                    </span>
                  )}
                </label>
                <textarea
                  id={`learn-${row.id}`}
                  value={drafts[row.id] ?? ""}
                  onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: e.target.value }))}
                  placeholder="用你們平常回客人的方式寫一句，AI 會照這樣學語氣"
                  rows={2}
                  maxLength={500}
                  className={input}
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={learningId === row.id}
                    onClick={() => void teach(row, "save_example")}
                    className="min-h-11 rounded-full bg-[#C47A7A] px-4 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {learningId === row.id ? "儲存中…" : "存起來，AI 照這樣學"}
                  </button>
                  {row.reply_text && (
                    <button
                      type="button"
                      disabled={learningId === row.id}
                      onClick={() => void teach(row, "mark_good")}
                      className="min-h-11 rounded-full border border-[#E0D2C4] bg-white px-4 text-sm font-semibold text-[#4A3428] disabled:opacity-50"
                    >
                      這則回得很好
                    </button>
                  )}
                  {learnMessages[row.id] && (
                    <p role="status" className="text-sm font-semibold text-[#4A3428]">
                      {learnMessages[row.id]}
                    </p>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
