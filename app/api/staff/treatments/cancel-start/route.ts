import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 取消開始（誤按開始服務退回）：OWNER/MANAGER 限定。
 * 只刪「未結帳且療程紀錄未填」的空草稿；預約狀態本身在開始服務時
 * 未被改成 IN_SERVICE（服務中由草稿存在推導），刪草稿即回到已到店，
 * 之後可再標記未到／取消。已結帳或已填紀錄一律擋下，不動錢。
 */
export async function POST(request: Request) {
  const fail = (status: number, error: string) =>
    NextResponse.json({ error }, { status, headers });
  let body: { organizationId?: unknown; appointmentId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return fail(400, "請檢查取消開始內容");
  }
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const appointmentId =
    typeof body.appointmentId === "string" ? body.appointmentId.trim() : "";
  if (!organizationId || organizationId.length > 128 || !appointmentId || appointmentId.length > 128) {
    return fail(400, "請檢查取消開始內容");
  }
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  const role = auth.status === "ok" ? auth.membership.role.trim().toUpperCase() : "";
  if (auth.status !== "ok" || !auth.membership.isActive || (role !== "OWNER" && role !== "MANAGER")) {
    return fail(403, "只有主管可以取消開始");
  }
  const booking = createServiceRoleClient();
  if (!booking) return fail(503, "取消開始暫時無法使用，請稍後再試");

  try {
    // 組織：app_id 或 uuid 都認，限定員工自己的組織。
    let organizationDbId = "";
    if (uuidPattern.test(organizationId)) {
      organizationDbId = organizationId;
    } else {
      const org = await booking
        .from("organizations")
        .select("id")
        .eq("app_id", organizationId)
        .maybeSingle();
      if (org.error || !org.data) return fail(404, "找不到店家資料");
      organizationDbId = org.data.id as string;
    }
    if (
      auth.membership.organizationId !== organizationId &&
      auth.membership.organizationId !== organizationDbId
    ) {
      return fail(403, "只有主管可以取消開始");
    }

    // 預約：app_id 或 uuid 都認，限定同組織。
    const appointmentQuery = booking
      .from("appointments")
      .select("id,app_id,status,location_id")
      .eq("organization_id", organizationDbId);
    const appointmentResult = uuidPattern.test(appointmentId)
      ? await appointmentQuery.eq("id", appointmentId).maybeSingle()
      : await appointmentQuery.eq("app_id", appointmentId).maybeSingle();
    if (appointmentResult.error) throw appointmentResult.error;
    const appointment = appointmentResult.data as
      | { id: string; app_id: string | null; status: string; location_id: string | null }
      | null;
    if (!appointment) return fail(404, "找不到這筆預約");
    if (["COMPLETED", "CANCELLED", "NO_SHOW"].includes(appointment.status)) {
      return fail(409, "這筆預約已結束，不能取消開始");
    }

    // 已結帳擋下：Booking COMPLETED 收據或已完成結帳草稿。
    const receipts = await booking
      .from("transactions")
      .select("id")
      .eq("organization_id", organizationDbId)
      .eq("appointment_id", appointment.id)
      .eq("status", "COMPLETED")
      .limit(1);
    if (receipts.error) throw receipts.error;
    if (Array.isArray(receipts.data) && receipts.data.length > 0) {
      return fail(409, "這筆已經結帳，不能取消開始");
    }
    const drafts = await booking
      .from("checkout_drafts")
      .select("id,status")
      .eq("organization_id", organizationDbId)
      .eq("appointment_id", appointment.id)
      .eq("status", "COMPLETED")
      .limit(1);
    if (drafts.error) throw drafts.error;
    if (Array.isArray(drafts.data) && drafts.data.length > 0) {
      return fail(409, "這筆已經結帳，不能取消開始");
    }

    const treatmentResult = await booking
      .from("treatments")
      .select(
        "id,status,assessment,body_markers,operations,products,professional_note,client_feeling,discomfort_note,body_map_note,photo_meta,quick_record_applied_at",
      )
      .eq("organization_id", organizationDbId)
      .eq("appointment_id", appointment.id)
      .maybeSingle();
    if (treatmentResult.error) throw treatmentResult.error;
    const treatment = treatmentResult.data as Record<string, unknown> | null;
    if (!treatment) {
      return NextResponse.json({ ok: true, alreadyReverted: true }, { headers });
    }
    if (treatment.status === "COMPLETED") {
      return fail(409, "療程紀錄已完成，不能取消開始");
    }
    if (!isEmptyTreatment(treatment)) {
      return fail(409, "療程紀錄已填寫，不能取消開始");
    }

    // 結帳草稿以 treatment_id 引用療程草稿（FK），先清未完成結帳草稿
    // 才能刪療程；已完成結帳草稿已在上方擋下，不會走到這裡。
    const clearedDrafts = await booking
      .from("checkout_drafts")
      .delete()
      .eq("organization_id", organizationDbId)
      .eq("treatment_id", treatment.id as string)
      .neq("status", "COMPLETED")
      .select("id");
    if (clearedDrafts.error) throw clearedDrafts.error;

    const deleted = await booking
      .from("treatments")
      .delete()
      .eq("id", treatment.id as string)
      .eq("organization_id", organizationDbId)
      .eq("status", "DRAFT")
      .select("id");
    if (deleted.error) throw deleted.error;
    if (!Array.isArray(deleted.data) || deleted.data.length !== 1) {
      return fail(409, "取消開始沒有完成，請重新整理再試");
    }
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    console.error("[cancel-start] failed", error);
    return fail(503, "取消開始失敗：" + (error instanceof Error ? error.message : "系統錯誤"));
  }
}

function isEmptyTreatment(row: Record<string, unknown>): boolean {
  const assessment = (row.assessment ?? {}) as {
    concerns?: unknown;
    clientFocus?: unknown;
    consultationAnswers?: unknown;
  };
  const nonEmptyArray = (value: unknown) => Array.isArray(value) && value.length > 0;
  const nonEmptyText = (value: unknown) =>
    typeof value === "string" && value.trim().length > 0;
  const answers = assessment.consultationAnswers;
  const hasAnswers =
    answers !== null &&
    typeof answers === "object" &&
    Object.values(answers as Record<string, unknown>).some(
      (value) =>
        nonEmptyText(value) ||
        (Array.isArray(value) && value.some((item) => nonEmptyText(item))),
    );
  return (
    !nonEmptyArray(assessment.concerns) &&
    !nonEmptyText(assessment.clientFocus) &&
    !hasAnswers &&
    !nonEmptyArray(row.body_markers) &&
    !nonEmptyArray(row.operations) &&
    !nonEmptyArray(row.products) &&
    !nonEmptyArray(row.photo_meta) &&
    !nonEmptyText(row.professional_note) &&
    !nonEmptyText(row.client_feeling) &&
    !nonEmptyText(row.discomfort_note) &&
    !nonEmptyText(row.body_map_note) &&
    !row.quick_record_applied_at
  );
}
