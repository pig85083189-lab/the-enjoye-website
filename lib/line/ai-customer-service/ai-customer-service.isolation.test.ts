import { describe, expect, it, vi } from "vitest";
import {
  classifyGuardrail,
  findUngroundedPrice,
  LINE_AI_DEFAULT_SETTINGS,
  type LineAiSettings,
} from "./domain";
import { handleLineAiCustomerMessage, type LineAiDeps } from "./service";

const CATALOG = [
  { name: "臉部保濕課程", priceTwd: 1800, trialPriceTwd: 999, durationMinutes: 60, category: "臉部" },
  { name: "身體放鬆課程", priceTwd: 2200, trialPriceTwd: null, durationMinutes: 90, category: "身體" },
];

function settings(partial: Partial<LineAiSettings> = {}): LineAiSettings {
  return {
    ...LINE_AI_DEFAULT_SETTINGS,
    enabled: true,
    storeAddress: "台北市測試路 1 號",
    storeHoursText: "週一至週六 10:00–20:30",
    ...partial,
  };
}

function deps(partial: Partial<LineAiDeps> = {}) {
  const sent: string[] = [];
  const notified: Array<{ category: string; reason: string }> = [];
  const logged: Array<Record<string, unknown>> = [];
  const base: LineAiDeps = {
    loadSettings: async () => settings(),
    isStaffSender: async () => false,
    loadCatalog: async () => CATALOG,
    loadHistory: async () => [],
    countAiRepliesTodayForCustomer: async () => 0,
    callAi: async () => ({
      ok: true as const,
      model: "mock",
      text: JSON.stringify({
        reply: "臉部保濕課程 NT$1,800，約 60 分鐘。",
        confident: true,
        intent: "course_price",
      }),
    }),
    sendReply: async (text) => {
      sent.push(text);
      return true;
    },
    notifyManagers: async (input) => {
      notified.push({ category: input.category, reason: input.reason });
      return { notified: true, detail: "sent:1,unbound:0" };
    },
    log: async (entry) => {
      logged.push({ ...entry });
    },
    // 2026-12-24 12:00 Taipei = 04:00 UTC, inside service hours.
    now: () => new Date("2026-12-24T04:00:00.000Z"),
    ...partial,
  };
  return { deps: base, sent, notified, logged };
}

describe("LINE AI 客服 guardrail pre-filter", () => {
  it("classifies complaint before refund when both appear", () => {
    expect(classifyGuardrail("我要客訴並且退款")?.category).toBe("complaint");
    expect(classifyGuardrail("請問可以退款嗎")?.category).toBe("refund");
    expect(classifyGuardrail("我懷孕可以做嗎")?.category).toBe("body_condition");
    expect(classifyGuardrail("可以打折嗎")?.category).toBe("discount");
    expect(classifyGuardrail("請問課程多少錢")).toBeNull();
  });

  it("flags prices that are not in the backend catalog", () => {
    expect(findUngroundedPrice("只要 NT$999", CATALOG)).toBe(999);
    expect(findUngroundedPrice("臉部保濕課程 NT$1,800", CATALOG)).toBeNull();
    expect(findUngroundedPrice("約 60 分鐘", CATALOG)).toBeNull();
  });
});

