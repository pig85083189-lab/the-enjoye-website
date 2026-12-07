import { readFileSync } from "node:fs";
import React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import CheckoutPage from "@/app/staff/(app)/checkout/page";
import { CheckoutPanel } from "@/features/checkout/CheckoutPanel";
import type { CheckoutPageClient } from "@/features/checkout/CheckoutPageClient";

vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("@/lib/tenant/OrganizationContext", () => ({
  useOrganization: () => ({ membership: { role: "MANAGER" } }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("mounts only one checkout workspace panel across both viewport layouts", () => {
  const source = readFileSync("features/checkout/CheckoutPageClient.tsx", "utf8");
  expect(source.match(/<CheckoutWorkspacePanel\b/g)).toHaveLength(1);
});

it.each([
  ["production", "production", false],
  ["preview", "production", true],
  [undefined, "development", true],
  [undefined, "production", false],
])("configures test checkout visibility for Vercel %s and Node %s", async (vercel, node, show) => {
  vi.stubGlobal("React", React);
  vi.stubEnv("VERCEL_ENV", vercel);
  vi.stubEnv("NODE_ENV", node);
  const page = await CheckoutPage();
  const client = page.props.children as React.ReactElement<React.ComponentProps<typeof CheckoutPageClient>>;
  expect(client.props.showCourseBagCheckoutTest).toBe(show);
});

it.each([false, true])("renders the full purchase form once with test visibility set to %s", async (show) => {
  vi.stubGlobal("React", React);
  const fetchMock = vi.fn(async (url: string) => Response.json(
    url.startsWith("/api/staff/commerce/course-bag-package?")
      ? { awards: [{
          purchaseId: "purchase", awardPosition: 1, prizeName: "測試資料",
          unitPrice: 1340, remainingPurchaseSessions: 20, courses: [{ id: "course", name: "課程" }],
        }] }
      : url.startsWith("/api/staff/commerce/course-bag-test?")
        ? { available: true, courses: [], awards: [], addOns: [], extra: 0 }
        : {},
  ));
  vi.stubGlobal("fetch", fetchMock);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  try {
    root.render(React.createElement(CheckoutPanel, {
      item: {
        id: "draft", draftId: "draft", kind: "draft", paid: false,
        appointmentId: "", transactionId: "", customerId: "member",
        customerName: "顧客", customerPhone: "", customerInitials: "", membership: null,
        serviceName: "課程", serviceCategory: "", durationMinutes: null, staffName: "",
        staffInitials: "", startAt: null, amountMinor: 0, status: { kind: "pending", title: "待結帳" },
        appointment: null, draft: null, transaction: null,
      },
      organizationId: "org", staffId: "staff", customer: null, onClose: vi.fn(),
      commerceRemoteRead: true, commerceRemoteWrite: true, showCourseBagCheckoutTest: show,
      remoteDraft: {
        id: "draft", organizationId: "org", locationId: "location", customerId: "member",
        status: "OPEN", items: [], discounts: [], payments: [], subtotal: 0, discountTotal: 0,
        total: 0, currency: "TWD", createdByStaffId: "staff", createdAt: "v1", updatedAt: "v1",
      },
    }));
    await vi.waitFor(() => expect(host.textContent).toContain("福袋專屬套票購買"));
    expect([...host.querySelectorAll("h3")].filter(heading => heading.textContent === "福袋專屬套票購買")).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => url.startsWith("/api/staff/commerce/course-bag-test?"))).toHaveLength(show ? 1 : 0);
    if (show) {
      await vi.waitFor(() => expect(host.textContent).toContain("會員可用福袋優惠（測試）"));
    } else {
      expect(host.textContent).not.toContain("會員可用福袋優惠（測試）");
    }
  } finally {
    root.unmount();
    host.remove();
  }
});
