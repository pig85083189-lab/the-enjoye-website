import "server-only";
import sanitizeHtml from "sanitize-html";

const ALLOWED_MEDIA_ORIGIN="https://bfzquejrtgqzzarhkiya.supabase.co";
function safeMediaUrl(src:string,tag:string){try{const u=new URL(src);return u.protocol==="https:"&&u.origin===ALLOWED_MEDIA_ORIGIN&&u.pathname.startsWith("/storage/v1/object/public/course-cms-media/")||tag==="iframe"&&u.protocol==="https:"&&["www.youtube-nocookie.com","www.youtube.com"].includes(u.hostname)&&/^\/embed\/[A-Za-z0-9_-]{11}$/.test(u.pathname)}catch{return false}}


/** Only a small editorial HTML subset is published; scripts and arbitrary CSS never reach the public site. */
export function sanitizeCourseHtml(raw:string){
 return sanitizeHtml(raw,{
  allowedTags:["p","br","strong","b","em","i","u","s","blockquote","h1","h2","h3","h4","h5","h6","ul","ol","li","hr","a","img","video","source","figure","figcaption","div","span","table","thead","tbody","tr","th","td","iframe"],
  allowedAttributes:{
   a:["href","title","target","rel"],
   div:["class"],
   img:["src","alt","width","height","loading"],
   video:["src","poster","controls","preload","width","height"],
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
    "background-color":[/^#[0-9a-fA-F]{3,8}$/],
    "text-align":[/^(left|center|right|justify)$/]
   }
  },
  transformTags:{
   "a":(tagName,attribs)=>({tagName,attribs:{...attribs,rel:"noopener noreferrer",...(attribs.target==="_blank"?{target:"_blank"}:{})}})
  },
  exclusiveFilter:(frame)=>{
   if(frame.tag==="iframe")return !safeMediaUrl(frame.attribs.src||"","iframe");
   if(["img","video","source"].includes(frame.tag))return !safeMediaUrl(frame.attribs.src||"",frame.tag);
   return false;
  }
 });
}
