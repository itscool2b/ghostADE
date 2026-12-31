/**
 * The page a person sees while a bot signs in (docs/remote-sessions.md, "Signing a bot in").
 *
 * It is drawn whole for every state and works without scripts: each step is a form that posts to
 * where the page is. With scripts it starts by itself once it is looked at, and goes back to the bot
 * once Ghost answered. It never names a computer, a person or a workspace, and whatever a bot calls
 * itself is text (`plainName`), escaped here once more.
 *
 * The look is Ghost's own (docs/design/visual-language.md), white or near black by the device, from
 * the shared tokens and the shared drawing of the logo. It stands at the same height in every state,
 * so nothing moves as one follows another.
 */
import {
  LOGO_CAP,
  LOGO_COLOR,
  LOGO_EYES,
  LOGO_UNDER,
  LOGO_VIEWBOX,
  logoParts,
} from "../../../packages/ui/src/graphite/logoPaths";
import { GRAPHITE_COLORS, GRAPHITE_LIGHT_COLORS } from "../../../packages/ui/src/graphite/tokens";
import { randomId } from "./common";
import type { Why } from "./signin";

/** What a page is drawn for. */
export type View =
  /** A card's address: nothing was asked yet. */
  | { readonly at: "start" }
  /** The general address: which computer, by the code its card shows or by an account. */
  | { readonly at: "code"; readonly wrong?: string; readonly account: boolean }
  | { readonly at: "email"; readonly wrong?: string }
  | { readonly at: "mailed"; readonly email: string; readonly wrong?: string }
  /** The code of a bot that has no page of its own. */
  | { readonly at: "bot"; readonly wrong?: string }
  /** Asked, or about to be: the page waits. */
  | { readonly at: "asked"; readonly number: string | null }
  | { readonly at: "approved" | "refused"; readonly to: string | null }
  | {
      readonly at: "over";
      readonly why: Why | "broken" | "unknown" | "refused" | "slow" | "trouble";
      /** Whether asking again from here can help. */
      readonly again: boolean;
      /** Back to the bot, when it was asked for in a way it has to hear about. */
      readonly to?: string;
    }
  /** Where a bot that signs in with a code sends its person. */
  | { readonly at: "elsewhere" }
  /** The address itself, opened in a browser. */
  | { readonly at: "address"; readonly site: string };

/** What the page says about who asks: what it calls itself, and where its answer goes. */
export interface Asker {
  readonly name: string;
  /** A host; "" for a program on this device; null when nothing goes back from this page. */
  readonly site: string | null;
}

export interface Page {
  readonly view: View;
  readonly asker?: Asker;
  /** Where the page's form goes. */
  readonly action?: string;
  /** What it says beside what is typed. */
  readonly hidden?: Readonly<Record<string, string>>;
}