describe("LINE AI 客服 handling (mock AI)", () => {
  it("answers a price question from the catalog without notifying managers", async () => {
    const { deps: d, sent, notified, logged } = deps();
    const result = await handleLineAiCustomerMessage(d, {
      text: "請問臉部保濕課程多少錢？",
      messageType: "text",
    });
    expect(result.outcome).toBe("AI_REPLIED");
    expect(sent[0]).toContain("NT$1,800");
    expect(notified).toHaveLength(0);
    expect(logged[0].outcome).toBe("AI_REPLIED");
  });

  it("hands off when the AI is not confident (unknown question)", async () => {
    const { deps: d, sent, notified } = deps({
      callAi: async () => ({
        ok: true as const,
        model: "mock",
        text: JSON.stringify({ reply: "不確定", confident: false, intent: "other" }),
      }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "你們有賣某某品牌的機器嗎？",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).toContain("轉給真人");
    expect(notified).toHaveLength(1);
  });

  it.each([
    ["complaint", "你們態度很差，我要客訴", "抱歉"],
    ["refund", "我要退款", "退款需要由主管確認"],
    ["body_condition", "我剛手術完可以做身體課程嗎", "身體狀況"],
    ["discount", "可以算便宜一點嗎", "以現場活動與票券為準"],
  ])("pre-filters %s before any AI call, apologises and notifies", async (category, text, needle) => {
    const callAi = vi.fn(async () => ({ ok: true as const, model: "mock", text: "{}" }));
    const { deps: d, sent, notified } = deps({ callAi });
    const result = await handleLineAiCustomerMessage(d, { text, messageType: "text" });
    expect(result.outcome).toBe("HANDOFF");
    expect(result.category).toBe(category);
    expect(sent[0]).toContain(needle);
    expect(notified[0].category).toBe(category);
    expect(callAi).not.toHaveBeenCalled();
  });

  it("fails closed to a handoff when the API key is missing", async () => {
    const { deps: d, sent, notified } = deps({
      callAi: async () => ({ ok: false as const, model: "mock", reason: "missing_key" }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "請問課程價格",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).toContain("轉給真人");
    expect(notified[0].reason).toBe("ai_missing_key");
  });

  it("never sends an AI reply with an invented price", async () => {
    const { deps: d, sent, notified } = deps({
      callAi: async () => ({
        ok: true as const,
        model: "mock",
        text: JSON.stringify({
          reply: "臉部保濕課程只要 NT$999。",
          confident: true,
          intent: "course_price",
        }),
      }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "臉部課程多少錢",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).not.toContain("999");
    expect(notified[0].reason).toContain("ungrounded_price");
  });

  it("never sends discount or efficacy promises from the AI", async () => {
    const { deps: d, sent } = deps({
      callAi: async () => ({
        ok: true as const,
        model: "mock",
        text: JSON.stringify({
          reply: "保證有效，還給您折扣。",
          confident: true,
          intent: "course_price",
        }),
      }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "這個課程有效嗎",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).not.toContain("保證有效");
  });

  it("booking intent: AI asks the slot, manager is notified, nothing is confirmed", async () => {
    const { deps: d, sent, notified } = deps({
      callAi: async () => ({
        ok: true as const,
        model: "mock",
        text: JSON.stringify({
          reply: "好的，請問您想做哪個課程、希望哪一天幾點呢？時段會由主管確認後回覆您。",
          confident: true,
          intent: "booking",
        }),
      }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "明天有空位可以預約嗎",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).toContain("主管確認");
    expect(notified[0].category).toBe("booking");
  });

  it("does nothing when the backend switch is off", async () => {
    const { deps: d, sent, notified } = deps({
      loadSettings: async () => settings({ enabled: false }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "請問課程價格",
      messageType: "text",
    });
    expect(result.outcome).toBe("SKIPPED_DISABLED");
    expect(sent).toHaveLength(0);
    expect(notified).toHaveLength(0);
  });

  it("outside service hours replies politely and still notifies managers", async () => {
    const { deps: d, sent, notified } = deps({
      // 2026-12-24 03:00 Taipei = 2026-12-23 19:00 UTC.
      now: () => new Date("2026-12-23T19:00:00.000Z"),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "我要客訴",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).toContain("抱歉");
    expect(notified).toHaveLength(1);
  });

  it("hands off address questions when store info is not configured", async () => {
    const callAi = vi.fn(async () => ({ ok: true as const, model: "mock", text: "{}" }));
    const { deps: d, notified } = deps({
      callAi,
      loadSettings: async () =>
        settings({ storeAddress: "", storeHoursText: "", storePhone: "" }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "請問地址在哪",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(notified[0].reason).toBe("store_info_not_configured");
    expect(callAi).not.toHaveBeenCalled();
  });

  it("hands off non-text messages (e.g. a photo) to a human", async () => {
    const { deps: d, notified } = deps();
    const result = await handleLineAiCustomerMessage(d, {
      text: null,
      messageType: "image",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(result.category).toBe("non_text");
    expect(notified).toHaveLength(1);
  });

  it("does not answer bound staff/manager senders", async () => {
    const { deps: d, sent } = deps({ isStaffSender: async () => true });
    const result = await handleLineAiCustomerMessage(d, {
      text: "孕媽咪 SPA 多少錢",
      messageType: "text",
    });
    expect(result.outcome).toBe("SKIPPED_STAFF");
    expect(sent).toHaveLength(0);
  });

  it("answers bound staff test messages with the 測試： prefix", async () => {
    const { deps: d, sent, logged } = deps({ isStaffSender: async () => true });
    const result = await handleLineAiCustomerMessage(d, {
      text: "測試：臉部保濕課程多少錢",
      messageType: "text",
    });
    expect(result.outcome).toBe("AI_REPLIED");
    expect(sent).toHaveLength(1);
    expect(logged[0]?.customerText).toBe("臉部保濕課程多少錢");
  });
});

describe("LINE AI 學習範例 (mock AI)", () => {
  it("feeds staff-taught examples into the prompt, capped at 10", async () => {
    let seenPrompt = "";
    const examples = Array.from({ length: 15 }, (_, i) => ({
      customerText: `問題${i}`,
      staffReply: `親愛的，我們會這樣回${i}💕`,
    }));
    const { deps: d } = deps({
      loadExamples: async () => examples,
      callAi: async (input) => {
        seenPrompt = input.systemPrompt;
        return {
          ok: true as const,
          model: "mock",
          text: JSON.stringify({
            reply: "親愛的，臉部保濕課程 NT$1,800💕",
            confident: true,
            intent: "course_price",
          }),
        };
      },
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "臉部保濕課程多少錢",
      messageType: "text",
    });
    expect(result.outcome).toBe("AI_REPLIED");
    expect(seenPrompt).toContain("店家教的回覆範例");
    expect(seenPrompt).toContain("我們會這樣回：親愛的，我們會這樣回0💕");
    expect(seenPrompt).toContain("價格一律以下方店家資料為準");
    expect(seenPrompt).not.toContain("問題10");
  });

  it("still blocks invented prices even when an example mentions one", async () => {
    const { deps: d, sent, notified } = deps({
      loadExamples: async () => [
        { customerText: "多少錢", staffReply: "親愛的只要 NT$999💕" },
      ],
      callAi: async () => ({
        ok: true as const,
        model: "mock",
        text: JSON.stringify({
          reply: "親愛的只要 NT$999💕",
          confident: true,
          intent: "course_price",
        }),
      }),
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "臉部保濕課程多少錢",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(sent[0]).not.toContain("999");
    expect(notified[0].reason).toContain("ungrounded_price");
  });

  it("handoff guardrails unchanged with examples loaded", async () => {
    const callAi = vi.fn(async () => ({ ok: true as const, model: "mock", text: "{}" }));
    const { deps: d, notified } = deps({
      loadExamples: async () => [{ customerText: "退款", staffReply: "好喔退給您" }],
      callAi,
    });
    const result = await handleLineAiCustomerMessage(d, {
      text: "我要退款",
      messageType: "text",
    });
    expect(result.outcome).toBe("HANDOFF");
    expect(result.category).toBe("refund");
    expect(callAi).not.toHaveBeenCalled();
    expect(notified).toHaveLength(1);
  });
});

describe("trial price", () => {
  it("prompt includes trial price only when enabled", async () => {
    const { buildLineAiSystemPrompt, normalizeLineAiSettings } = await import("./domain");
    const prompt = buildLineAiSystemPrompt({ settings: normalizeLineAiSettings({ enabled: true }), catalog: CATALOG });
    expect(prompt).toContain("首次體驗價 NT$999");
    expect(prompt).toContain("以會員系統顯示為準");
    expect(prompt).not.toContain("身體放鬆課程（身體）：原價 NT$2,200，首次體驗價");
  });
  it("trial amount is grounded, invented amount blocked", async () => {
    const { findUngroundedPrice } = await import("./domain");
    expect(findUngroundedPrice("原價 NT$1,800，首次體驗價 NT$999", CATALOG)).toBeNull();
    expect(findUngroundedPrice("體驗價 NT$888", CATALOG)).toBe(888);
  });
});
