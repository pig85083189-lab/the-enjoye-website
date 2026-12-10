import postcss from "postcss";

const length = /^(?:-?(?:\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})(?:px|rem|em|%|vh|vw|fr)?|auto|min-content|max-content)$/i;
const colors = /^(?:#[a-f0-9]{3,8}|[a-z]{3,24}|(?:rgb|rgba|hsl|hsla)\([0-9.,% /-]+\))$/i;
const keywords: Record<string, RegExp> = {
  display: /^(grid|flex|block|inline|inline-block|inline-flex|inline-grid)$/,
  "flex-wrap": /^(wrap|nowrap|wrap-reverse)$/,
  "flex-direction": /^(row|column|row-reverse|column-reverse)$/,
  "justify-content": /^(normal|start|end|center|stretch|flex-start|flex-end|space-between|space-around|space-evenly)$/,
  "align-items": /^(normal|start|end|center|stretch|baseline|flex-start|flex-end)$/,
  "object-fit": /^(contain|cover|fill|none|scale-down)$/,
  "text-align": /^(left|center|right|justify|start|end)$/,
  "font-weight": /^(normal|bold|[1-9]00)$/,
  "font-style": /^(normal|italic)$/,
  "text-decoration": /^(none|underline|line-through)$/,
};
const noNetwork = /^[a-z0-9#(),.% +\/-]+$/i;
const gradient = /^(?:linear-gradient|radial-gradient)\([a-z0-9#(),.% +\/-]+\)$/i;
const gridToken = /(?:repeat|minmax|fit-content)\(|auto-fit|auto-fill|auto|min-content|max-content|\d{1,3}(?:\.\d{1,3})?(?:px|rem|em|%|fr)?|[ ,)]/gi;
const prohibited = /\b(?:url|image|image-set|paint|element|expression|attr|var|env)\s*\(/i;

function allowed(property: string, value: string) {
  if (value.length > 500 || prohibited.test(value) || !noNetwork.test(value)) return false;
  if (keywords[property]) return keywords[property].test(value);
  if (["background", "background-color", "color", "border-color"].includes(property))
    return colors.test(value) || (property === "background" && gradient.test(value));
  if (property === "grid-template-columns") return value !== "" && value.replace(gridToken, "") === "";
  if (property === "aspect-ratio") return /^(?:auto|\d{1,3}(?:\.\d{1,3})?(?:\s*\/\s*\d{1,3}(?:\.\d{1,3})?)?)$/.test(value);
  if (/^(?:border(?:-(?:top|left|right|bottom))?|box-shadow|text-shadow)$/.test(property))
    return value !== "" && value.replace(/#[a-f0-9]{3,8}|(?:rgba?|hsla?)\([0-9.,% /-]+\)|-?\d{1,3}(?:\.\d{1,3})?(?:px|rem|em)?|[a-z]{3,24}|[ ,]/gi, "") === "";
  if (/^(?:gap|row-gap|column-gap|padding(?:-(?:top|bottom|left|right|inline|block))?|margin(?:-(?:top|bottom|left|right|inline|block))?|border-radius|border-width|font-size|letter-spacing|line-height|width|max-width|height|max-height|flex|flex-basis|object-position)$/.test(property))
    return value.split(/\s+/).every(token => length.test(token) || /^(?:left|right|top|bottom|center|normal|small|medium|large|x-large|xx-large)$/.test(token));
  return false;
}

function declarations(nodes: postcss.ChildNode[]) {
  return nodes.flatMap(node => {
    if (node.type !== "decl") return [];
    const property = node.prop.toLowerCase();
    const value = node.value.trim();
    return allowed(property, value) ? [property + ":" + value] : [];
  }).join(";");
}

export function safeInlineStyle(css: string) {
  try {
    if (css.length > 12_000) return "";
    const root = postcss.parse("x{" + css + "}");
    const rule = root.nodes[0];
    return root.nodes.length === 1 && rule?.type === "rule" && rule.selector === "x" ? declarations(rule.nodes) : "";
  } catch { return ""; }
}

const responsive = /^(?:(?:screen|all)\s+and\s+)?\((?:(?:min|max)-width\s*:\s*\d{1,4}(?:\.\d+)?(?:px|em|rem)|orientation\s*:\s*(?:portrait|landscape))\)(?:\s+and\s+\((?:min|max)-width\s*:\s*\d{1,4}(?:\.\d+)?(?:px|em|rem)\))?$/i;
const selector = /^[a-z0-9_.# >+~-]+$/i;

export function safeStyleSheet(css: string) {
  const mobile: string[] = [];
  function scope(nodes: postcss.ChildNode[], allowMedia: boolean): string {
    return nodes.flatMap(node => {
      if (node.type === "rule" && node.selector.length <= 240 && node.selector.split(",").every(item => selector.test(item.trim()))) {
        const clean = declarations(node.nodes);
        if (allowMedia && /(?:^|;)grid-template-columns:/.test(clean))
          mobile.push(node.selector + "{grid-template-columns:minmax(0,1fr)}");
        return clean ? [node.selector + "{" + clean + "}"] : [];
      }
      if (allowMedia && node.type === "atrule" && node.name === "media" && responsive.test(node.params) && node.nodes) {
        const content = scope(node.nodes, false);
        return content ? ["@media " + node.params + "{" + content + "}"] : [];
      }
      return [];
    }).join("");
  }
  if (css.length > 30_000) return "";
  try {
    const nodes = postcss.parse(css).nodes;
    const base = scope(nodes.filter(node => node.type !== "atrule"), true);
    const media = scope(nodes.filter(node => node.type === "atrule"), true);
    const fallback = mobile.length ? "@media (max-width:480px){" + mobile.join("") + "}" : "";
    return base + (fallback && !media.includes(fallback) ? fallback : "") + media;
  } catch { return ""; }
}
