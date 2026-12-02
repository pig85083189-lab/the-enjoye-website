// @vitest-environment node

import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readConsultationCustomer } from "./member-profile";
import { readConsultationRoster } from "./staff-roster";
import { POST } from "@/app/api/staff/live-consultations/[conversationId]/route";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), context: vi.fn(), conversation: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: mocks.admin }));
vi.mock("./server", () => ({
  CONSULTATION_ORG: "62bd49b6-a4c3-4da1-b53e-4746923685f1",
  CONSULTATION_STAFF_ORG: "org-the-enjoye",
  staffConsultationContext: mocks.context,
  staffConversation: mocks.conversation,
}));

const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const conversation = "da2bf3ec-5ad6-48f5-a85b-b27cf8344448";
const hash = "a".repeat(64);
const linked = { customer_id: "customer-1", verified_at: "2026-12-02T00:00:00Z" };

function client(respond: (url: URL, init?: RequestInit) => unknown) {
  return createClient("https://example.supabase.co", "fake", {
    auth: { persistSession: false },
    global: { fetch: async (input, init) => Response.json(respond(new URL(String(input)), init)) },
  });
}

it("scopes assignable staff to active sign-in accounts in the canonical organization", async () => {
  mocks.admin.mockReturnValue(client(url => {
    expect(url.pathname).toBe("/rest/v1/staff_auth_memberships");
    expect(url.searchParams.get("organization_id")).toBe("eq.org-the-enjoye");
    expect(url.searchParams.get("is_active")).toBe("eq.true");
    expect(url.searchParams.get("auth_user_id")).toBe("not.is.null");
    expect(url.searchParams.get("id")).toBe("eq.formal-employee");
    return [{ id: "formal-employee", display_name: "正式人員", role: "STAFF" }];
  }));
  expect(await readConsultationRoster("formal-employee")).toHaveLength(1);
});

it.each([
  { legacy: [], expected: "verified" },
  { legacy: [{ status: "unbound", customer_uuid: "customer-1" }], expected: "invalid" },
  { legacy: [{ status: "blocked", customer_uuid: "customer-1" }], expected: "invalid" },
  { legacy: [{ status: "active", customer_uuid: "other-customer" }], expected: "invalid" },
])("checks the canonical LINE link and legacy restrictions ($expected)", async ({ legacy, expected }) => {
  const db = client(url => {
    if (url.pathname.endsWith("/line_customer_bindings")) return legacy;
    if (url.pathname.endsWith("/customers")) return [{ id: linked.customer_id, full_name: "會員" }];
    if (url.searchParams.has("customer_id")) return [{ line_subject_hash: hash }];
    return [linked];
  });
  expect((await readConsultationCustomer(db, org, hash, true)).status).toBe(expected);
});

it("rejects contradictory canonical LINE ownership", async () => {
  const db = client(url => url.pathname.endsWith("/line_customer_bindings")
    ? [] : [linked, { ...linked, customer_id: "other-customer" }]);
  expect((await readConsultationCustomer(db, org, hash, true)).status).toBe("invalid");
});

it("requires staff access and uses a conditional status update when reopening", async () => {
  const url = "https://example.com/api/staff/live-consultations/" + conversation;
  const request = () => new NextRequest(url, {
    method: "POST",
    headers: { Origin: "https://example.com", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "status", status: "active" }),
  });
  const props = { params: Promise.resolve({ conversationId: conversation }) };

  mocks.context.mockResolvedValue({ membershipId: "manager", manager: true, db: client((url, init) => {
    expect(url.searchParams.get("status")).toBe("eq.completed");
    expect(url.searchParams.get("assigned_membership_id")).toBe("is.null");
    expect(JSON.parse(String(init?.body))).toMatchObject({ status: "pending", completed_at: null });
    return [{ id: conversation }];
  }) });
  mocks.conversation.mockResolvedValueOnce(null);
  expect((await POST(request(), props)).status).toBe(404);
  mocks.conversation.mockResolvedValueOnce({ status: "completed", assigned_membership_id: null });
  expect((await POST(request(), props)).status).toBe(200);
});

describe("consultation assignment migration", () => {
  const db = new PGlite();
  beforeAll(async () => {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.staff_auth_memberships (id text primary key);
      create table public.live_consultation_conversations (
        id uuid primary key, organization_id uuid not null, status text not null,
        assigned_membership_id text references public.staff_auth_memberships(id),
        updated_at timestamptz
      );
      create table public.live_consultation_assignments (
        conversation_id uuid not null, from_membership_id text,
        to_membership_id text, changed_by_membership_id text not null
      );
      insert into public.live_consultation_conversations values ('${conversation}', '${org}', 'pending', null, now());
    `);
    await db.exec(readFileSync("supabase/migrations/20261202150000_live_consultation_staff_assignment.sql", "utf8"));
  });
  afterAll(() => db.close());

  async function assign(previous: string | null, status: string, target: string | null, actor: string | null) {
    const result = await db.query<{ changed: boolean }>(
      "select public.change_live_consultation_assignment($1,$2,$3,$4,$5,$6) as changed",
      [org, conversation, previous, status, target, actor],
    );
    return result.rows[0].changed;
  }

  it("assigns cross-database staff, rejects stale changes and atomically audits unassignment", async () => {
    expect(await assign(null, "pending", "formal-employee", "manager")).toBe(true);
    expect(await assign(null, "pending", "other-employee", "manager")).toBe(false);
    await expect(assign("formal-employee", "active", null, null)).rejects.toThrow();
    expect(await assign("formal-employee", "active", null, "manager")).toBe(true);
    await db.exec("update public.live_consultation_conversations set status = 'completed'");
    expect(await assign(null, "completed", "formal-employee", "manager")).toBe(true);
    const rows = await db.query("select status, assigned_membership_id from public.live_consultation_conversations");
    expect(rows.rows).toEqual([{ status: "completed", assigned_membership_id: "formal-employee" }]);
    const audit = await db.query("select to_membership_id from public.live_consultation_assignments");
    expect(audit.rows).toEqual([
      { to_membership_id: "formal-employee" }, { to_membership_id: null }, { to_membership_id: "formal-employee" },
    ]);
  });

  it("keeps the assignment function restricted to the service role", async () => {
    const result = await db.query(`
      select has_function_privilege('authenticated', 'public.change_live_consultation_assignment(uuid,uuid,text,text,text,text)', 'EXECUTE') as allowed
    `);
    expect(result.rows).toEqual([{ allowed: false }]);
  });
});
