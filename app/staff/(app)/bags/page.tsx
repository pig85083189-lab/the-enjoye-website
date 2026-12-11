"use client";

/**
 * 福袋管理（簡化版）
 * 三張卡：儲值福袋／課程福袋／精油福袋。
 * 店家只需要「設定獎品規則」，再按「儲存並開始販售」，
 * 系統會依序串接既有的發布／核准／開賣步驟，不用手動做那些步驟。
 * 舊的 /staff/special-activities 保留為進階設定。
 *
 * 安全規則：
 * - 精油福袋販售中時，本頁只顯示狀態與獎項，不提供停售／改價／改版／初始化獎池。
 * - 一鍵開賣只使用「已儲存」的規則；剛改的內容請先按編輯器內的儲存。
 * - 任一步驟失敗就停下並顯示白話原因，不盲目重試寫入。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import QualificationRules from "../special-activities/QualificationRules";
import CourseBagAwardDraft from "../special-activities/CourseBagAwardDraft";

type TopUpTier = {
  id: string; name: string; minimum: string; maximum: string | null; price: number;
  prizes: { name: string; rate: number; stock: number; remaining: number }[] | null;
};
type Activity = {
  id: string; title: string; updated_at: string; status: string;
  draft?: Record<string, unknown> & { title?: string };
  topUp?: { version: number; displayVersion: number | null; approved: boolean; salesEnabled: boolean; tiers: TopUpTier[] };
};
type CourseSale = { state: "closed" | "open" | "paused"; revision: string | null; releaseId?: string | null };
type CourseEditor = {
  settings: { title: string; drawDays: number; awards: { name: string; coursePrice: number; initialStock: number; purchaseRule: { limit: number; mode: string }; courses: { id: string; name: string }[] }[] } | null;
  revision: string | null; candidateId: string | null; releaseId: string | null;
  selling: boolean; availableStock: number; canApprove: boolean;
};
type OilRelease = {
  version: number; updatedAt: string; published: boolean; selling: boolean; saleVersion: number | null;
  prizes: { name: string; stock: number; weight: number; policy?: { amount?: number } }[];
};

const COURSE_BAG_ACTIVITY_ID = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
const money = (value: number) => "NT$ " + value.toLocaleString("zh-TW");
const cardClass = "min-w-0 space-y-3 rounded-2xl border border-[#ebdbb8] bg-[#fffaf6] p-4";
const primaryButton = "min-h-11 rounded-xl bg-[#81152f] px-4 py-2 font-semibold text-white disabled:opacity-45";
const secondaryButton = "min-h-11 rounded-xl border border-[#c9aa70] bg-white px-4 py-2 font-semibold text-[#81152f] disabled:opacity-45";

async function requestJson(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "操作未完成，請稍後再試。");
  return data;
}
const postJson = (url: string, body: unknown) =>
  requestJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function StatusBadge({ selling, label }: { selling: boolean | null; label?: string }) {
  const text = label ?? (selling === null ? "讀取中" : selling ? "販售中" : "未開賣");
  return (
    <span className={"inline-block rounded-full px-3 py-1 text-sm font-semibold " +
      (selling ? "bg-[#e7f3e4] text-[#2f6b2f]" : "bg-[#f2e6d9] text-[#7a5a3a]")}>
      {text}
    </span>
  );
}

export default function BagsPage() {
  const { membership, organization } = useOrganization();
  const canManage = ["OWNER", "MANAGER"].includes(membership?.role ?? "");
  const [activities, setActivities] = useState<Activity[]>([]);
  const [courseSale, setCourseSale] = useState<CourseSale | null>(null);
  const [courseEditor, setCourseEditor] = useState<CourseEditor | null>(null);
  const [oilRelease, setOilRelease] = useState<OilRelease | null>(null);
  const [openCard, setOpenCard] = useState<string>("");
  const [busyCard, setBusyCard] = useState<string>("");
  const [notices, setNotices] = useState<Record<string, string>>({});
  const lock = useRef(false);

  const titleOf = (a?: Activity) => a?.draft?.title || a?.title || "";
  const topUpActivity = activities.find(a => a.topUp);
  const courseActivity =
    activities.find(a => a.id === COURSE_BAG_ACTIVITY_ID) ??
    activities.find(a => a !== topUpActivity && titleOf(a).includes("課程"));
  const oilActivity =
    activities.find(a => a !== topUpActivity && a !== courseActivity && titleOf(a).includes("精油")) ??
    activities.find(a => a !== topUpActivity && a !== courseActivity && a.status === "published");

  const setNotice = (card: string, text: string) =>
    setNotices(previous => ({ ...previous, [card]: text }));

  const loadActivities = useCallback(async () => {
    const data = await requestJson("/api/staff/special-activities");
    setActivities(data.activities as Activity[]);
    return data.activities as Activity[];
  }, []);

  const loadCourse = useCallback(async () => {
    const [sale, editor] = await Promise.all([
      requestJson("/api/staff/special-activities/course-bag-sale"),
      requestJson("/api/staff/special-activities/course-bag-award-editor"),
    ]);
    setCourseSale(sale as CourseSale);
    setCourseEditor(editor as CourseEditor);
  }, []);

  const loadOil = useCallback(async (activityId: string) => {
    if (!organization?.id || !activityId) return;
    const query = new URLSearchParams({ organizationId: organization.id, oilReleaseActivity: activityId });
    const data = await requestJson("/api/staff/products/receipts?" + query.toString());
    setOilRelease(data.release as OilRelease);
  }, [organization?.id]);

  useEffect(() => {
    void loadActivities().catch(() => setNotice("page", "活動資料讀取失敗，請重新整理。"));
    void loadCourse().catch(() => setNotice("course", "課程福袋狀態讀取失敗。"));
  }, [loadActivities, loadCourse]);

  useEffect(() => {
    if (oilActivity?.id) {
      void loadOil(oilActivity.id).catch(() => setNotice("oil", "精油福袋狀態讀取失敗。"));
    }
    // 只在精油活動確定後讀一次；重新讀取由按鈕觸發。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oilActivity?.id, organization?.id]);

  /** 儲值福袋一鍵：發布 → 核准 → 開賣（只用已儲存的規則） */
  async function startTopUpSale() {
    if (lock.current || !topUpActivity) return;
    if (!window.confirm("用已儲存的儲值福袋規則開始販售？\n系統會依序自動發布、核准、開啟販售。\n剛改的內容請先按編輯器內的儲存。")) return;
    lock.current = true;
    setBusyCard("topup");
    try {
      let list = await loadActivities();
      let activity = list.find(a => a.topUp);
      if (!activity?.topUp) throw new Error("找不到儲值福袋活動，請到進階設定確認。");
      if (activity.topUp.salesEnabled) {
        setNotice("topup", "儲值福袋已經在販售中，不需要再開賣。");
        return;
      }
      const publishedCurrent =
        activity.status === "published" && activity.topUp.displayVersion === activity.topUp.version;
      if (!publishedCurrent) {
        setNotice("topup", "步驟 1/3：發布活動…");
        const draft = activity.draft ?? {};
        const saved = await postJson("/api/staff/special-activities", {
          id: activity.id,
          updated_at: activity.updated_at,
          draft: {
            title: draft.title ?? activity.title, subtitle: draft.subtitle ?? "", button: draft.button ?? "立即開啟我的福袋",
            rules: draft.rules ?? "", prizes: draft.prizes ?? "", color: draft.color ?? "#8D1927",
            count: draft.count ?? 9, columns: draft.columns ?? 3, cover: draft.cover ?? "",
            coverSlides: draft.coverSlides ?? [], coverSeconds: draft.coverSeconds ?? 5,
            background: draft.background ?? "", bag: draft.bag ?? "", character: draft.character ?? "",
            animation: draft.animation ?? "", audio: draft.audio ?? "", startsAt: draft.startsAt ?? "",
            endsAt: draft.endsAt ?? "", sortOrder: draft.sortOrder ?? 0,
            eligibility: draft.eligibility ?? "automatic", maxEntries: draft.maxEntries ?? 1,
            prizePool: draft.prizePool ?? [],
          },
        });
        await requestJson("/api/staff/special-activities", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: saved.activity.id, updated_at: saved.activity.updated_at, status: "published" }),
        });
        list = await loadActivities();
        activity = list.find(a => a.topUp);
        if (!activity?.topUp) throw new Error("發布後讀不到儲值福袋活動，已停下。");
      }
      if (!activity.topUp.approved) {
        setNotice("topup", "步驟 2/3：核准版本…");
        const review = await requestJson(
          "/api/staff/special-activities/enable?" + new URLSearchParams({ activity: activity.id, approval: "topUp" }).toString());
        await postJson("/api/staff/special-activities/enable", {
          action: "approveTopUp", id: activity.id, ruleVersion: review.version,
          updated_at: review.updated_at, fingerprint: review.fingerprint,
        });
      }
      setNotice("topup", "步驟 3/3：開啟販售…");
      const sale = await requestJson(
        "/api/staff/special-activities/top-up-sale?" + new URLSearchParams({ activity: activity.id }).toString());
      if (!sale.enabled) {
        if (sale.reason) throw new Error(sale.reason);
        if (!sale.revision) throw new Error("目前還不能開賣，請到進階設定查看原因。");
        await postJson("/api/staff/special-activities/top-up-sale", {
          activity: activity.id, revision: sale.revision, open: true,
        });
      }
      await loadActivities();
      setNotice("topup", "完成！儲值福袋已開始販售。會員選會員 → 選福袋 → 一次付款 → 馬上抽獎。");
    } catch (error) {
      setNotice("topup", "已停下：" + (error instanceof Error ? error.message : "操作未完成") + "（已完成的步驟不會重做，可修正後再按一次。）");
      void loadActivities().catch(() => {});
    } finally {
      lock.current = false;
      setBusyCard("");
    }
  }

  /** 課程福袋一鍵：鎖定已儲存草稿 → 核准 → 開賣 */
  async function startCourseSale() {
    if (lock.current) return;
    if (!window.confirm("用已儲存的課程福袋規則開始販售？\n系統會依序自動鎖定、核准、開啟販售。\n剛改的內容請先按編輯器內的「儲存優惠設定」。")) return;
    lock.current = true;
    setBusyCard("course");
    try {
      let editor = (await requestJson("/api/staff/special-activities/course-bag-award-editor")) as CourseEditor;
      if (editor.selling) {
        setNotice("course", "課程福袋已經在販售中，不需要再開賣。");
        await loadCourse();
        return;
      }
      if (!editor.settings) throw new Error("還沒有課程福袋規則，請先設定獎品規則並儲存。");
      if (!editor.candidateId) {
        setNotice("course", "步驟 1/3：鎖定已儲存的規則…");
        editor = (await postJson("/api/staff/special-activities/course-bag-award-editor", {
          action: "lock", revision: editor.revision, settings: editor.settings, confirmed: false,
        })) as CourseEditor;
        editor = (await requestJson("/api/staff/special-activities/course-bag-award-editor")) as CourseEditor;
      }
      if (editor.candidateId && editor.candidateId !== editor.releaseId) {
        setNotice("course", "步驟 2/3：核准版本…");
        editor = (await postJson("/api/staff/special-activities/course-bag-award-editor", {
          action: "approve", revision: editor.revision, settings: editor.settings, confirmed: true,
        })) as CourseEditor;
      }
      setNotice("course", "步驟 3/3：開啟販售…");
      const sale = (await requestJson("/api/staff/special-activities/course-bag-sale")) as CourseSale;
      if (sale.state !== "open") {
        if (!sale.releaseId) throw new Error("版本尚未核准完成，已停下，請確認獎池庫存後再按一次。");
        await postJson("/api/staff/special-activities/course-bag-sale", { open: true, revision: sale.revision });
      }
      await loadCourse();
      setNotice("course", "完成！課程福袋已開始販售。會員選會員 → 選福袋 → 一次付款 → 馬上抽獎。");
    } catch (error) {
      setNotice("course", "已停下：" + (error instanceof Error ? error.message : "操作未完成") + "（已完成的步驟不會重做，可修正後再按一次。）");
      void loadCourse().catch(() => {});
    } finally {
      lock.current = false;
      setBusyCard("");
    }
  }

  /** 精油福袋一鍵：販售中只顯示；未販售時用已儲存規則開啟（後端自動驗證、鎖定版本） */
  async function startOilSale() {
    if (lock.current || !oilActivity || !organization?.id) return;
    if (oilRelease?.selling) {
      setNotice("oil", "精油福袋已經在販售中，本頁不會停售或改版。");
      return;
    }
    if (!window.confirm("用已儲存的精油福袋規則開始販售？\n系統會自動驗證並鎖定版本。\n剛改的內容請先按編輯器內的儲存。")) return;
    lock.current = true;
    setBusyCard("oil");
    try {
      const query = new URLSearchParams({ organizationId: organization.id, oilReleaseActivity: oilActivity.id });
      const fresh = await requestJson("/api/staff/products/receipts?" + query.toString());
      const release = fresh.release as OilRelease;
      if (release.selling) {
        setOilRelease(release);
        setNotice("oil", "精油福袋已經在販售中，不需要再開賣。");
        return;
      }
      if (!release.published) throw new Error("精油福袋尚未發布，請先到進階設定發布後再開賣。");
      const result = await postJson("/api/staff/products/receipts", {
        organizationId: organization.id, activityId: oilActivity.id, action: "oilRelease",
        releaseAction: "enable", version: release.version, updatedAt: release.updatedAt,
      });
      setOilRelease(result.release as OilRelease);
      setNotice("oil", "完成！精油福袋已開始販售。會員選會員 → 選福袋 → 一次付款 → 馬上抽獎。");
    } catch (error) {
      setNotice("oil", "已停下：" + (error instanceof Error ? error.message : "操作未完成"));
      if (oilActivity) void loadOil(oilActivity.id).catch(() => {});
    } finally {
      lock.current = false;
      setBusyCard("");
    }
  }

  const toggle = (card: string) => setOpenCard(previous => (previous === card ? "" : card));
  const topUpTiers = topUpActivity?.topUp?.tiers ?? [];
  const courseAwards = courseEditor?.settings?.awards ?? [];

  if (!canManage) {
    return <main className="mx-auto max-w-3xl space-y-3 p-4">
      <h1 className="text-2xl font-bold text-[#81152f]">福袋管理</h1>
      <p>福袋管理只有店長／管理者可以操作。</p>
    </main>;
  }

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4 text-[#472931]">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-[#81152f]">福袋管理</h1>
        <p>三種福袋都在這裡：設定獎品規則 → 按「儲存並開始販售」就好，發布、核准、開賣系統會自動做。</p>
        <p className="font-semibold">購買流程：選會員 → 選福袋 → 一次付款 → 馬上抽獎</p>
        {notices.page && <p role="status" className="rounded-lg bg-[#f4e5e9] p-3">{notices.page}</p>}
      </header>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* 儲值福袋 */}
        <section className={cardClass} aria-label="儲值福袋">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-[#81152f]">儲值福袋</h2>
            <StatusBadge selling={topUpActivity ? Boolean(topUpActivity.topUp?.salesEnabled) : null} />
          </div>
          <p>儲值加購福袋，一次付款後馬上抽課程折扣；折扣只用於課程、無期限，該筆儲值金額用完就失效。</p>
          <p>福袋價格：{topUpTiers.length ? money(topUpTiers[0].price) + "／袋（可在獎品規則調整）" : "讀取中"}</p>
          <ul className="list-inside list-disc text-sm">
            {topUpTiers.map(tier => (
              <li key={tier.id}>
                {tier.name}：儲值 {money(Number(tier.minimum))}，抽{" "}
                {(tier.prizes ?? []).map(prize => prize.name).join("／") || "—"}
              </li>
            ))}
            {!topUpTiers.length && <li>尚未設定級距</li>}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondaryButton} onClick={() => toggle("topup")}>
              {openCard === "topup" ? "收起設定" : "設定獎品規則"}
            </button>
            <Link className={secondaryButton + " inline-flex items-center"} href="/staff/stored-value">前往購買</Link>
          </div>
          {openCard === "topup" && topUpActivity && (
            <div className="space-y-3 border-t border-[#ebdbb8] pt-3">
              <p className="text-sm">級距、福袋價格、獎品折扣／庫存／機率、購買上限都在這裡設定。改完先按編輯器內的儲存，再按下方按鈕。</p>
              <QualificationRules activity={topUpActivity.id} onChanged={async () => { await loadActivities(); }} />
              <button type="button" className={primaryButton} disabled={busyCard === "topup"}
                onClick={() => void startTopUpSale()}>
                {busyCard === "topup" ? "處理中…" : topUpActivity.topUp?.salesEnabled ? "已販售中" : "儲存並開始販售"}
              </button>
            </div>
          )}
          {notices.topup && <p role="status" className="rounded-lg bg-[#f4e5e9] p-3 text-sm">{notices.topup}</p>}
        </section>

        {/* 課程福袋 */}
        <section className={cardClass} aria-label="課程福袋">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-[#81152f]">課程福袋</h2>
            <StatusBadge selling={courseSale ? courseSale.state === "open" : null}
              label={courseSale?.state === "paused" ? "已暫停販售" : undefined} />
          </div>
          <p>加購福袋抽單堂課程價格，可混不同課程使用（限店家開放的課程）。</p>
          <p>福袋價格：{money(500)}／袋（預設加購價）</p>
          <ul className="list-inside list-disc text-sm">
            {courseAwards.map((award, index) => (
              <li key={index}>
                {award.name}：單堂 {money(award.coursePrice)}，上限 {award.purchaseRule.limit} 堂，
                適用 {award.courses.length} 門課程
              </li>
            ))}
            {!courseAwards.length && <li>尚未設定獎項</li>}
          </ul>
          <p className="rounded-lg bg-[#faf0e5] p-2 text-sm">
            第一版限制：課程福袋後端目前綁定單一活動，其他店家還不能各自開賣，通用化列入後續開發。
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondaryButton} onClick={() => toggle("course")}>
              {openCard === "course" ? "收起設定" : "設定獎品規則"}
            </button>
            <Link className={secondaryButton + " inline-flex items-center"} href="/staff/checkout">前往購買</Link>
          </div>
          {openCard === "course" && (
            <div className="space-y-3 border-t border-[#ebdbb8] pt-3">
              <p className="text-sm">獎品名稱、單堂價格、庫存、購買上限、適用課程都在這裡設定。改完先按「儲存優惠設定」，再按下方按鈕。</p>
              <CourseBagAwardDraft />
              <button type="button" className={primaryButton} disabled={busyCard === "course"}
                onClick={() => void startCourseSale()}>
                {busyCard === "course" ? "處理中…" : courseSale?.state === "open" ? "已販售中" : "儲存並開始販售"}
              </button>
            </div>
          )}
          {notices.course && <p role="status" className="rounded-lg bg-[#f4e5e9] p-3 text-sm">{notices.course}</p>}
        </section>

        {/* 精油福袋 */}
        <section className={cardClass} aria-label="精油福袋">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-[#81152f]">精油福袋</h2>
            <StatusBadge selling={oilRelease ? oilRelease.selling : null} />
          </div>
          <p>加購福袋抽精油折扣，不限品項、不限數量。</p>
          <p>福袋價格：{money(500)}／袋（預設加購價）</p>
          {oilRelease && (
            <p className="text-sm">第 {oilRelease.version} 版 · {oilRelease.published ? "已發布" : "待發布"}
              {oilRelease.selling && oilRelease.saleVersion ? " · 販售第 " + oilRelease.saleVersion + " 版" : ""}</p>
          )}
          <ul className="list-inside list-disc text-sm">
            {(oilRelease?.prizes ?? []).map((prize, index) => (
              <li key={index}>
                {prize.name}
                {Number.isFinite(prize.policy?.amount) ? "（" + (100 - Number(prize.policy?.amount)) / 10 + " 折）" : ""}
                {" "}· 庫存 {prize.stock} · 機率權重 {prize.weight}
              </li>
            ))}
            {!oilRelease && <li>讀取獎項中…</li>}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondaryButton} onClick={() => toggle("oil")}>
              {openCard === "oil" ? "收起設定" : "設定獎品規則"}
            </button>
            <Link className={secondaryButton + " inline-flex items-center"} href="/staff/product-checkout">前往購買</Link>
          </div>
          {openCard === "oil" && (
            <div className="space-y-3 border-t border-[#ebdbb8] pt-3">
              {oilRelease?.selling ? (
                <p className="rounded-lg bg-[#e7f3e4] p-3 text-sm">
                  精油福袋販售中。為了保護已購買會員的權益，本頁不提供停售、改價格、改版本或初始化獎池；
                  需要調整時請到進階設定，並先確認影響。
                </p>
              ) : oilActivity ? (
                <>
                  <p className="text-sm">福袋商品、適用精油都在這裡設定。改完先按編輯器內的儲存，再按下方按鈕。</p>
                  <QualificationRules activity={oilActivity.id} onChanged={async () => { await loadActivities(); }} />
                </>
              ) : <p className="text-sm">找不到精油福袋活動，請到進階設定確認。</p>}
              <button type="button" className={primaryButton} disabled={busyCard === "oil" || !oilRelease}
                onClick={() => void startOilSale()}>
                {busyCard === "oil" ? "處理中…" : oilRelease?.selling ? "已販售中" : "儲存並開始販售"}
              </button>
              {oilActivity && (
                <button type="button" className="block min-h-11 font-semibold text-[#81152f] underline"
                  onClick={() => void loadOil(oilActivity.id).then(() => setNotice("oil", "已重新讀取精油福袋狀態。")).catch(() => setNotice("oil", "重新讀取失敗。"))}>
                  重新讀取狀態
                </button>
              )}
            </div>
          )}
          {notices.oil && <p role="status" className="rounded-lg bg-[#f4e5e9] p-3 text-sm">{notices.oil}</p>}
        </section>
      </div>

      <footer className="space-y-2 rounded-2xl border border-[#ebdbb8] bg-white p-4 text-sm">
        <p>
          需要更細的設定（活動文案、封面、退款審核等）？
          <Link className="font-semibold text-[#81152f] underline" href="/staff/special-activities">前往進階設定（特殊活動設計）</Link>
        </p>
        <p>
          目前限制：課程福袋後端綁定單一活動；課程／精油福袋價格以 NT$500 福袋商品為準，
          讓每家店自由設定價格需要後端配合，列入後續開發。儲值福袋價格已可在獎品規則調整。
        </p>
      </footer>
    </main>
  );
}