export function escaped(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const OVER: Record<Extract<View, { at: "over" }>["why"], readonly [title: string, text: string]> = {
  ended: ["This link has ended", "Open Ghost and make a new one."],
  expired: ["Nobody answered in Ghost", "Ask again, and approve it there within two minutes."],
  replaced: [
    "Another page asked after this one",
    "Go on there. If that was not you, ask again and check the number.",
  ],
  away: [
    "Ghost is not open on your computer",
    "Open it there, with remote access on, then ask again.",
  ],
  old: ["Ghost on your computer is too old for this", "Update it there, then ask again."],
  busy: ["Ghost is linking another bot", "Finish that there first, then ask again."],
  elsewhere: [
    "Another workspace is open in Ghost",
    "Open the one this bot was linked in, then ask again.",
  ],
  limited: ["Asked too often", "Wait a while, then start again from your bot."],
  broken: ["This page did not get all it needs", "Go back to your bot and start again there."],
  unknown: ["Ghost cannot tell which bot is asking", "Go back to your bot and start again there."],
  refused: ["Your bot asked for something else", "Go back to your bot and start again there."],
  slow: ["Too many tries from here", "Wait a minute, then try again."],
  trouble: ["That did not work", "Try again in a moment."],
};

const LOGO = (() => {
  const [width, height] = LOGO_VIEWBOX;
  const paths = logoParts().map(([part, d]) => `<path class="${part}" d="${d}"/>`);
  return `<svg class="logo" viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">${paths.join("")}</svg>`;
})();

/** Where the relay serves the page's letters (`src/oauth.ts`). */
export const FACE = "/mcp/timeless-sans.woff2";

export const look = (name: "light" | "dark") => {
  const color = name === "light" ? GRAPHITE_LIGHT_COLORS : GRAPHITE_COLORS;
  return [
    `--bg:${color.window};--ink:${color["fg-1"]};--soft:${color["fg-2"]};--faint:${color["fg-3"]}`,
    `--line:${color["line-strong"]};--act:${color.primary};--act-over:${color["primary-hover"]}`,
    `--on-act:${color["on-light"]};--focus:${color.focus};--link:${color.volt};--red:${color.red}`,
    `--cap:${LOGO_CAP[name]};--under:${LOGO_UNDER[name]}`,
  ].join(";");
};

const STYLE = `
@font-face{font-family:"Timeless Sans";font-style:normal;font-weight:300 800;font-display:swap;font-feature-settings:"ss01","ss05","ss06","ss07";src:url("${FACE}") format("woff2")}
:root{color-scheme:light dark;${look("light")}}
@media (prefers-color-scheme:dark){:root{${look("dark")}}}
*{box-sizing:border-box;margin:0}
html{background:var(--bg);-webkit-text-size-adjust:100%;text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
body{display:grid;justify-items:center;padding:clamp(24px,20vh,360px) max(24px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(24px,env(safe-area-inset-left));color:var(--ink);font:400 15px/22px "Timeless Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
main{width:100%;max-width:344px;display:grid;justify-items:center;gap:8px;text-align:center;overflow-wrap:anywhere}
.logo{width:56px;height:auto;margin-bottom:12px}
.under{fill:var(--under)}.body{fill:${LOGO_COLOR}}.eyes{fill:${LOGO_EYES}}.cap{fill:var(--cap)}
h1{font-size:24px;line-height:30px;font-weight:500;letter-spacing:-.022em;font-variation-settings:"STYL" 100;text-wrap:balance}
p{color:var(--soft);text-wrap:pretty}
.number{margin:12px 0;color:var(--ink);font-size:56px;line-height:64px;font-weight:500;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.number[data-empty]{color:var(--faint)}
form{width:100%;display:grid;gap:12px;margin-top:12px}
form[data-wait],form.other{margin-top:0}
label{font-size:13px;line-height:20px;color:var(--soft);text-align:left}
input{display:block;width:100%;height:44px;margin-top:4px;padding:0 14px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font:inherit;font-size:16px}
input:focus{border-color:var(--focus);outline:1px solid var(--focus)}
button,.act{display:block;width:100%;height:44px;padding:0 20px;border:0;border-radius:999px;background:var(--act);color:var(--on-act);font:inherit;font-weight:500;line-height:44px;text-align:center;text-decoration:none;cursor:pointer;transition:background-color .12s cubic-bezier(.2,0,0,1)}
button:hover,.act:hover{background:var(--act-over)}
.act{margin-top:12px}
button.other,button.other:hover{background:none;color:var(--link);font-size:13px;font-weight:400}
button.other:hover{text-decoration:underline;text-underline-offset:3px}
:is(button,.act):focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.wrong{color:var(--red)}
.quiet{font-size:13px;line-height:20px;color:var(--faint);margin-top:8px}
.quiet+.quiet{margin-top:0}
[hidden]{display:none}
@media (scripting:enabled){form[data-start]{visibility:hidden}}
@media (max-height:440px){body{padding-top:24px}.logo{width:44px;margin-bottom:4px}.number{margin:0;font-size:44px;line-height:52px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

/*
 * Two things only. A page nobody looks at (a link preview, a tab opened behind) asks nobody
 * anything: its form is sent once the page is on the screen. A page that waits hears at once when
 * Ghost answered, and goes back to the bot; for anything else it posts its form, and is drawn anew.
 */
const SCRIPT = `
(()=>{
const start=document.querySelector("form[data-start]");
if(start){
let sent=false;
const go=()=>{if(sent||document.visibilityState!=="visible"||document.prerendering)return;sent=true;start.submit()};
document.addEventListener("visibilitychange",go);
const by=document.hasFocus();
if(by)go();else{addEventListener("focus",go);addEventListener("pointerdown",go)}
setTimeout(()=>start.removeAttribute("data-start"),by?4000:1200);
}
const wait=document.querySelector("form[data-wait]");
if(!wait)return;
const say=document.querySelector("[data-say]"),number=document.querySelector("[data-number]");
const pause=(ms)=>new Promise((done)=>setTimeout(done,ms));
let stands=wait.dataset.wait,failed=0;
const back=(now)=>{
const yes=now.stands==="approved";
document.title=yes?"Approved":"Refused";
document.querySelector("h1").textContent=document.title;
say.textContent=yes?(now.to?"Going back to your bot.":"You can close this page and go back to your bot."):"Nothing was linked.";
number.hidden=true;wait.hidden=true;
for(const one of document.querySelectorAll("[data-asked]"))one.hidden=true;
if(!now.to)return;
const link=document.querySelector("[data-back]");
link.href=now.to;link.hidden=false;
if(/^(javascript|data|vbscript):/i.test(now.to))return;
location.replace(now.to);
};
(async()=>{
for(;;){
const began=Date.now();
try{
const body=new URLSearchParams(new FormData(wait));body.set("seen",stands);
const answer=await fetch(wait.action,{method:"POST",headers:{Accept:"application/json"},body,cache:"no-store"});
if(answer.status===429){await pause(5000);continue}
if(!answer.ok)throw new Error();
const now=await answer.json();failed=0;
if(now.stands==="approved"||now.stands==="refused")return back(now);
if(now.stands==="over")return wait.submit();
if(now.stands==="asked"&&stands!=="asked"){number.textContent=now.number;number.removeAttribute("data-empty");say.textContent="Check that it shows this number."}
stands=now.stands;
}catch{
failed+=1;
if(failed>20)return wait.submit();
await pause(Math.min(1000*failed,5000));
}
if(Date.now()-began<900)await pause(900);
}
})();
})();
`;

const hiddenFields = (fields: Readonly<Record<string, string>>) =>
  Object.entries(fields)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escaped(value)}">`)
    .join("");

