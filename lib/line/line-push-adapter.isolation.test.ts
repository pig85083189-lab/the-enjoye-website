import { describe, expect, it } from "vitest";
import { executeLinePushMessagesHttp, readLineErrorDetail } from "./line-push-adapter";

describe("LINE push error detail", () => {
  it("captures sanitized LINE message/details on HTTP 400", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      message: "The request body has 1 error(s)",
      details: [{ message: "must be specified", property: "messages[0].template.text" }],
    }), { status: 400, headers: { "x-line-request-id": "req-1" } });
    const result = await executeLinePushMessagesHttp({
      accessToken: "token", lineUserId: "U0123456789abcdef0123456789abcdef",
      messages: [{ type: "template" }], requestId: "bka-test",
      pushOpen: true, fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.httpOk).toBe(false);
    expect(result.httpStatus).toBe(400);
    expect(result.errorDetail).toContain("messages[0].template.text");
    expect(result.errorDetail).toContain("must be specified");
  });
  it("strips LINE user ids from error text", async () => {
    const detail = await readLineErrorDetail(new Response(JSON.stringify({
      message: "invalid to U0123456789abcdef0123456789abcdef",
    }), { status: 400 }));
    expect(detail).not.toContain("U0123456789abcdef0123456789abcdef");
    expect(detail).toContain("U***");
  });
});
