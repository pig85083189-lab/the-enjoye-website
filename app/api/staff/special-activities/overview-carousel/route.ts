import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";

const table = "special_activity_overview_carousels";
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const idPattern = new RegExp(`^${uuid}$`);
const imagePattern = new RegExp(`^${org}/${uuid}\\.(png|jpg|webp|gif)$`);
const fields = "draft,revision,published_at";
const empty = { draft: { slides: [], seconds: 5 }, revision: null, published_at: null };
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function authorized() {
  const result = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  return result.status === "ok" && result.membership.isActive && ["OWNER", "MANAGER"].includes(result.membership.role);
}

export async function GET() {
  if (!await authorized()) return reply({ error: "無操作權限" }, 403);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const result = await db.from(table).select(fields).eq("organization_id", org).maybeSingle();
  return result.error ? reply({ error: "總覽輪播讀取失敗" }, 503) : reply(result.data ?? empty);
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin || !await authorized())
    return reply({ error: "無操作權限" }, 403);
  let input;
  try {
    const raw = await req.text();
    if (raw.length > 8000) return reply({ error: "資料過大" }, 413);
    input = JSON.parse(raw);
  } catch { return reply({ error: "格式錯誤" }, 400); }

  const seconds = input?.seconds;
  const items = input?.slides;
  const action = input?.action;
  const revision = input?.revision;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60 || !Array.isArray(items) || items.length > 10 ||
    (action !== "save" && action !== "publish") || (revision !== null && (typeof revision !== "string" || !idPattern.test(revision))))
    return reply({ error: "輪播限 10 張圖片，切換秒數須為 1 到 60 的整數。" }, 400);

  const slides: { path: string; activityId: string | null }[] = [];
  const paths = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.path !== "string" || !imagePattern.test(item.path) || paths.has(item.path) ||
      (item.activityId !== null && (typeof item.activityId !== "string" || !idPattern.test(item.activityId))))
      return reply({ error: "素材須為活動素材庫的不同圖片，或活動連結格式錯誤。" }, 400);
    paths.add(item.path);
    slides.push({ path: item.path, activityId: item.activityId });
  }

  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const targets = [...new Set(slides.flatMap(slide => slide.activityId ? [slide.activityId] : []))];
  if (targets.length) {
    const result = await db.from("special_activity_designs").select("id").eq("organization_id", org)
      .eq("status", "published").in("id", targets);
    if (result.error) return reply({ error: "無法確認活動連結" }, 503);
    if (result.data.length !== targets.length) return reply({ error: "請移除或更換未發布的活動連結。" }, 400);
  }
  if (action === "publish" && paths.size) {
    const signed = await db.storage.from("special-activity-media").createSignedUrls([...paths], 60);
    if (signed.error) return reply({ error: "目前無法驗證輪播素材，請稍後再發布。" }, 503);
    const available = new Set(signed.data.filter(item => item.signedUrl && !item.error).map(item => item.path));
    if ([...paths].some(path => !available.has(path))) return reply({ error: "有圖片已無法讀取，請更換後再發布。" }, 400);
  }

  const draft = { slides, seconds };
  const values = {
    draft, revision: crypto.randomUUID(),
    ...(action === "publish" ? { published: draft, published_at: new Date().toISOString() } : {}),
  };
  const result = revision === null
    ? await db.from(table).insert({ organization_id: org, ...values }).select(fields).single()
    : await db.from(table).update(values).eq("organization_id", org).eq("revision", revision).select(fields).maybeSingle();
  if (result.error && result.error.code !== "23505") return reply({ error: "總覽輪播儲存失敗" }, 503);
  if (!result.data) return reply({ error: "其他人已更新輪播設定，請重新整理後再編輯。" }, 409);
  return reply(result.data);
}
