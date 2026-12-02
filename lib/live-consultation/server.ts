import "server-only";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import type { SupabaseClient } from "@supabase/supabase-js";

export const CONSULTATION_ORG = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
export const CONSULTATION_STAFF_ORG = "org-the-enjoye";
export const CONSULTATION_BUCKET = "live-consultation-private";
export type StaffConsultationContext = {
  db: SupabaseClient;
  membershipId: string;
  role: string;
  manager: boolean;
};
export async function staffConsultationContext(): Promise<StaffConsultationContext | null> {
  const resolved = await getAuthenticatedStaffMembership({ organizationId: CONSULTATION_STAFF_ORG });
  if (resolved.status !== "ok" || !["OWNER", "MANAGER", "STAFF"].includes(resolved.membership.role)) return null;
  const db = createBeautyOsFinanceClient();
  if (!db) return null;
  return {
    db, membershipId: resolved.membership.id, role: resolved.membership.role,
    manager: ["OWNER", "MANAGER"].includes(resolved.membership.role),
  };
}
export function staffCanRead(ctx: StaffConsultationContext, row: { assigned_membership_id: string | null }): boolean {
  return ctx.manager || row.assigned_membership_id === ctx.membershipId;
}
export async function staffConversation(ctx: StaffConsultationContext, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const result = await ctx.db.from("live_consultation_conversations").select("*")
    .eq("organization_id", CONSULTATION_ORG).eq("id", id).maybeSingle();
  if (result.error || !result.data || !staffCanRead(ctx, result.data)) return null;
  return result.data;
}
export async function signedMessagePictures(db: SupabaseClient, messages: any[]) {
  return Promise.all(messages.map(async (message) => {
    const { attachment_path, line_subject_hash, sender_key, ...safe } = message;
    void line_subject_hash; void sender_key;
    const parts = typeof attachment_path === "string" ? attachment_path.split("/") : [];
    if (message.kind !== "image" || parts.length !== 3 || parts[0] !== CONSULTATION_ORG ||
        parts[1] !== message.conversation_id || !/^[0-9a-f-]{36}\.(jpg|png|webp)$/i.test(parts[2])) {
      return { ...safe, imageUrl: null };
    }
    const result = await db.storage.from(CONSULTATION_BUCKET).createSignedUrl(attachment_path, 90);
    return { ...safe, imageUrl: result.error ? null : result.data.signedUrl };
  }));
}
export function validImage(bytes: Uint8Array, mime: string): boolean {
  if (bytes.length < 16 || bytes.length > 5242880) return false;
  if (mime === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === "image/png") return bytes.slice(0, 8).every((v, i) => v === [137,80,78,71,13,10,26,10][i]);
  if (mime === "image/webp") return String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP";
  return false;
}
