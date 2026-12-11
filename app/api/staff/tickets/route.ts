import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import {
  validateTicket,
  type TicketDefinition,
  type TicketKind,
} from "@/lib/tickets/ticket-definitions";
import {
  pickTicketPrize,
  validateTicketGame,
  type TicketGameActivity,
} from "@/lib/tickets/ticket-game";

export const dynamic = "force-dynamic";

const reply = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Db = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "42P01" ||
        error.code === "PGRST205" ||
        /ticket_(definitions|game_activities|wallet_entries)/.test(error.message ?? "")),
  );
}

async function authorizedOrg(db: Db) {
  const auth = await getAuthenticatedStaffMembership();
  if (
    auth.status !== "ok" ||
    !auth.membership.isActive ||
    !["OWNER", "MANAGER"].includes(auth.membership.role)
  ) {
    return null;
  }
  const key = auth.membership.organizationId;
  if (uuidPattern.test(key)) return { orgId: key, actor: auth.membership.userId };
  const found = await db
    .from("organizations")
    .select("id")
    .eq("app_id", key)
    .maybeSingle();
  if (found.error || !found.data) return null;
  return { orgId: found.data.id as string, actor: auth.membership.userId };
}

function ticketFromRow(row: Record<string, unknown>): TicketDefinition {
  return {
    id: String(row.id),
    kind: row.kind as TicketKind,
    name: String(row.name),
    payRate: (row.pay_rate as number | null) ?? null,
    sessionPrice: (row.session_price as number | null) ?? null,
    appliesTo: Array.isArray(row.applies_to) ? (row.applies_to as string[]) : [],
    usageLimit: (row.usage_limit as number | null) ?? null,
    expiresOn: (row.expires_on as string | null) ?? null,
    stock: Number(row.stock ?? 0),
  };
}

function activityFromRow(row: Record<string, unknown>): TicketGameActivity {
  return {
    id: String(row.id),
    name: String(row.name),
    gameType: row.game_type as TicketGameActivity["gameType"],
    status: row.status as TicketGameActivity["status"],
    participation: String(row.participation),
    bagPrice: (row.bag_price as number | null) ?? null,
    topUpAmount: (row.top_up_amount as number | null) ?? null,
    startsOn: (row.starts_on as string | null) ?? null,
    endsOn: (row.ends_on as string | null) ?? null,
    prizes: Array.isArray(row.prizes)
      ? (row.prizes as TicketGameActivity["prizes"])
      : [],
  };
}

