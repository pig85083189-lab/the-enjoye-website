import "server-only";
import sanitizeHtml from "sanitize-html";

const ALLOWED_MEDIA_ORIGIN="https://bfzquejrtgqzzarhkiya.supabase.co";
function safeMediaUrl(src:string,tag:string){try{const u=new URL(src);return u.protocol==="https:"&&u.origin===ALLOWED_MEDIA_ORIGIN&&u.pathname.startsWith("/storage/v1/object/public/course-cms-media/")||tag==="iframe"&&u.protocol==="https:"&&["www.youtube-nocookie.com","www.youtube.com"].includes(u.hostname)&&/^\/embed\/[A-Za-z0-9_-]{11}$/.test(u.pathname)}catch{return false}}


/** Only a small editorial HTML subset is published; scripts and arbitrary CSS never reach the public site. */
// Layout-only values: no URLs, variables, positioning, or executable CSS.
const length=String.raw`(?:0|(?:\d{1,3}(?:\.\d{1,2})?)(?:px|rem|em|%|vw|vh))`;
const size=new RegExp("^(?:"+length+"|auto|none|clamp\\("+length+",\\s*"+length+",\\s*"+length+"\\))$");
const spacing=new RegExp("^(?:"+length+"|auto)(?:\\s+(?:"+length+"|auto)){0,3}$");
const hex=/^#[0-9a-fA-F]{3,8}$/;
export function sanitizeCourseHtml(raw:string){
 return sanitizeHtml(raw,{
  allowedTags:["p","br","strong","b","em","i","u","s","blockquote","h1","h2","h3","h4","h5","h6","ul","ol","li","hr","a","img","video","source","figure","figcaption","div","span","table","thead","tbody","tr","th","td","iframe","section","article","details","summary"],
  allowedAttributes:{
   a:["href","title","target","rel"],
   div:["class"],
   img:["src","alt","width","height","loading"],
   video:["src","poster","controls","preload","width","height","playsinline"],
   source:["src","type"],
   iframe:["src","title","loading","allowfullscreen","width","height"],
   "th":["colspan","rowspan","scope"],
   "td":["colspan","rowspan"],
   "*":["style"]
  },
  allowedClasses:{div:["cms-carousel"]},
  allowedSchemes:["https","http","mailto","tel"],
  allowedSchemesByTag:{img:["https"],video:["https"],source:["https"],iframe:["https"]},
  allowedIframeHostnames:["www.youtube.com","www.youtube-nocookie.com","youtube.com"],
  allowedStyles:{
   "*":{
    "color":[/^#[0-9a-fA-F]{3,8}$/,/^rgb\((?:\s*\d{1,3}\s*,){2}\s*\d{1,3}\s*\)$/],
    "background-color":[hex],
    "background":[hex,/^transparent$/],
    "font-family":[/^(?:['"]?[a-zA-Z0-9\u4e00-\u9fff -]{1,40}['"]?)(?:,\s*['"]?[a-zA-Z0-9\u4e00-\u9fff -]{1,40}['"]?){0,5}$/],
    "font-size":[size],"font-weight":[/^(?:normal|bold|[1-9]00)$/],
    "line-height":[size,/^[1-3](?:\.\d{1,2})?$/],
    "letter-spacing":[size,/^-1px$/],
    "width":[size],"max-width":[size],"min-width":[size],"height":[size],"max-height":[size],
    "margin":[spacing],"padding":[spacing],"margin-top":[size],"margin-bottom":[size],
    "margin-left":[size],"margin-right":[size],"padding-left":[size],
    "display":[/^(block|inline|inline-block|flex|grid)$/],
    "flex-wrap":[/^(wrap|nowrap)$/],"flex-direction":[/^(row|column)$/],
    "flex":[/^1 1 \d{1,3}px$/],
    "align-items":[/^(start|end|center|stretch|flex-start|flex-end)$/],
    "justify-content":[/^(start|end|center|space-between|space-around|flex-start|flex-end)$/],
    "gap":[size],"grid-template-columns":[/^repeat\(2,\s*minmax\(0,\s*1fr\)\)$/],
    "border":[/^\d{1,2}px solid #[0-9a-fA-F]{3,8}$/],
    "border-bottom":[/^\d{1,2}px solid #[0-9a-fA-F]{3,8}$/],
    "border-radius":[spacing],"overflow":[/^(hidden|auto)$/],
    "object-fit":[/^(cover|contain)$/],"text-decoration":[/^(none|underline)$/],
    "cursor":[/^pointer$/],
    "text-align":[/^(left|center|right|justify)$/]
   }
  },
  transformTags:{
   "a":(tagName,attribs)=>({tagName,attribs:{...attribs,rel:"noopener noreferrer",...(attribs.target==="_blank"?{target:"_blank"}:{})}})
  },
  exclusiveFilter:(frame)=>{
   if(frame.tag==="iframe")return !safeMediaUrl(frame.attribs.src||"","iframe");
   if(frame.tag==="video")return !!frame.attribs.src&&!safeMediaUrl(frame.attribs.src,"video");
   if(["img","source"].includes(frame.tag))return !safeMediaUrl(frame.attribs.src||"",frame.tag);
   return false;
  }
 });
}
