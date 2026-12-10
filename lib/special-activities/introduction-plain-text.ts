function escapeHtml(value: string) {
  return value.replace(/[&<>]/g, char => char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;");
}

export function plainTextIntroduction(value: string) {
  return value.replace(/\r\n?/g, "\n").trim().split(/\n(?:[ \t]*\n)+/)
    .filter(Boolean).map(part => "<p>" + part.split("\n").map(escapeHtml).join("<br />") + "</p>").join("\n");
}

export function looksLikeHtml(value: string) {
  return /<(?:!doctype\b|\/?[a-z][\w-]*(?:\s|\/?>))/i.test(value);
}
