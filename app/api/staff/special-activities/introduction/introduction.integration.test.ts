// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import * as analysis from "../../member-daily-card-analysis/route";
import * as introduction from "./route";
import * as designs from "../route";
import * as media from "../../course-cms/media/route";

const state = vi.hoisted(() => ({
  db: null as any, role: "OWNER", active: true, uploads: new Map<string, Uint8Array>(),
}));
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const activity = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
const mediaRoot = "https://bfzquejrtgqzzarhkiya.supabase.co/storage/v1/object/public/course-cms-media/";

function dbAdapter() {
  return {
    async rpc(name: string) {
      if (name === "special_activity_top_up_admin_summary") return { data:{}, error:null };
      if (name === "special_activity_publish_top_up_display" || name === "special_activity_qualification_read")
        return { data:null, error:null };
      throw Error("Unexpected RPC " + name);
    },
    from(table: string) {
      const where: string[] = [];
      const params: unknown[] = [];
      const param = (value: unknown) => { params.push(value); return "$" + params.length; };
      let columns = "*";
      let modifiers = "";
      let write: { method: "insert" | "update"; row: Record<string, unknown> } | undefined;
      async function run(single = false) {
        try {
          const filters = where.length ? " where " + where.join(" and ") : "";
          let statement = "select " + columns + " from " + table + filters + modifiers;
          if (write?.method === "insert") {
            const keys = Object.keys(write.row);
            statement = "insert into " + table + " (" + keys.join(",") + ") values (" +
              keys.map(key => param(write?.row[key])).join(",") + ") returning " + columns;
          } else if (write?.method === "update") {
            statement = "update " + table + " set " +
              Object.entries(write.row).map(([key,value]) => key + "=" + param(value)).join(",") +
              filters + " returning " + columns;
          }
          const result = await state.db.query(statement, params);
          return { data: single ? result.rows[0] ?? null : result.rows };
        } catch (error) {
          return { error };
        }
      }
      const chain = {
        select: (value: string) => { columns = value; return chain; },
        order: (key: string, { ascending }: { ascending: boolean }) => {
          modifiers += " order by " + key + (ascending ? " asc" : " desc");
          return chain;
        },
        limit: (value: number) => { modifiers += " limit " + value; return chain; },
        eq: (key: string, value: unknown) => { where.push(key + "=" + param(value)); return chain; },
        neq: (key: string, value: unknown) => { where.push(key + "<>" + param(value)); return chain; },
        in: (key: string, value: unknown) => { where.push(key + "=any(" + param(value) + ")"); return chain; },
        insert: (row: Record<string, unknown>) => { write = { method: "insert", row }; return chain; },
        update: (row: Record<string, unknown>) => { write = { method: "update", row }; return chain; },
        maybeSingle: () => run(true),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => run().then(resolve, reject),
      };
      return chain;
    },
    storage: { from(bucket: string) {
      expect(bucket).toBe("course-cms-media");
      return {
        upload: async (path: string, bytes: Uint8Array) => { state.uploads.set(path, bytes); return {}; },
        getPublicUrl: (path: string) => ({ data: { publicUrl: mediaRoot + path } }),
      };
    } },
  };
}

vi.mock("@/lib/staff-auth/server", () => ({ getAuthenticatedStaffMembership: async () => ({
  status: "ok", membership: { id: "test-staff", organizationId: "org-the-enjoye", isActive: state.active, role: state.role },
}) }));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({ createBeautyOsFinanceClient: dbAdapter }));
vi.mock("@/lib/course-cms/access", () => ({ courseCmsAccess: async () => ({ db: dbAdapter(), organizationId: org }) }));

