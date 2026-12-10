import sanitizeHtml from "sanitize-html";
import { safeInlineStyle, safeStyleSheet } from "./introduction-css";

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
  const styles: string[] = [];
  const cleanStyle = (attribs: Record<string, string>) => {
    const { style, id, ...rest } = attribs;
    if (id && !/^activity-/i.test(id)) rest.id = id;
    const clean = style && safeInlineStyle(style);
    return clean ? { ...rest, style: clean } : rest;
  };
  const body = sanitizeHtml(raw, {
    allowedTags: ["h1", "h2", "h3", "p", "br", "div", "span", "strong", "b", "em", "i", "u",
      "style", "section", "article", "header", "footer", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "a", "img", "figure", "figcaption", "hr", "font"],
    allowedAttributes: {
      "*": ["style", "class", "id"], a: ["href", "title", "rel", "target"],
      img: ["src", "alt", "loading"], font: ["size", "color"],
    },
    // Style nodes are extracted and rebuilt from allowlisted CSS before returning HTML.
    allowVulnerableTags: true,
    parseStyleAttributes: false,
    allowedSchemes: ["https", "mailto", "tel"],
    allowProtocolRelative: false,
    transformTags: {
      "*": (tagName, attribs) => ({ tagName, attribs: cleanStyle(attribs) }),
      a: (tagName, attributes) => ({
        tagName,
        attribs: {
          ...(attributes.style ? { style: attributes.style } : {}), ...(attributes.class ? { class: attributes.class } : {}), ...(attributes.id ? { id: attributes.id } : {}),
          ...(attributes.title ? { title: attributes.title } : {}),
          ...(/^(https:\/\/|mailto:|tel:)/i.test(attributes.href ?? "") ? { href: attributes.href, target: "_blank", rel: "noopener noreferrer" } : {}),
        },
      }),
      img: (tagName, attributes) => ({ tagName, attribs: { alt: attributes.alt?.slice(0, 300) ?? "",
        src: attributes.src ?? "", loading: "lazy", ...(attributes.style ? { style: attributes.style } : {}), ...(attributes.class ? { class: attributes.class } : {}), ...(attributes.id ? { id: attributes.id } : {}) } }),
      font: (_tagName, attributes) => {
        const sizes: Record<string, number> = { "1": 12, "2": 14, "3": 16, "4": 18, "5": 24, "6": 32, "7": 48 };
        const style = [attributes.color && "color:" + attributes.color, sizes[attributes.size] && "font-size:" + sizes[attributes.size] + "px"].filter(Boolean).join(";");
        return { tagName: "span", attribs: { style } };
      },
    },
    exclusiveFilter: (frame) => {
      if (frame.tag === "style") {
        styles.push(frame.text);
        return true;
      }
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
  const css = safeStyleSheet(styles.join("\n"));
  const html = (css ? "<style>" + css + "</style>" : "") + body;
  return { html, images: [...images], imageCount, removedImage };
}

export function hasIntroductionContent(html: string) {
  return /<img\b/i.test(html) || Boolean(sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;|&#160;|&#xA0;/gi, "").trim());
}
