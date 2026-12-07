import sanitizeHtml from "sanitize-html";

const media = "https://bfzquejrtgqzzarhkiya.supabase.co/storage/v1/object/public/course-cms-media/";
const imagePath = /^[0-9a-f-]{36}\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:png|jpg|webp|gif)$/;
export const introHtmlLimit = 150_000;

export function introductionImagePath(source: string, org: string) {
  if (!source.startsWith(media)) return null;
  const path = source.slice(media.length);
  return imagePath.test(path) && path.startsWith(org + "/") ? path : null;
}

export function sanitizeIntroduction(raw: string, org: string) {
  const images = new Set<string>();
  let removedImage = false;
  let imageCount = 0;
  const html = sanitizeHtml(raw, {
    allowedTags: ["h1", "h2", "h3", "p", "br", "div", "span", "strong", "b", "em", "i", "u",
      "ul", "ol", "li", "blockquote", "a", "img", "figure", "figcaption", "hr", "font"],
    allowedAttributes: {
      "*": ["style"], a: ["href", "title", "rel", "target"],
      img: ["src", "alt", "loading"], font: ["size", "color"],
    },
    allowedStyles: { "*": {
      "text-align": [/^(left|center|right|justify)$/],
      color: [/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i, /^rgb\((?:\s*\d{1,3}\s*,){2}\s*\d{1,3}\s*\)$/],
      "font-size": [/^(?:1[0-9]|[2-5][0-9]|60)px$/, /^(?:small|medium|large|x-large|xx-large)$/],
      "font-weight": [/^(?:normal|bold|[1-9]00)$/],
      "font-style": [/^(?:normal|italic)$/],
      "text-decoration": [/^(?:none|underline|line-through)$/],
    } },
    allowedSchemes: ["https", "mailto", "tel"],
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attributes) => ({
        tagName,
        attribs: {
          ...(attributes.title ? { title: attributes.title } : {}),
          ...(/^(https:\/\/|mailto:|tel:)/i.test(attributes.href ?? "") ? { href: attributes.href, target: "_blank", rel: "noopener noreferrer" } : {}),
        },
      }),
      img: (tagName, attributes) => ({ tagName, attribs: { alt: attributes.alt?.slice(0, 300) ?? "",
        src: attributes.src ?? "", loading: "lazy" } }),
      font: (_tagName, attributes) => {
        const sizes: Record<string, number> = { "1": 12, "2": 14, "3": 16, "4": 18, "5": 24, "6": 32, "7": 48 };
        const style = [attributes.color && "color:" + attributes.color, sizes[attributes.size] && "font-size:" + sizes[attributes.size] + "px"].filter(Boolean).join(";");
        return { tagName: "span", attribs: { style } };
      },
    },
    exclusiveFilter: (frame) => {
      if (frame.tag !== "img") return false;
      const path = introductionImagePath(frame.attribs.src ?? "", org);
      if (path) {
        images.add(path);
        imageCount++;
      } else {
        removedImage = true;
      }
      return !path;
    },
  }).trim();
  return { html, images: [...images], imageCount, removedImage };
}

export function hasIntroductionContent(html: string) {
  return /<img\b/i.test(html) || Boolean(sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;|&#160;|&#xA0;/gi, "").trim());
}
