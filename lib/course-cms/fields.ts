export const OPTIONAL_COURSE_FIELD_LABELS = {
  category: "分類",
  coverUrl: "封面圖片網址",
  seoTitle: "SEO Title",
  seoDescription: "SEO Description",
  keywords: "目標關鍵字",
  ogImage: "OG 圖片網址",
  canonicalUrl: "Canonical URL",
} as const;

export type OptionalCourseField = keyof typeof OPTIONAL_COURSE_FIELD_LABELS;

const OPTIONAL_COURSE_FIELD_LIMITS: Record<OptionalCourseField, number> = {
  category: 500,
  coverUrl: 500,
  seoTitle: 500,
  seoDescription: 500,
  keywords: 1500,
  ogImage: 500,
  canonicalUrl: 500,
};

/**
 * Optional course fields may be left blank. An empty string (the editor's
 * default, or a field the user typed in and then cleared) is stored as null,
 * not treated as exceeding the length limit. Only a genuinely over-long
 * value is rejected, and the error names the field.
 */
export function validateOptionalCourseFields(
  body: Record<string, unknown>,
):
  | { values: Record<OptionalCourseField, string | null> }
  | { error: string } {
  const values = {} as Record<OptionalCourseField, string | null>;
  for (const field of Object.keys(
    OPTIONAL_COURSE_FIELD_LABELS,
  ) as OptionalCourseField[]) {
    const val = body[field];
    if (val === null || val === undefined || val === "") {
      values[field] = null;
      continue;
    }
    if (
      typeof val !== "string" ||
      val.length > OPTIONAL_COURSE_FIELD_LIMITS[field]
    ) {
      return { error: `${OPTIONAL_COURSE_FIELD_LABELS[field]}超出長度限制` };
    }
    values[field] = val;
  }
  return { values };
}
