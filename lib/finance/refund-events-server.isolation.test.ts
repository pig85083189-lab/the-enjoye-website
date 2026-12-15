import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  parseFinanceRefundRpcEvent,
  readFinanceRefundEvents,
} from "./refund-events-server";

const event = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  source: "oil",
  refundedAt: "2026-12-02T02:00:00.000Z",
  originalTransactionId: "t1",
  originalTransactionNumber: "TX-t1",
  originalCompletedAt: "2026-12-01T02:00:00.000Z",
  originalStatus: "COMPLETED",
  amountMinor: 400,
  deductedMinor: 300,
  storedValueReturnedMinor: 100,
  ...patch,
});

function dbWithRpc(rpc: ReturnType<typeof vi.fn>): SupabaseClient {
  return { rpc } as unknown as SupabaseClient;
}

describe("finance refund server RPC read", () => {
  it("calls finance_refund_events with the validated uuids and pages by 1000", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => event(`oil:r${i}`));
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: { events: page, total: 1001 }, error: null })
      .mockResolvedValueOnce({
        data: { events: [event("oil:last")], total: 1001 },
        error: null,
      });
    const result = await readFinanceRefundEvents(dbWithRpc(rpc), "org-uuid", "loc-uuid");
    expect(rpc).toHaveBeenNthCalledWith(1, "finance_refund_events", {
      p_organization_id: "org-uuid",
      p_location_id: "loc-uuid",
      p_limit: 1000,
      p_offset: 0,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "finance_refund_events", {
      p_organization_id: "org-uuid",
      p_location_id: "loc-uuid",
      p_limit: 1000,
      p_offset: 1000,
    });
    expect(result.events).toHaveLength(1001);
    expect(result.total).toBe(1001);
    expect(result.truncated).toBe(false);
  });

  it("propagates the real RPC error code (42501) instead of masking it", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "42501", message: "finance refund history forbidden" },
    });
    await expect(
      readFinanceRefundEvents(dbWithRpc(rpc), "org-uuid", "loc-uuid"),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("never deducts a VOIDED original twice and caps deduction at amount", () => {
    expect(
      parseFinanceRefundRpcEvent(
        event("course:t1", { source: "course", originalStatus: "VOIDED", deductedMinor: 400 }),
      ).deductedMinor,
    ).toBe(0);
    expect(
      parseFinanceRefundRpcEvent(event("oil:r1", { deductedMinor: 999 })).deductedMinor,
    ).toBe(400);
  });

  it("fails closed on malformed RPC rows", () => {
    expect(() => parseFinanceRefundRpcEvent(event("x", { source: "nope" }))).toThrow();
    expect(() => parseFinanceRefundRpcEvent(null)).toThrow();
  });
});
