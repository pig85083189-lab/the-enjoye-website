import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeListCarousel,
  validateListCarousel,
} from "./list-carousel";

test("null／缺欄位（SQL 未執行）回空輪播", () => {
  assert.deepEqual(normalizeListCarousel(null), { version: 1, slides: [] });
  assert.deepEqual(normalizeListCarousel(undefined), { version: 1, slides: [] });
  assert.deepEqual(normalizeListCarousel({ version: 1 }), { version: 1, slides: [] });
});

test("完整輪播圖保留順序；沒圖項目略過", () => {
  const carousel = normalizeListCarousel({
    version: 1,
    slides: [
      { id: "a", imageUrl: "https://example.com/a.png", imagePath: "", activityId: null },
      { id: "empty", imageUrl: "", imagePath: "", activityId: null },
      { id: "b", imageUrl: "", imagePath: "org/appearance/b.png", activityId: "bad" },
    ],
  });
  assert.equal(carousel.slides.length, 2);
  assert.equal(carousel.slides[0].id, "a");
  assert.equal(carousel.slides[1].activityId, null);
});

test("驗證：沒圖、http 網址、危險路徑都擋", () => {
  assert.equal(validateListCarousel({ version: 1, slides: [] }), null);
  assert.match(
    validateListCarousel({ version: 1, slides: [{ imageUrl: "", imagePath: "" }] }) ?? "",
    /上傳圖片或填圖片網址/,
  );
  assert.match(
    validateListCarousel({
      version: 1,
      slides: [{ imageUrl: "http://example.com/a.png", imagePath: "" }],
    }) ?? "",
    /https/,
  );
  assert.match(
    validateListCarousel({
      version: 1,
      slides: [{ imageUrl: "", imagePath: "../secret.png" }],
    }) ?? "",
    /重新上傳/,
  );
});
