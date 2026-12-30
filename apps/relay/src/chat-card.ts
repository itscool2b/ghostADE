/** The MCP app is a fixed document. Its only transport is the embedding client. */
import { look } from "./signin-page";

export const card = {
  uri: "ui://ghost/chat",
  name: "Chat in Ghost",
  mimeType: "text/html;profile=mcp-app",
  _meta: {
    ui: {
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
      prefersBorder: false,
    },
  },
};

export const cardText = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Chat in Ghost</title><style>
:root{color-scheme:light dark;${look("light")}}
@media(prefers-color-scheme:dark){:root{${look("dark")}}}
:root[data-theme=light]{color-scheme:light;${look("light")}}
:root[data-theme=dark]{color-scheme:dark;${look("dark")}}
*{box-sizing:border-box;margin:0;min-width:0}
body{background:var(--bg);color:var(--ink);font:400 14px/21px "Timeless Sans",system-ui,sans-serif;overflow-wrap:anywhere}
main{display:grid;gap:12px;padding:16px}
h1{font-size:17px;line-height:23px;font-weight:500;text-wrap:balance}
p{color:var(--soft);font-size:13px}
#last{white-space:pre-wrap;max-height:10em;overflow:auto}
img{display:block;max-width:100%;height:auto}
footer,#steer{display:flex;gap:8px;align-items:center}
footer{flex-wrap:wrap}
input,button{font:inherit;color:inherit;background:none;border:0}
button{flex:none;cursor:pointer;border-radius:999px;padding:6px 12px;transition:background .12s ease}
button:hover{background:var(--line)}
button:disabled{cursor:default;color:var(--faint)}
#open{background:var(--act);color:var(--on-act);margin-left:auto}
#open:hover{background:var(--act-over)}
input{flex:1;border:1px solid var(--line);border-radius:10px;padding:8px 12px}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
[hidden],:empty:not(input,img){display:none}
@media(prefers-reduced-motion:reduce){*{transition:none}}
</style></head><body><main>
<header><h1 id="title">Chat in Ghost</h1><p id="state" role="status">Waiting for the chat…</p></header>
<div id="last"></div><p id="work"></p><img hidden id="picture" alt="Work shown in Ghost">
<div hidden id="steer"><input id="words" aria-label="Steer this turn" placeholder="Steer this turn" maxlength="4000" required><button id="send">Send</button></div>
<footer><button hidden id="stop">Stop</button><button hidden id="refresh">Refresh</button><button hidden id="open">Open in Ghost</button></footer>
<p id="notice" role="status"></p></main>
<script>
"use strict";
const el=id=>document.getElementById(id);
let chat, url, serial=0;
const pending=new Map();
const send=(method,params,reply)=>{const id=reply?++serial:undefined;if(reply)pending.set(id,reply);parent.postMessage({jsonrpc:"2.0",id,method,params},"*")};
const theme=ctx=>{if(["light","dark"].includes(ctx?.theme))document.documentElement.dataset.theme=ctx.theme};
const notice=words=>{el("notice").textContent=words};
function show(result) {
  const view=result?._meta?.ghost;
  if(!view||typeof view.chat!=="string"||!/^[-_a-zA-Z0-9]{1,128}$/.test(view.chat)){
    if(result?.isError) notice("Ghost could not open this chat.");
    return;
  }
  if(chat&&view.chat!==chat)return;
  chat=view.chat;
  el("title").textContent=view.title||"Untitled chat";
  el("state").textContent=[view.agent,view.waiting?"Needs you":({working:"Working",completed:"Finished",cancelled:"Stopped",failed:"Failed"})[view.status]].filter(Boolean).join(" · ");
  el("last").textContent=view.last||"";
  const files=Number.isSafeInteger(view.files)&&view.files>0?view.files+(view.files===1?" file changed":" files changed"):"";
  const checks=({passed:"passed",failed:"failed",waiting:"waiting",running:"running",timed_out:"timed out",stopped:"stopped"})[view.checks];
  el("work").textContent=[files,checks?"Last checks "+checks:""].filter(Boolean).join(" · ");
  const picture=result.content?.find?.(part=>part.type==="image"&&["image/png","image/jpeg"].includes(part.mimeType));
  if(picture){el("picture").src="data:"+picture.mimeType+";base64,"+picture.data;el("picture").hidden=false}
  else {el("picture").hidden=true;el("picture").removeAttribute("src")}
  const busy=view.status==="working";
  el("stop").hidden=!(busy&&view.stop);
  el("steer").hidden=!(busy&&view.steer);
  el("refresh").hidden=false;
  url=typeof view.url==="string"&&/^https:\\/\\/(?:preview\\.)?onghost\\.dev\\/remote#chat=[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{1,128}$/.test(view.url)?view.url:null;
  el("open").hidden=!url;
}
function tool(name,args,done) {
  if(!chat)return;
  const buttons=document.querySelectorAll("button");
  buttons.forEach(b=>{b.disabled=true});
  notice("Waiting for Ghost…");
  send("tools/call",{name,arguments:{chat,...args}},message=>{
    buttons.forEach(b=>{b.disabled=false});
    if(message.error||message.result?.isError){notice("Ghost couldn’t do that. Open the chat for details.");return}
    notice("");show(message.result);done?.();
  });
}
el("refresh").onclick=()=>tool("read",{});
el("stop").onclick=()=>tool("stop",{},()=>notice("Stop requested."));
el("words").onkeydown=event=>{if(event.key==="Enter"&&!event.isComposing){event.preventDefault();el("send").click()}};
el("send").onclick=()=>{
  const text=el("words").value.trim();
  if(text)tool("send",{text,now:true,wait:0},()=>{el("words").value="";notice("Sent.")});
};
el("open").onclick=()=>{if(url)send("ui/open-link",{url},m=>{if(m.error)notice("The host couldn’t open Ghost.")})};
window.addEventListener("message",event=>{
  if(event.source!==parent||parent===window||event.data?.jsonrpc!=="2.0")return;
  const m=event.data;
  if(m.method==="ui/notifications/tool-result")show(m.params);
  else if(m.method==="ui/notifications/host-context-changed")theme(m.params);
  else if(m.method==="ui/resource-teardown")parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*");
  else if(!m.method&&pending.has(m.id)){const done=pending.get(m.id);pending.delete(m.id);done(m)}
});
if(parent!==window)send("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"ghost",version:"1.0.0"},appCapabilities:{}},m=>{
  if(!m.result){notice("This host couldn’t open the chat card.");return}
  theme(m.result.hostContext);send("ui/notifications/initialized",{});
  new ResizeObserver(()=>send("ui/notifications/size-changed",{height:document.querySelector("main").offsetHeight})).observe(document.querySelector("main"));
});
</script></body></html>`;