/** The page's words and its one action, and the title of its tab. */
function body({ view, asker, action = "", hidden = {} }: Page): { title: string; html: string } {
  const heading = (title: string) => `<h1>${escaped(title)}</h1>`;
  const form = (inside: string, more = "") =>
    `<form method="post" action="${escaped(action)}"${more}>${hiddenFields(hidden)}${inside}</form>`;
  // The other way to say which computer: words to press, since a view has one filled button.
  const other = (by: string, text: string) =>
    form(`<button class="other" name="by" value="${by}">${text}</button>`, ' class="other"');
  const wrong = (text: string | undefined) =>
    text === undefined ? "" : `<p class="wrong" role="alert">${escaped(text)}</p>`;
  // Who asks, in its own words, and where the person goes afterwards.
  const who =
    asker === undefined
      ? ""
      : [
          asker.name === ""
            ? ""
            : `<p class="quiet" data-asked>It calls itself “<bdi>${escaped(asker.name)}</bdi>”.</p>`,
          asker.site === null
            ? ""
            : `<p class="quiet" data-asked>${
                asker.site === ""
                  ? "Afterwards you go back to a program on this device. Approve only what you started yourself."
                  : `Afterwards you go back to ${escaped(asker.site)}.`
              }</p>`,
        ].join("");
  const own = `<p class="quiet">Go on only if you started this yourself, in your own bot.</p>`;
  const back = (to: string) =>
    `<a class="act" href="${escaped(to)}" rel="noreferrer">Go back to your bot</a>`;
  switch (view.at) {
    case "start":
      return {
        title: "Approve in Ghost",
        html: `${heading("Approve in Ghost")}<p>Ghost on your computer asks you whether this bot may be linked.</p>${form("<button>Ask Ghost</button>", " data-start")}${who}`,
      };
    case "code":
      return {
        title: "Link a bot to Ghost",
        html: `${heading("Which Ghost?")}<p>In Ghost, press Link a bot and type the code it shows.</p>${wrong(view.wrong)}${form(
          `<label>Code from Ghost<input name="card" required maxlength="80" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="text" placeholder="k7m2-9qd4" autofocus></label><button>Go on</button>`,
        )}${view.account ? other("account", "Use your Ghost account instead") : ""}${own}${who}`,
      };
    case "email":
      return {
        title: "Use your Ghost account",
        html: `${heading("Use your Ghost account")}<p>Every computer that is signed in to it asks you. Approve on one.</p>${wrong(view.wrong)}${form(
          `<label>Email<input name="email" type="email" required maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false" autofocus></label><button>Send me a code</button>`,
        )}${other("code", "Type the code from Ghost instead")}${own}${who}`,
      };
    case "mailed":
      return {
        title: "Check your email",
        html: `${heading("Check your email")}<p>Type the code that was sent to ${escaped(view.email)}.</p>${wrong(view.wrong)}${form(
          `<label>Code from the email<input name="mailed" required maxlength="16" autocomplete="one-time-code" inputmode="numeric" autofocus></label><button>Go on</button>`,
        )}${own}${who}`,
      };
    case "bot":
      return {
        title: "Type your bot’s code",
        html: `${heading("Type your bot’s code")}<p>Your bot shows it.</p>${wrong(view.wrong)}${form(
          `<label>Code from your bot<input name="bot" required maxlength="24" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" autofocus></label><button>Go on</button>`,
        )}${own}`,
      };
    case "asked": {
      const { number } = view;
      return {
        title: "Approve in Ghost",
        html: `${heading("Open Ghost and approve")}<p data-say role="status">${
          number === null ? "Asking Ghost on your computer." : "Check that it shows this number."
        }</p><p class="number" data-number${number === null ? " data-empty" : ""}>${
          number === null ? "··" : escaped(number)
        }</p>${who}${form(
          `<noscript><button>${number === null ? "Show the number" : "I approved it"}</button></noscript>`,
          ` data-wait="${number === null ? "asking" : "asked"}"`,
        )}<a class="act" data-back rel="noreferrer" hidden>Go back to your bot</a>`,
      };
    }
    case "approved":
      return {
        title: "Approved",
        html: `${heading("Approved")}<p>${
          view.to === null ? "You can close this page and go back to your bot." : "One more press."
        }</p>${view.to === null ? "" : back(view.to)}`,
      };
    case "refused":
      return {
        title: "Refused",
        html: `${heading("Refused")}<p>Nothing was linked.</p>${view.to === null ? "" : back(view.to)}`,
      };
    case "over": {
      const [title, text] = OVER[view.why];
      return {
        title,
        html: `${heading(title)}<p>${escaped(text)}</p>${
          view.again
            ? form("<button>Ask again</button>")
            : view.to === undefined
              ? ""
              : back(view.to)
        }`,
      };
    }
    case "elsewhere":
      return {
        title: "Approve in Ghost",
        html: `${heading("Open Ghost and approve")}<p>Check that it shows the number your bot gave you.</p>${own}`,
      };
    case "address":
      return {
        title: "An address for your bot",
        html: `${heading("This address is for your bot")}<p>Give it to your bot, not to a browser. It links the bot to Ghost on a computer once you approve it there.</p><a class="act" href="${escaped(view.site)}">What is Ghost?</a>`,
      };
  }
}

/** A page as it is sent. */
export function draw(page: Page, status = 200): Response {
  const nonce = randomId(16);
  const { title, html } = body(page);
  // The script is there only where something happens by itself.
  const alive = page.view.at === "start" || page.view.at === "asked";
  const whole = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escaped(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="${GRAPHITE_LIGHT_COLORS.window}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${GRAPHITE_COLORS.window}" media="(prefers-color-scheme: dark)">
<link rel="icon" href="data:,">
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>${LOGO}${html}</main>${alive ? `\n<script nonce="${nonce}">${SCRIPT}</script>` : ""}
</body>
</html>
`;
  return new Response(whole, { status, headers: pageHeaders(nonce) });
}

/**
 * What the page may do: draw itself, load its letters, and speak to where it came from. Nothing may
 * frame it, nothing of its address goes along to where it leads, and nobody keeps a copy.
 *
 * No `Cross-Origin-Opener-Policy`: a bot that opens this page in a window of its own is told the
 * end through that window, and the header would cut it off for good.
 */
function pageHeaders(nonce: string): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "font-src 'self'",
      "img-src data:",
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "X-Robots-Tag": "noindex, nofollow",
  };
}
