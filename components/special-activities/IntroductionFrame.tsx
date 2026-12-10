"use client";

import { useEffect, useRef, useState } from "react";

export function introductionDocument(html: string) {
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https://bfzquejrtgqzzarhkiya.supabase.co; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>
html{overflow-x:hidden}
body{margin:0;display:flow-root;color:#4f362f;background:#fffaf2;font:16px/1.7 sans-serif;overflow-wrap:anywhere}
*{box-sizing:border-box;min-width:0;max-width:100%}
img{max-width:100%;height:auto;vertical-align:middle}a{color:#81152f}h1,h2,h3{color:#81152f}
@media(max-width:480px){[style*="grid-template-columns"]{grid-template-columns:minmax(0,1fr)!important}
[style*="display:flex"],[style*="display:inline-flex"]{flex-wrap:wrap!important}}
</style></head><body>${html}</body></html>`;
}

export default function IntroductionFrame({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [height, setHeight] = useState(320);

  useEffect(() => () => observer.current?.disconnect(), []);

  function measure() {
    observer.current?.disconnect();
    const body = ref.current?.contentDocument?.body;
    if (!body) return;
    const resize = () => setHeight(Math.max(1, Math.ceil(body.getBoundingClientRect().height)));
    observer.current = new ResizeObserver(resize);
    observer.current.observe(body);
    resize();
  }

  return <iframe ref={ref} title={title} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
    onLoad={measure} srcDoc={introductionDocument(html)}
    style={{ display: "block", width: "100%", height, border: 0, borderRadius: 12 }} />;
}
