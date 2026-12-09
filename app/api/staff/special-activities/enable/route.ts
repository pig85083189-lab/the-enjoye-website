import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

export const dynamic = "force-dynamic";
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const courseBag = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

function paidBag(config: unknown) {
  return Boolean(config && typeof config==="object" && ["topUpTiers","oilBag","courseBag"].some(key=>Object.hasOwn(config,key)));
}

async function manager() {
  const auth = await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
  return auth.status === "ok" && auth.membership.isActive && ["OWNER", "MANAGER"].includes(auth.membership.role) ? auth.membership : null;
}

export async function GET(request: Request) {
  if (!await manager()) return reply({ error: "無操作權限" }, 403);
  const id = new URL(request.url).searchParams.get("activity");
  if (!id || !idPattern.test(id) || id === courseBag) return reply({ error: "請選擇活動" }, 400);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const [activity, rule] = await Promise.all([
    db.from("special_activity_designs").select("id,title,updated_at,status,published_design,qualification_activated_at")
      .eq("organization_id",org).eq("id",id).maybeSingle(),
    db.rpc("special_activity_qualification_read", {p_org:org,p_activity:id}),
  ]);
  if (activity.error || rule.error) return reply({ error: "無法確認活動設定" }, 503);
  if (!activity.data) return reply({ error: "找不到活動" }, 404);
  const { updated_at, status, published_design, qualification_activated_at } = activity.data;
  if (new URL(request.url).searchParams.get("approval")==="topUp") {
    if (!rule.data?.configuration?.topUpTiers) return reply({error:"請先儲存儲值級距。"},409);
    if (status!=="published" || qualification_activated_at) return reply({error:"請先發布活動展示及條款。"},409);
    if (rule.data.configuration.topUpTiers.some((tier:{poolId?:string})=>tier.poolId)
        && published_design?.topUpDisplayVersion!==rule.data.version) {
      return reply({error:"已有新版雲端級距。請重新發布活動展示及條款後再核對。"},409);
    }
    const reviewed=await db.rpc("special_activity_top_up_review_release",{
      p_org:org,p_activity:id,p_version:rule.data.version,p_updated_at:updated_at,
    });
    return reviewed.error?reply({error:"請核對活動條款、在售商品、級距與獎池。"},409):reply(reviewed.data);
  }
  if (paidBag(rule.data?.configuration) || (Array.isArray(published_design?.prizePool) &&
      published_design.prizePool.some((prize:{policy?:object})=>prize?.policy &&
        ["topUpOnly","oilPurchaseLimit"].some(key=>Object.hasOwn(prize.policy!,key))))) {
    return reply({ error:"付費福袋仍在開放前驗收，不能使用通用啟用流程。" },409);
  }
  return reply({ updated_at, status, qualification_activated_at, rule: rule.data,
    title: published_design?.title, rules: published_design?.rules, pool: published_design?.prizePool ?? [] });
}

export async function POST(request: Request) {
  const staff=await manager();
  if (request.headers.get("origin") !== new URL(request.url).origin || !staff) return reply({ error: "無操作權限" }, 403);
  try {
    const raw = await request.text();
    if (raw.length > 1024) return reply({ error: "格式錯誤" }, 400);
    const x = JSON.parse(raw);
    if (!x || typeof x.id !== "string" || !idPattern.test(x.id) || typeof x.updated_at !== "string" ||
      !Number.isFinite(Date.parse(x.updated_at)) || !Number.isInteger(x.ruleVersion) || x.ruleVersion < 1)
      return reply({ error: "請先確認活動及資格版本摘要" }, 400);
    if (x.id === courseBag) return reply({ error: "課程自由福袋使用原有發布流程" }, 403);
    const db = createBeautyOsFinanceClient();
    if (!db) return reply({ error: "資料庫無法使用" }, 503);
    const saved=await db.rpc("special_activity_qualification_read",{p_org:org,p_activity:x.id});
    if (saved.error) return reply({error:"無法確認活動設定"},503);
    const config=saved.data?.configuration;
    if (x.action==="approveTopUp") {
      if (typeof x.fingerprint!=="string" || !/^[0-9a-f]{64}$/.test(x.fingerprint) || !config?.topUpTiers || saved.data?.version!==x.ruleVersion) return reply({error:"請重新讀取最新儲值福袋草稿"},409);
      if (config.topUpTiers.some((tier:{poolId?:string})=>tier.poolId)) {
        const display=await db.from("special_activity_designs").select("published_design").eq("organization_id",org)
          .eq("id",x.id).eq("updated_at",x.updated_at).maybeSingle();
        if (display.error) return reply({error:"無法確認活動展示版本"},503);
        if (display.data?.published_design?.topUpDisplayVersion!==x.ruleVersion)
          return reply({error:"請先發布最新雲端級距的活動展示及條款。"},409);
      }
      const result=await db.rpc("special_activity_approve_top_up_release",{
        p_org:org,p_activity:x.id,p_version:x.ruleVersion,p_updated_at:x.updated_at,p_actor:staff.userId,p_fingerprint:x.fingerprint,
      });
      const errors:Record<string,string>={
        top_up_approval_invalid_tiers:"級距重疊、超出限制或未對應獨立獎池。",
        top_up_approval_invalid_product:"請選擇售價相符的在售福袋商品，儲值福袋商品不可追蹤庫存。",
        top_up_pool_changed:"已有有效交易的級距獎池不可改寫，請保留原有快照。",
        top_up_approval_invalid_pool:"每個獎池須含有效的儲值福袋折扣、權重與正庫存。",
        top_up_approval_missing_terms:"請先發布活動名稱與條款。",
        top_up_approval_preview_stale:"條款或獎池已變動，請重新核對發布版本。",
        top_up_approval_new_version_required:"已核准版本內容有異動，請儲存新的資格版本後再核准。",
      };
      if (result.error) return reply({error:errors[result.error.message]??"版本已變動或無法核准，請重新核對活動。"},409);
      return reply(result.data);
    }
    if (x.action!==undefined) return reply({error:"操作無效"},400);
    if (paidBag(config)) {
      return reply({error:"付費福袋仍在開放前驗收，不能使用通用啟用流程。"},409);
    }
    const transactionsReady=process.env.SPECIAL_ACTIVITY_TREATMENT_CHECKOUT_ENABLED==="true";
    if(transactionsReady){
      const booking=createServiceRoleClient();
      if(!booking)return reply({error:"無法核對預約庫交易狀態"},503);
      const check=await booking.rpc("special_activity_read_treatment_evidence",{p_checkout:"00000000-0000-0000-0000-000000000000"});
      if(check.error||check.data?.state!=="pending")return reply({error:"療程交易核銷尚未就緒"},503);
    }
    const result = await db.rpc(transactionsReady?"special_activity_confirm_transaction_award_activation":"special_activity_confirm_activation", {
      p_org: org, p_activity: x.id, p_version: x.updated_at, p_rule_version: x.ruleVersion,
    });
    if (result.error) return reply({ error: result.error.message === "award_policy_not_ready"
      ? "部分權益尚未連接正式付款或核銷，無法啟用。"
      : result.error.message === "paid_bag_checkout_not_ready"
        ? "付費福袋仍在開放前驗收，不能使用通用啟用流程。"
        : "啟用失敗，請重新確認活動版本、獎池及參加資格。" }, 409);
    return reply({ initialized: result.data });
  } catch {
    return reply({ error: "啟用暫時無法完成" }, 503);
  }
}
