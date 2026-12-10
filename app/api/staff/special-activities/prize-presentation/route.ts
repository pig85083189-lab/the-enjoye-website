import { randomUUID } from "node:crypto";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { introductionImagePath } from "@/lib/special-activities/introduction-html";
import { activityOrganization as org, courseWalletActivity as activity, normalizePrizeSettings, publishedPrizeTiers, validPresentationCopy } from "@/lib/special-activities/prize-presentation";
import { idPattern } from "@/lib/special-activities/qualification";

const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function context(request: Request) {
  const auth = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (auth.status !== "ok" || !auth.membership.isActive || !["OWNER", "MANAGER"].includes(auth.membership.role))
    return reply({ error: "只有主管與店長可以操作。" }, 403);
  if (new URL(request.url).searchParams.get("activity") !== activity) return reply({ error: "請選擇儲值自由福袋。" }, 400);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "目前無法連線。" }, 503);
  const { data, error } = await db.rpc("special_activity_course_wallet_prize_display");
  if (error) return reply({ error: "發布版本暫時無法讀取。" }, 503);
  const tiers = publishedPrizeTiers(data?.configuration, data?.display);
  return tiers.length && Number.isInteger(data?.version) ? { db, tiers, version: data.version as number }
    : reply({ error: "正式級距資料尚未完整。" }, 409);
}

export async function GET(request: Request) {
  const ctx = await context(request);
  if (ctx instanceof Response) return ctx;
  const { data, error } = await ctx.db.from("special_activity_prize_presentations").select("revision,settings")
    .eq("organization_id", org).eq("activity_id", activity).maybeSingle();
  return error ? reply({ error: "展示設定暫時無法讀取。" }, 503)
    : reply({ revision: data?.revision ?? null, settings: normalizePrizeSettings(data?.settings, ctx.tiers), tiers: ctx.tiers, version: ctx.version });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗。" }, 403);
  const ctx = await context(request);
  if (ctx instanceof Response) return ctx;
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 16_000) return reply({ error: "資料過大。" }, 413);
    input = JSON.parse(raw);
  } catch { return reply({ error: "資料格式錯誤。" }, 400); }
  if (!input?.settings || (input.revision !== null && (typeof input.revision !== "string" || !idPattern.test(input.revision))))
    return reply({ error: "請重新載入展示設定。" }, 400);
  if (input.version !== ctx.version) return reply({ error: "正式級距已變更，請重新載入展示設定。" }, 409);
  const rawCards = Object.values(input.settings.cards ?? {}) as { name?: unknown; labels?: unknown; image?: unknown }[];
  const copy = [input.settings.title, input.settings.subtitle, ...rawCards.flatMap(card => [card?.name, ...(Array.isArray(card?.labels) ? card.labels : [])])];
  if (copy.some(value => typeof value === "string" && !validPresentationCopy(value)))
    return reply({ error: "展示文案請使用名稱及描述，金額、折數及優惠條件會由正式版本顯示。" }, 400);
  const settings = normalizePrizeSettings(input.settings, ctx.tiers);
  const paths = [...new Set(Object.values(settings.cards).flatMap(card => card.image ? [introductionImagePath(card.image, org)] : []))].filter((path): path is string => path !== null);
  if (paths.length) {
    const media = await ctx.db.from("course_cms_media").select("bucket_path,content_type")
      .eq("organization_id", org).in("bucket_path", paths);
    if (media.error) return reply({ error: "素材暫時無法核對。" }, 503);
    const available = new Set(media.data.filter(row => /^image\/(jpeg|png|webp|gif)$/.test(row.content_type)).map(row => row.bucket_path));
    if (paths.some(path => !available.has(path))) return reply({ error: "圖片已失效，請重新選擇素材。" }, 400);
  }
  const revision = randomUUID();
  const table = ctx.db.from("special_activity_prize_presentations");
  const changes = { settings, revision, updated_at: new Date().toISOString() };
  const write = input.revision === null
    ? table.insert({ ...changes, activity_id: activity, organization_id: org })
    : table.update(changes).eq("activity_id", activity).eq("organization_id", org).eq("revision", input.revision);
  const result = await write.select("revision").maybeSingle();
  if (result.error?.code === "23505" || (!result.error && !result.data)) return reply({ error: "展示設定已變更，請重新載入。" }, 409);
  return result.error ? reply({ error: "展示設定儲存失敗。" }, 503) : reply({ revision, settings });
}