async function loadAll(db: Db, orgId: string) {
  const [tickets, activities, wallet] = await Promise.all([
    db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", orgId)
      .order("updated_at", { ascending: false })
      .limit(200),
    db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", orgId)
      .order("updated_at", { ascending: false })
      .limit(100),
    db
      .from("ticket_wallet_entries")
      .select("id,member_key,ticket_definition_id,activity_id,status,remaining_uses,payment_reference,created_at")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);
  const error = tickets.error ?? activities.error ?? wallet.error;
  if (error) return { error };
  return {
    tickets: (tickets.data ?? []).map((row) => ticketFromRow(row)),
    activities: (activities.data ?? []).map((row) => activityFromRow(row)),
    wallet: wallet.data ?? [],
  };
}

export async function GET() {
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const auth = await authorizedOrg(db);
  if (!auth) return reply({ error: "無操作權限" }, 403);
  const data = await loadAll(db, auth.orgId);
  if ("error" in data && data.error) {
    if (isMissingTable(data.error)) {
      return reply({
        setupRequired: true,
        message:
          "雲端票券表還沒建立。請先在 Finance SQL Editor 執行票券串接 SQL，執行前票券先存在這台裝置預覽。",
        tickets: [],
        activities: [],
        wallet: [],
      });
    }
    return reply({ error: "讀取票券失敗" }, 503);
  }
  return reply({ setupRequired: false, ...data });
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin) {
    return reply({ error: "無操作權限" }, 403);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const auth = await authorizedOrg(db);
  if (!auth) return reply({ error: "無操作權限" }, 403);

  let x: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 50000) return reply({ error: "資料過大" }, 400);
    x = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return reply({ error: "格式錯誤" }, 400);
  }

  const setupReply = () =>
    reply(
      {
        setupRequired: true,
        error:
          "雲端票券表還沒建立。請先在 Finance SQL Editor 執行票券串接 SQL，再回來儲存。",
      },
      409,
    );

  if (x.action === "saveTicket") {
    const ticket = x.ticket as TicketDefinition;
    if (!ticket || typeof ticket !== "object") return reply({ error: "格式錯誤" }, 400);
    const error = validateTicket(ticket);
    if (error) return reply({ error }, 400);
    const values = {
      organization_id: auth.orgId,
      kind: ticket.kind,
      name: ticket.name.trim(),
      pay_rate: ticket.payRate,
      session_price: ticket.sessionPrice,
      applies_to: ticket.appliesTo,
      usage_limit: ticket.usageLimit,
      expires_on: ticket.expiresOn,
      stock: ticket.stock,
      created_by: auth.actor,
      updated_at: new Date().toISOString(),
    };
    const query =
      typeof ticket.id === "string" && uuidPattern.test(ticket.id)
        ? db
            .from("ticket_definitions")
            .update(values)
            .eq("organization_id", auth.orgId)
            .eq("id", ticket.id)
            .select("*")
            .maybeSingle()
        : db.from("ticket_definitions").insert(values).select("*").single();
    const result = await query;
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "儲存票券失敗" }, 503);
    if (!result.data) return reply({ error: "找不到這張票，請重新讀取" }, 404);
    return reply({ ticket: ticketFromRow(result.data) });
  }

  if (x.action === "deleteTicket" && typeof x.id === "string" && uuidPattern.test(x.id)) {
    const used = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("ticket_definition_id", x.id)
      .limit(1);
    if (used.error) return isMissingTable(used.error) ? setupReply() : reply({ error: "刪除失敗" }, 503);
    if (used.data?.length) return reply({ error: "這張票已經發給客人，不能刪除" }, 409);
    const result = await db
      .from("ticket_definitions")
      .delete()
      .eq("organization_id", auth.orgId)
      .eq("id", x.id);
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "刪除失敗" }, 503);
    return reply({ deleted: true });
  }

  if (x.action === "saveActivity" || x.action === "startActivity" || x.action === "pauseActivity") {
    const activity = x.activity as TicketGameActivity;
    if (!activity || typeof activity !== "object") return reply({ error: "格式錯誤" }, 400);
    const error = validateTicketGame(activity);
    if (error) return reply({ error }, 400);
    const ticketIds = activity.prizes.map((prize) => prize.ticketId);
    if (ticketIds.some((id) => !uuidPattern.test(id))) {
      return reply({ error: "獎品票要先儲存到雲端票券庫，才能選進活動" }, 400);
    }
    const owned = await db
      .from("ticket_definitions")
      .select("id")
      .eq("organization_id", auth.orgId)
      .in("id", ticketIds);
    if (owned.error) return isMissingTable(owned.error) ? setupReply() : reply({ error: "無法確認獎品票" }, 503);
    if ((owned.data ?? []).length !== ticketIds.length) {
      return reply({ error: "獎品票不在你們店的票券庫，請重新選擇" }, 400);
    }
    const status =
      x.action === "startActivity" ? "active" : x.action === "pauseActivity" ? "paused" : activity.status;
    const values = {
      organization_id: auth.orgId,
      name: activity.name.trim(),
      game_type: activity.gameType,
      status,
      participation: activity.participation.trim(),
      bag_price: activity.bagPrice,
      top_up_amount: activity.topUpAmount,
      starts_on: activity.startsOn,
      ends_on: activity.endsOn,
      prizes: activity.prizes,
      created_by: auth.actor,
      updated_at: new Date().toISOString(),
    };
    const query =
      typeof activity.id === "string" && uuidPattern.test(activity.id)
        ? db
            .from("ticket_game_activities")
            .update(values)
            .eq("organization_id", auth.orgId)
            .eq("id", activity.id)
            .select("*")
            .maybeSingle()
        : db.from("ticket_game_activities").insert(values).select("*").single();
    const result = await query;
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "儲存活動失敗" }, 503);
    if (!result.data) return reply({ error: "找不到這個活動，請重新讀取" }, 404);
    return reply({ activity: activityFromRow(result.data) });
  }

  if (x.action === "draw") {
    const activityId = typeof x.activityId === "string" ? x.activityId : "";
    const memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const paymentReference =
      typeof x.paymentReference === "string" ? x.paymentReference.trim() : "";
    if (!uuidPattern.test(activityId) || !memberKey || memberKey.length > 120) {
      return reply({ error: "請填會員姓名或電話" }, 400);
    }
    if (x.paymentConfirmed !== true || !paymentReference || paymentReference.length > 120) {
      return reply(
        { error: "抽獎前請先確認客人已付款，並填收據編號或付款備註" },
        400,
      );
    }
    const found = await db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", activityId)
      .maybeSingle();
    if (found.error) return isMissingTable(found.error) ? setupReply() : reply({ error: "讀取活動失敗" }, 503);
    if (!found.data) return reply({ error: "找不到這個活動" }, 404);
    const activity = activityFromRow(found.data);
    if (activity.gameType === "direct") {
      return reply({ error: "這是直接發送活動，請用直接發送，不要抽獎" }, 409);
    }
    if (activity.status !== "active") return reply({ error: "活動還沒開始，請先儲存並開始活動" }, 409);
    const today = new Date().toISOString().slice(0, 10);
    if ((activity.startsOn && today < activity.startsOn) || (activity.endsOn && today > activity.endsOn)) {
      return reply({ error: "現在不在活動時間內" }, 409);
    }
    const duplicate = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .eq("payment_reference", paymentReference)
      .limit(1);
    if (duplicate.error) return reply({ error: "抽獎失敗，請稍後再試" }, 503);
    if (duplicate.data?.length) {
      return reply({ error: "這筆付款已經抽過獎了，不能重複抽" }, 409);
    }
    const issued = await db
      .from("ticket_wallet_entries")
      .select("ticket_definition_id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .limit(10000);
    if (issued.error) return reply({ error: "抽獎失敗，請稍後再試" }, 503);
    const counts: Record<string, number> = {};
    for (const row of issued.data ?? []) {
      counts[row.ticket_definition_id] = (counts[row.ticket_definition_id] ?? 0) + 1;
    }
    const prize = pickTicketPrize(activity.prizes, counts, Math.random());
    if (!prize) return reply({ error: "獎品票已經發完，活動先暫停" }, 409);
    const ticketRow = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", prize.ticketId)
      .maybeSingle();
    if (ticketRow.error || !ticketRow.data) return reply({ error: "找不到獎品票" }, 503);
    const ticket = ticketFromRow(ticketRow.data);
    const inserted = await db
      .from("ticket_wallet_entries")
      .insert({
        organization_id: auth.orgId,
        member_key: memberKey,
        ticket_definition_id: ticket.id,
        activity_id: activityId,
        status: "available",
        remaining_uses: ticket.usageLimit,
        payment_reference: paymentReference,
        issued_by: auth.actor,
      })
      .select("id,member_key,ticket_definition_id,activity_id,status,remaining_uses,payment_reference,created_at")
      .single();
    if (inserted.error) return reply({ error: "發票到會員票券包失敗" }, 503);
    return reply({ ticket, walletEntry: inserted.data, gameType: activity.gameType });
  }

  if (x.action === "directSend") {
    const activityId = typeof x.activityId === "string" ? x.activityId : "";
    const ticketId = typeof x.ticketId === "string" ? x.ticketId : "";
    const memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const sendReference =
      typeof x.sendReference === "string" ? x.sendReference.trim() : "";
    if (!uuidPattern.test(activityId) || !uuidPattern.test(ticketId)) {
      return reply({ error: "請選活動和要發送的票券" }, 400);
    }
    if (!memberKey || memberKey.length > 120) {
      return reply({ error: "請填會員姓名或電話" }, 400);
    }
    if (x.confirmed !== true || !sendReference || sendReference.length > 100) {
      return reply({ error: "發送前請先確認會員和票券都正確" }, 400);
    }
    const paymentReference = `direct:${sendReference}`;
    const found = await db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", activityId)
      .maybeSingle();
    if (found.error) return isMissingTable(found.error) ? setupReply() : reply({ error: "讀取活動失敗" }, 503);
    if (!found.data) return reply({ error: "找不到這個活動" }, 404);
    const activity = activityFromRow(found.data);
    if (activity.gameType !== "direct") {
      return reply({ error: "這不是直接發送活動，請用活動的玩法發票" }, 409);
    }
    if (activity.status !== "active") return reply({ error: "活動還沒開始，請先儲存並開始活動" }, 409);
    const today = new Date().toISOString().slice(0, 10);
    if ((activity.startsOn && today < activity.startsOn) || (activity.endsOn && today > activity.endsOn)) {
      return reply({ error: "現在不在活動時間內" }, 409);
    }
    const prize = activity.prizes.find((item) => item.ticketId === ticketId);
    if (!prize) return reply({ error: "這張票不在這個活動的可發送清單，請重新選擇" }, 400);
    const duplicate = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .eq("payment_reference", paymentReference)
      .limit(1);
    if (duplicate.error) return reply({ error: "發送失敗，請稍後再試" }, 503);
    if (duplicate.data?.length) {
      return reply({ error: "這張票已經發送過了，不會重複發" }, 409);
    }
    const issued = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .eq("ticket_definition_id", ticketId)
      .limit(10000);
    if (issued.error) return reply({ error: "發送失敗，請稍後再試" }, 503);
    if ((issued.data ?? []).length >= prize.stock) {
      return reply({ error: "這張票在這個活動已經發完" }, 409);
    }
    const ticketRow = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", ticketId)
      .maybeSingle();
    if (ticketRow.error || !ticketRow.data) return reply({ error: "找不到這張票" }, 503);
    const ticket = ticketFromRow(ticketRow.data);
    const inserted = await db
      .from("ticket_wallet_entries")
      .insert({
        organization_id: auth.orgId,
        member_key: memberKey,
        ticket_definition_id: ticket.id,
        activity_id: activityId,
        status: "available",
        remaining_uses: ticket.usageLimit,
        payment_reference: paymentReference,
        issued_by: auth.actor,
      })
      .select("id,member_key,ticket_definition_id,activity_id,status,remaining_uses,payment_reference,created_at")
      .single();
    if (inserted.error) return reply({ error: "發票到會員票券包失敗" }, 503);
    return reply({ ticket, walletEntry: inserted.data, gameType: activity.gameType });
  }

  return reply({ error: "操作無效" }, 400);
}
