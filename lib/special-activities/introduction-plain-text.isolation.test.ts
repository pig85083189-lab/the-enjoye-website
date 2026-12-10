import { expect, it } from "vitest";
import { looksLikeHtml, plainTextIntroduction } from "./introduction-plain-text";
import { sanitizeIntroduction } from "./introduction-html";

it("retains line breaks and paragraph boundaries while escaping source text", () => {
  expect(plainTextIntroduction("今天 & 明天\r\n保留換行\r\n \r\n下一段 <3"))
    .toBe("<p>今天 &amp; 明天<br />保留換行</p>\n<p>下一段 &lt;3</p>");
  expect(looksLikeHtml("下一段 <3")).toBe(false);
  expect(looksLikeHtml("<!doctype html><section>完整設計</section>")).toBe(true);
});

it("passes designed HTML through the same activity allowlist", () => {
  const { html } = sanitizeIntroduction(
    '<style>.grid{display:grid;grid-template-columns:1fr 1fr}.row{display:flex}@media(max-width:480px){.grid{grid-template-columns:1fr}} @import "https://example.test/font.css";</style>' +
    '<div class="grid" style="background:linear-gradient(90deg,#fff,#eee);border-radius:12px;box-shadow:0 2px 5px #aaa;position:fixed"><h1>今日心靈訊息</h1><p onclick="bad()">分析</p></div>',
    "fixture",
  );
  for (const value of ["display:grid", "display:flex", "@media", "linear-gradient", "border-radius", "box-shadow", "今日心靈訊息"])
    expect(html).toContain(value);
  expect(html).not.toMatch(/@import|onclick|position:fixed/);
});
