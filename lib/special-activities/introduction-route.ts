import { randomUUID } from "node:crypto";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { hasIntroductionContent, introHtmlLimit, sanitizeIntroduction } from "@/lib/special-activities/introduction-html";
import { idPattern } from "@/lib/special-activities/qualification";

const activityOrganization = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const fields = "revision,draft_title,draft_html,draft_updated_at,published_draft_revision,published_at";
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const conflict = () => reply({ error: "草稿已變更，請重新開啟編輯器後再操作。" }, 409);

type Context = {
  db: NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;
  table: string;
  idColumn: string;
  id: string;
  organization: string;
  actor: string;
};

async function access(req: Request, kind: "activity" | "card"): Promise<Context | Response> {
  const params = new URL(req.url).searchParams;
  const organizationId = kind === "activity" ? "org-the-enjoye" : params.get("organizationId");
  if (!organizationId || organizationId.length > 120) return reply({ error: "缺少組織。" }, 400);
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  if (auth.status !== "ok" || !auth.membership.isActive || auth.membership.organizationId !== organizationId ||
    !["OWNER", "MANAGER"].includes(auth.membership.role)) return reply({ error: "只有主管與店長可以操作。" }, 403);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料暫時無法使用。" }, 503);
  const actor = auth.membership.id;
  if (kind === "card") {
    const id = params.get("card");
    if (!id || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return reply({ error: "請先儲存卡牌設定。" }, 400);
    const org = await db.from("organizations").select("id").eq("app_id", organizationId).maybeSingle();
    if (org.error || !org.data) return reply({ error: "組織暫時無法讀取。" }, 503);
    const organization = org.data.id;
    const settings = await db.from("member_daily_card_settings").select("cards").eq("organization_id", organization).maybeSingle();
    if (settings.error) return reply({ error: "卡牌暫時無法讀取。" }, 503);
    if (!Array.isArray(settings.data?.cards) || !settings.data.cards.some(card => card?.id === id))
      return reply({ error: "請先儲存卡牌設定。" }, 404);
    return { db, id, organization, actor, table: "member_daily_card_analysis", idColumn: "card_id" };
  }
  const id = params.get("activity");
  if (!id || !idPattern.test(id)) return reply({ error: "請先儲存活動。" }, 400);
  const design = await db.from("special_activity_designs").select("id").eq("id", id)
    .eq("organization_id", activityOrganization).neq("status", "archived").maybeSingle();
  if (design.error) return reply({ error: "活動暫時無法讀取。" }, 503);
  if (!design.data) return reply({ error: "找不到可編輯的活動。" }, 404);
  return { db, id, actor, organization: activityOrganization, table: "special_activity_introductions", idColumn: "activity_id" };
}

const selectRow = (ctx: Context) => ctx.db.from(ctx.table).select(fields)
  .eq(ctx.idColumn, ctx.id).eq("organization_id", ctx.organization).maybeSingle();

async function checkedHtml(ctx: Context, input: string) {
  const clean = sanitizeIntroduction(input, ctx.organization);
  if (clean.removedImage || clean.imageCount > 50)
    return reply({ error: "請從課程 CMS 素材庫插入圖片，每篇最多 50 張。" }, 400);
  if (clean.images.length) {
    const result = await ctx.db.from("course_cms_media").select("bucket_path,content_type")
       .eq("organization_id", ctx.organization).in("bucket_path", clean.images);
    if (result.error) return reply({ error: "圖片權限暫時無法驗證。" }, 503);
    const authorized = new Set(result.data.filter(row => /^image\/(jpeg|png|webp|gif)$/.test(row.content_type))
      .map(row => row.bucket_path));
    if (clean.images.some(path => !authorized.has(path)))
      return reply({ error: "有圖片已失效或不屬於目前素材庫，請更換後再試。" }, 400);
  }
  if (clean.html.length > introHtmlLimit) return reply({ error: "整理後的 HTML 仍過長。" }, 413);
  return clean.html;
}

export async function readIntroduction(req: Request, kind: "activity" | "card") {
  const ctx = await access(req, kind);
  if (ctx instanceof Response) return ctx;
  const result = await selectRow(ctx);
  return result.error ? reply({ error: "草稿暫時無法讀取。" }, 503) : reply({ entry: result.data });
}

export async function writeIntroduction(req: Request, kind: "activity" | "card") {
  if (req.headers.get("origin") !== new URL(req.url).origin) return reply({ error: "來源驗證失敗。" }, 403);
  const ctx = await access(req, kind);
  if (ctx instanceof Response) return ctx;

  let input;
  try {
    const raw = await req.text();
    if (raw.length > introHtmlLimit * 3 + 1000) return reply({ error: "HTML 過長。" }, 413);
    input = JSON.parse(raw);
  } catch {
    return reply({ error: "資料格式錯誤。" }, 400);
  }
  const action = input?.action;
  if (action !== "save" && action !== "publish" && action !== "preview")
    return reply({ error: "操作格式錯誤。" }, 400);
  if (action !== "publish" && (typeof input.html !== "string" || input.html.length > introHtmlLimit))
    return reply({ error: "HTML 過長或格式錯誤。" }, 400);
  if (action === "preview") {
    const html = await checkedHtml(ctx, input.html);
    return html instanceof Response ? html : reply({ html });
  }
  if (input.revision !== null && (typeof input.revision !== "string" || !idPattern.test(input.revision)))
    return reply({ error: "草稿版本無效。" }, 400);
  const now = new Date().toISOString();
  if (action === "save") {
    if (typeof input.title !== "string" || input.title.length > 120)
      return reply({ error: "標題最多 120 字。" }, 400);
    const html = await checkedHtml(ctx, input.html);
    if (html instanceof Response) return html;
    const changes = { revision: randomUUID(), draft_title: input.title.trim(), draft_html: html,
      draft_updated_by: ctx.actor, draft_updated_at: now };
    const table = ctx.db.from(ctx.table);
    const write = input.revision === null
      ? table.insert({ ...changes, [ctx.idColumn]: ctx.id, organization_id: ctx.organization })
      : table.update(changes).eq(ctx.idColumn, ctx.id).eq("organization_id", ctx.organization).eq("revision", input.revision);
    const result = await write.select(fields).maybeSingle();
    if (result.error?.code === "23505") return conflict();
    if (result.error) return reply({ error: "草稿儲存失敗。" }, 503);
    return result.data ? reply({ entry: result.data }) : conflict();
  }

  const current = await selectRow(ctx);
  if (current.error) return reply({ error: "草稿暫時無法讀取。" }, 503);
  const draft = current.data;
  if (!draft || draft.revision !== input.revision) return conflict();
  const html = await checkedHtml(ctx, draft.draft_html);
  if (html instanceof Response) return html;
  if (!draft.draft_title || !hasIntroductionContent(html))
    return reply({ error: "請先儲存完整的介紹標題及文章。" }, 400);
  if (draft.published_draft_revision === draft.revision) return reply({ entry: draft });

  const result = await ctx.db.from(ctx.table).update({
    published_title: draft.draft_title, published_html: html, published_draft_revision: draft.revision,
    published_at: now, published_by: ctx.actor,
  }).eq(ctx.idColumn, ctx.id).eq("organization_id", ctx.organization).eq("revision", draft.revision)
    .select(fields).maybeSingle();
  if (result.error) return reply({ error: "介紹發布失敗。" }, 503);
  return result.data ? reply({ entry: result.data }) : conflict();
}
