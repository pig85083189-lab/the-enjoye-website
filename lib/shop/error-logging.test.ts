import { describe, expect, it, vi } from "vitest";
import {
  buildShopDbErrorLog,
  logShopDbError,
  shopDbErrorUserMessage,
  shopErrorCode,
} from "./error-logging";

describe("buildShopDbErrorLog", () => {
  it("keeps code/message/details/hint and only the order id prefix", () => {
    const log = buildShopDbErrorLog(
      {
        code: "23514",
        message: "new row violates check constraint shop_orders_total_check",
        details: "Failing row contains a value",
        hint: "Check the order total",
      },
      {
        operation: "shop_settle_order",
        orderId: "123e4567-e89b-12d3-a456-426614174000",
      },
    );
    expect(log).toEqual({
      operation: "shop_settle_order",
      code: "23514",
      orderIdPrefix: "123e4567",
      message: "new row violates check constraint shop_orders_total_check",
      details: "Failing row contains a value",
      hint: "Check the order total",
    });
    expect(JSON.stringify(log)).not.toContain("426614174000");
  });

  it("scrubs phone, email, quoted values, UUIDs and tokens", () => {
    const log = buildShopDbErrorLog(
      {
        code: "P0001",
        message:
          "customer '王小明' 0912-345-678 a@example.com " +
          "123e4567-e89b-12d3-a456-426614174000 " +
          "Bearer abc.def.ghi eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
        details: "Key (order_id)=(123e4567-e89b-12d3-a456-426614174000) exists",
        hint: "api_key=supersecretvalue",
      },
      { operation: "shop_settle_order" },
    );
    const text = JSON.stringify(log);
    expect(text).not.toContain("王小明");
    expect(text).not.toContain("0912");
    expect(text).not.toContain("a@example.com");
    expect(text).not.toContain("426614174000");
    expect(text).not.toContain("abc.def.ghi");
    expect(text).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(text).not.toContain("supersecretvalue");
    expect(log.details).toContain("Key (order_id)=(…)");
  });

  it("falls back to UNKNOWN and a safe operation name", () => {
    expect(shopErrorCode(null)).toBe("UNKNOWN");
    expect(shopErrorCode({ code: "not a code!" })).toBe("UNKNOWN");
    expect(buildShopDbErrorLog(null, { operation: "bad op!" })).toEqual({
      operation: "shop_db",
      code: "UNKNOWN",
    });
  });
});

describe("logShopDbError / shopDbErrorUserMessage", () => {
  it("writes one searchable console.error line and returns the code", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = logShopDbError(
        { code: "42883", message: "function shop_settle_order does not exist" },
        {
          operation: "shop_settle_order",
          orderId: "123e4567-e89b-12d3-a456-426614174000",
        },
      );
      expect(code).toBe("42883");
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toBe("[shop-db-error]");
      expect(spy.mock.calls[0][1]).toContain('"code":"42883"');
      expect(spy.mock.calls[0][1]).toContain('"orderIdPrefix":"123e4567"');
      expect(spy.mock.calls[0][1]).not.toContain("426614174000");
    } finally {
      spy.mockRestore();
    }
  });

  it("screen message keeps the plain fallback and adds the code", () => {
    expect(
      shopDbErrorUserMessage("收款結算未完成，請核對後再試", "23514"),
    ).toBe("收款結算未完成，請核對後再試（錯誤碼：23514，請截圖回報）");
  });
});