it.skipIf(!process.env.TEST_PG_DRIVER)("isolates publication, verifies managed images and sanitizes HTML through HTTP with PostgreSQL", async () => {
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new NextRequest("http://" + req.headers.host + req.url, {
        method: req.method, headers: new Headers(req.headers as Record<string, string>),
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const response = req.url?.startsWith("/media") ? await media.POST(request)
        : req.url?.startsWith("/designs") ? await (request.method === "PATCH" ? designs.PATCH(request)
          : request.method === "POST" ? designs.POST(request) : designs.GET())
        : req.url?.startsWith("/analysis") ? await (request.method === "POST" ? analysis.POST(request) : analysis.GET(request))
        : await (request.method === "POST" ? introduction.POST(request) : introduction.GET(request));
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  try {
    server.listen(0, "localhost");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing listener");
    const origin = "http://localhost:" + address.port;
    const url = origin + "/introduction?activity=";
    const post = (payload: object, act = activity, allowedOrigin = origin) => fetch(url + act, {
      method: "POST", headers: { origin: allowedOrigin, "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const read = async (response: Response, status = 200) => {
      const body = await response.text();
      expect(response.status, body).toBe(status);
      return JSON.parse(body);
    };
    const { withFinancePackageFixture } = await import("../../../../../scripts/course-bag-finance-package-fixture.mjs");
    await withFinancePackageFixture(async ({ finance }: { finance: any }) => {
      state.db = finance;
      await finance.query(await readFile("supabase/migrations/20261207161000_special_activity_introductions.sql", "utf8"));
      await finance.query(`create table course_cms_media(organization_id uuid,bucket_path text primary key,content_type text,alt_text text)`);
      const otherOrg = randomUUID(), otherActivity = randomUUID(), ownActivity = randomUUID();
      await finance.query("insert into organizations(id,name,app_id) values($1,'other','other')", [otherOrg]);
      await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$3,'other','published','{}'),($2,$4,'another','draft',null)",
        [otherActivity,ownActivity,otherOrg,org]);
      await finance.query(await readFile("supabase/member_campaign_popups.review.sql", "utf8"));
      await finance.query(await readFile("supabase/member_daily_wellness.review.sql", "utf8"));
      await finance.query(await readFile("supabase/migrations/20261210123000_member_analysis_and_campaign_button.sql", "utf8"));
      const card = { id: "fixture-card", name: "測試心靈卡", detail: "今日提醒\n\n第二段", enabled: true };
      await finance.query("insert into member_daily_card_settings(organization_id,cards) values ($1,$2)", [org, JSON.stringify([card])]);
      const analysisUrl = origin + "/analysis?organizationId=org-the-enjoye&card=fixture-card";
      const writeAnalysis = (payload: object) => fetch(analysisUrl, {
        method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(payload),
      });
      expect((await read(await fetch(analysisUrl))).entry).toBeNull();
      await read(await fetch(analysisUrl.replace("fixture-card", "missing-card")), 404);
      const analysisDraft = (await read(await writeAnalysis({ action: "save", revision: null, title: card.name,
        html: '<section style="display:grid;color:#81152f"><h1>今日心靈訊息</h1><p>第二段</p><script>bad()</script></section>' }))).entry;
      expect(analysisDraft.published_at).toBeNull();
      expect(analysisDraft.draft_html).toContain("display:grid");
      expect(analysisDraft.draft_html).not.toContain("script");
      await read(await writeAnalysis({ action: "publish", revision: randomUUID() }), 409);
      await read(await writeAnalysis({ action: "publish", revision: analysisDraft.revision }));
      const revised = (await read(await writeAnalysis({ action: "save", revision: analysisDraft.revision,
        title: card.name, html: "<p>尚未發布的下一版</p>" }))).entry;
      expect(revised.published_draft_revision).toBe(analysisDraft.revision);
      expect((await finance.query("select published_html from member_daily_card_analysis")).rows[0].published_html).toBe(analysisDraft.draft_html);
      expect((await finance.query("select cards from member_daily_card_settings")).rows[0].cards).toEqual([card]);
      const releaseBefore = (await finance.query("select * from course_bag_release_versions")).rows;
      const designBefore = (await finance.query("select * from special_activity_designs where id=$1",[activity])).rows;
      const prizeBefore = (await finance.query("select * from special_activity_prize_inventory")).rows;

      state.role = "BEAUTICIAN";
      await read(await fetch(url + activity), 403);
      await read(await post({ action: "preview", html: "管理員專用" }), 403);
      state.role = "MANAGER";
      state.active = false;
      await read(await fetch(url + activity), 403);
      state.active = true;
      await read(await post({ action: "preview", html: "來源不符" }, activity, "https://example.org"), 403);
      await read(await fetch(url + otherActivity), 404);
      expect((await read(await fetch(url + activity))).entry).toBe(null);

      const form = new FormData();
      form.set("file", new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN0kAAAAASUVORK5CYII=", "base64")], "活動圖片.png", { type: "image/png" }));
      const upload = await read(await fetch(origin + "/media", { method: "POST", headers: { origin }, body: form }));
      expect(upload.url).toMatch(new RegExp("^" + mediaRoot + org + "/"));
      expect(state.uploads.size).toBe(1);
      await read(await post({ action: "preview", html: '<img src="https://example.org/missing.png">' }), 400);
      await read(await post({ action: "preview", html: '<img src="' + mediaRoot + otherOrg + "/" + randomUUID() + '.png">' }), 400);
      await read(await post({ action: "preview", html: '<img src="' + mediaRoot + org + "/" + randomUUID() + '.png">' }), 400);

      const html = '<h1 id="activity-rules">新版介紹</h1><h2>標題</h2><p style="display:none;position:fixed;color:#81152f;text-align:center">內文 <strong>粗體</strong></p>' +
        '<script>hiddenCommand()</script><svg><script>svgCommand()</script></svg><style>#activity-rules{display:none}</style>' +
         '<style>.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}@media(max-width:480px){.cards{padding:8px}} @import "https://example.org/import.css";</style>' +
        '<div class="cards" style="background:linear-gradient(140deg,#fff,#eed);border:1px solid #abc;border-radius:16px;box-shadow:0 2px 6px #aaa"><div style="display:flex;flex-wrap:wrap;background-color:#fff;gap:10px">版型</div></div>' +
        '<font size="5" color="#81152f">文字大小</font><ol><li>好禮</li></ol>' +
        '<a href="javascript:bad()">無效連結</a><a href="https://example.org">有效連結</a><img onerror="bad()" src="' + upload.url + '" alt="原圖">';
      const sanitized = (await read(await post({ action: "preview", html }))).html;
      expect(sanitized).toContain("<h1>新版介紹</h1>");
      expect(sanitized).toContain("font-size:24px");
      expect(sanitized).toContain("text-align:center");
      for (const styling of ["display:grid", "display:flex", "grid-template-columns:repeat(2,minmax(0,1fr))",
        "@media (max-width:480px)", "padding:8px", "background:linear-gradient(140deg,#fff,#eed)", "background-color:#fff",
        "border:1px solid #abc", "border-radius:16px", "box-shadow:0 2px 6px #aaa"]) expect(sanitized).toContain(styling);
      expect(sanitized).not.toContain("@import");
      expect(sanitized).toContain('rel="noopener noreferrer"');
      expect(sanitized).toContain(upload.url);
      expect(sanitized).not.toMatch(/javascript:|display:none|position:fixed|activity-rules|script|onerror|<svg/);

      const save = { action: "save", revision: null, title: "冬日介紹", html };
      const draft = (await read(await post(save))).entry;
      expect(draft.published_at).toBe(null);
      expect(draft.draft_html).toBe(sanitized);
      await read(await post(save), 409);
      const published = (await read(await post({ action: "publish", revision: draft.revision }))).entry;
      expect(published.published_draft_revision).toBe(draft.revision);
      const newer = (await read(await post({ ...save, revision: draft.revision, html: "<h2>圖片已移除</h2>" }))).entry;
      expect(newer.published_draft_revision).toBe(draft.revision);
      await read(await post({ action: "publish", revision: draft.revision }), 409);
      expect((await finance.query("select published_html from special_activity_introductions where activity_id=$1", [activity])).rows[0].published_html).toBe(sanitized);
      expect((await read(await fetch(url + ownActivity))).entry).toBe(null);
      await read(await post({ ...save, title: "另一活動" }, ownActivity));
      expect((await read(await fetch(url + activity))).entry.draft_title).toBe("冬日介紹");
      expect((await finance.query("select * from special_activity_designs where id=$1",[activity])).rows).toEqual(designBefore);
      expect((await finance.query("select * from course_bag_release_versions")).rows).toEqual(releaseBefore);
      expect((await finance.query("select * from special_activity_prize_inventory")).rows).toEqual(prizeBefore);
      await finance.query(await readFile("supabase/migrations/20261207182000_special_activity_cover_presentation.sql", "utf8"));
      await finance.query("alter table special_activity_designs add column qualification_activated_at timestamptz");
      const originalBasic = { title: "課程自由福袋", subtitle: "初始已發布副標題" };
      const publishedDesign = { ...originalBasic, drawEnabled: true, rules: "正式核准的規則",
        prizePool: [{ name: "原獎項", weight: 1, stock: 2 }] };
      const editable = { ...originalBasic, title: "冬季福袋宣傳", subtitle: "新版副標題", button: "查看活動",
        prizes: "展示獎項", rules: "草稿中的規則", color: "#81152f", count: 9, columns: 3,
        coverSlides: [org + "/" + randomUUID() + ".jpg"], coverSeconds: 7 };
      const frozenActivity = randomUUID();
      await finance.query(`insert into special_activity_designs(id,organization_id,title,status,published_design,updated_at)
        values($1,$2,$3,'published',$4,date_trunc('milliseconds',clock_timestamp()))`, [frozenActivity,org,originalBasic.title,publishedDesign]);
      await finance.query(`insert into special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining)
        values($1,'原獎項',1,2,2)`, [frozenActivity]);
      const registeredPools = (await finance.query("select * from special_activity_prize_inventory order by id")).rows;
      const readDesign = async () => (await read(await fetch(origin + "/designs"))).activities.find((item: { id: string }) => item.id === frozenActivity);
      const sendDesign = (method: string, body: object) => fetch(origin + "/designs", {
        method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const firstDesign = await readDesign();
      expect(firstDesign.publishedBasic).toEqual(originalBasic);
      expect(firstDesign).not.toHaveProperty("published_design");
      const draftDesign = (await read(await sendDesign("POST", { id: frozenActivity, updated_at: firstDesign.updated_at, draft: editable }))).activity;
      expect(draftDesign.draft.title).toBe(editable.title);
      expect(draftDesign.publishedBasic).toEqual(originalBasic);
      expect((await readDesign()).publishedBasic).toEqual(originalBasic);
      const publishedEdition = (await read(await sendDesign("PATCH", {
        id: frozenActivity, updated_at: draftDesign.updated_at, status: "published",
      }))).activity;
      const newBasic = { title: editable.title, subtitle: editable.subtitle };
      expect(publishedEdition.publishedBasic).toEqual(newBasic);
      expect((await readDesign()).publishedBasic).toEqual(newBasic);
      expect((await finance.query("select published_design from special_activity_designs where id=$1", [frozenActivity])).rows[0].published_design)
        .toMatchObject({ ...publishedDesign, ...newBasic, coverSlides: editable.coverSlides, coverSeconds: 7 });
      await expect(finance.query("update special_activity_designs set published_design=published_design || '{\"rules\":\"不應成功\"}' where id=$1", [frozenActivity]))
        .rejects.toThrow("initialized_activity_snapshot_locked");
      expect((await finance.query("select * from course_bag_release_versions")).rows).toEqual(releaseBefore);
      expect((await finance.query("select * from special_activity_prize_inventory order by id")).rows).toEqual(registeredPools);
      expect((await read(await fetch(url + activity))).entry.published_draft_revision).toBe(draft.revision);
      const privilege = await finance.query(`select has_table_privilege('anon','special_activity_introductions','SELECT') anon,
        has_table_privilege('authenticated','special_activity_introductions','UPDATE') staff,
        has_table_privilege('service_role','special_activity_introductions','UPDATE') server`);
      expect(privilege.rows[0]).toEqual({ anon: false, staff: false, server: true });
    });
  } finally {
    server.close();
  }
}, 20000);
