// Walks the built website in one browser and says what is wrong in it, with pictures of every place:
//   node walk.mjs --site <build/client> --tests <apps/web/tests> --out <folder> --name <label> --host mac|simulator|local
//     [--parts opening,strip,look,pages,press,scroll,ghost,still] [--size 1440x900] [--tools <folder>] [--udid X --axe <file>] [--turn 124]
//     [--engine webkit --dpr 3 --touch]   for a local one, with PW_MODULE
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { local, mac, simulator, sleep } from "./hosts.mjs";
import { Page } from "./page.mjs";
import { serve } from "./serve.mjs";
const { values } = parseArgs({ options: { site: { type: "string" }, tests: { type: "string" }, out: { type: "string" }, name: { type: "string" }, host: { type: "string" }, parts: { type: "string", default: "opening,strip,look,pages,press,scroll,ghost" }, size: { type: "string", default: "" }, tools: { type: "string", default: "" }, udid: { type: "string", default: "" }, axe: { type: "string", default: "" }, turn: { type: "string", default: "" }, engine: { type: "string", default: "webkit" }, dpr: { type: "string", default: "1" }, touch: { type: "boolean", default: false }, step: { type: "string", default: "0.86" } } });
const parts = values.parts.split(",");
const out = resolve(values.out, values.name);
mkdirSync(out, { recursive: true });
const lib = async (name) => import(pathToFileURL(resolve(values.tests, name)).href);
const [{ misfits }, look, ghosts, helps] = await Promise.all([lib("fits.mjs"), lib("look.mjs"), lib("ghost.mjs"), lib("page.mjs")]);
const server = await serve(values.site);
const [width, height] = (values.size || "0x0").split("x").map(Number);
const hand = values.host === "mac" ? mac(server, values) : values.host === "simulator" ? simulator(server, values) : await local(server, { engine: values.engine, width, height, dpr: Number(values.dpr), touch: values.touch });
const page = new Page(server, hand); hand.page = page;
const lines = []; const began = Date.now();
const say = (text) => { const line = `${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${text}`; lines.push(line); console.log(line); appendFileSync(`${out}/report.txt`, `${line}\n`); };
let failures = 0, count = 0;
/** One thing asked: what goes wrong is told, and the walk goes on. */
const step = async (name, work, patience = 90000) => {
  const start = Date.now(); let timer;
  try {
    const said = await Promise.race([work(), new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`nothing after ${patience} ms`)), patience); })]);
    say(`ok    ${name}${said === undefined ? "" : `: ${typeof said === "string" ? said : JSON.stringify(said)}`} (${Math.round((Date.now() - start) / 100) / 10} s)`);
    return true;
  } catch (error) { failures += 1; say(`WRONG ${name}: ${String(error.message ?? error).replace(/\s+/g, " ").slice(0, 2400)}`); return false; } finally { clearTimeout(timer); }
};
const shot = async (name) => { const file = `${out}/${String((count += 1)).padStart(3, "0")}-${name}.png`; for (let i = 0; ; i += 1) try { await hand.shot(file); return; } catch (error) { if (i > 1) { say(`no picture of ${name}: ${error.message}`); return; } await sleep(500); } };
/** Nothing is on its way any more but what never ends. */
const rest = async (ms = 700) => { await helps.settled(page).catch(() => {}); await sleep(ms); };
const to = (top) => page.evaluate((top) => new Promise((done) => { window.scrollTo({ top, behavior: "instant" }); requestAnimationFrame(() => requestAnimationFrame(() => done(Math.round(window.scrollY)))); }), top);
const errors = async (where) => { const told = await page.evaluate(() => window.__probe.told.splice(0)); if (told.length || server.missing.length) { say(`TOLD  ${where}: ${told.join(" || ")} ${server.missing.length ? `missing ${server.missing.splice(0).join(" ")}` : ""}`); failures += 1; } };
/** Every picture there and as sharp as it is shown, and every face the page has. */
const pictures = () => page.evaluate(async () => {
  const told = [];
  for (const image of document.images) {
    const box = image.getBoundingClientRect();
    if (box.width < 2 || !image.checkVisibility({ visibilityProperty: true })) continue;
    const name = (image.currentSrc || image.src).split("/").slice(-1)[0];
    if (!image.complete || !image.naturalWidth) { told.push(`${name} is not there (${image.loading})`); continue; }
    if (/\.svg/.test(name)) continue;
    const real = new Image(); real.src = image.currentSrc; await real.decode().catch(() => told.push(`${name} does not decode`));
    // A picture is shown as large as its box, or larger where it covers it.
    const fit = getComputedStyle(image).objectFit; const shape = real.naturalWidth / real.naturalHeight;
    const shown = fit === "cover" ? Math.max(box.width, box.height * shape) : box.width;
    const need = shown * window.devicePixelRatio;
    if (real.naturalWidth < need * 0.98) told.push(`${name} is ${real.naturalWidth}px for ${Math.round(need)}`);
  }
  return told;
});
const faces = () => page.evaluate(async () => {
  await document.fonts.ready;
  const span = document.createElement("span"); span.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font-size:100px;letter-spacing:0;font-synthesis:none"; span.textContent = "Many agents. One window. Handgloves";
  document.body.append(span); const wide = {};
  for (const family of ["\"Timeless Sans\"", "sans-serif"]) for (const weight of [400, 500, 650]) { span.style.fontFamily = family; span.style.fontWeight = weight; wide[`${family} ${weight}`] = Math.round(span.getBoundingClientRect().width * 10) / 10; }
  span.remove();
  const body = getComputedStyle(document.body), title = document.querySelector("h1") ?? document.querySelector("h2");
  return { loaded: [...document.fonts].filter((one) => one.status === "loaded").map((one) => `${one.family} ${one.weight}`), wide, body: `${body.fontWeight} ${body.fontSize} ${body.fontFamily.slice(0, 20)}`, title: title && `${getComputedStyle(title).fontWeight} ${getComputedStyle(title).fontSize}`, still: matchMedia("(prefers-reduced-motion: reduce)").matches, agent: navigator.userAgent, dpr: window.devicePixelRatio, screen: [screen.width, screen.height] };
});
const travel = async () => { const { height: high } = page.size; for (let top = 0; top < (await page.evaluate(() => document.documentElement.scrollHeight)); top += high / 2) { await to(top); await sleep(70); } await to(0); await sleep(250); };
const PAGES = ["/download", "/changelog", "/plus", "/plus/done", "/third-party-notices", "/404", "/terms", "/privacy", "/remote", "/admin"];

await step("opens", async () => { await hand.open("/404"); await page.ready(); }, 150000);
if (values.host === "simulator" && values.turn) await step("lies down", async () => { await hand.turn(values.turn); await page.measure(); if (page.size.width < page.size.height) throw new Error(`still upright: ${JSON.stringify(page.size)}`); return page.size; });
if (values.host === "mac" && values.size) await step("takes its size", async () => { const said = await hand.size(width, height); await page.measure(); return `${said} page ${JSON.stringify(page.size)}`; });
if (values.host === "local" || (values.host === "mac") || (hand.finger && !values.turn)) await step("finds the page under the hand", () => hand.calibrate());
if (parts.includes("opening")) {
  await step("goes home", async () => { const came = server.hello(); await server.ask("() => { setTimeout(() => location.assign('/'), 30); }"); await came; });
  // Straight away, while it plays.
  for (let i = 0; i < 6; i += 1) { await shot(`opening-${i}`); await sleep(values.host === "simulator" ? 0 : 160); }
  await step("is ready", () => page.ready()); await rest(1500); await shot("opening-rest"); await errors("the opening");
} else await step("goes home", () => page.goto("/"));
await step("its type", faces);
await step("travels", travel, 120000);
await rest();
await step("its pictures", async () => { const told = await pictures(); if (told.length) throw new Error(told.join("; ")); });
if (parts.includes("strip")) {
  await hand.move(4, 300).catch(() => {});
  const { height: high } = await page.measure(); const step_ = Math.round(high * Number(values.step));
  const all = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let top = 0; top < all - high * 0.3; top += step_) { const at = await to(top); await rest(900); await shot(`home-${at}`); }
  await errors("the home page, scrolled through");
}
if (parts.includes("look")) {
  await step("nothing out of place at home", async () => { const told = await misfits(page); if (told.length) throw new Error(told.join(" | ")); }, 180000);
  await to(0);
  for (const [name, work] of Object.entries({ "its fields of blue": () => look.fieldsBlue(page), "nothing is big": () => look.nothingBig(page), "its type holds": () => look.typeHolds(page), "its faces": () => look.facesFetched(page, "home"), "its cards are level": () => (page.size.width >= 1000 ? look.cardsLevel(page) : undefined), "its lines hold": () => look.linesHold(page), "its end is whole": () => (page.size.height >= 800 ? look.closeWhole(page) : undefined), "hidden controls draw nothing": () => look.hiddenUndrawn(page), "ghosts stand in plain boxes": () => look.ghostsBoxed(page) })) await step(name, async () => { await work(); });
  await step("its last window", async () => { await helps.settled(page); await sleep(2500); await shot("home-end"); });
  await errors("the look");
}
if (parts.includes("press")) {
  const summary = page.locator(".faq-item summary");
  await step("a question opened", async () => { await summary.nth(1).click(); await sleep(1400); await shot("question-open"); if (!(await page.evaluate(() => document.querySelectorAll(".faq-item")[1].open))) throw new Error("it did not open"); });
  await step("another question", async () => { await summary.nth(4).click(); await sleep(1400); await shot("question-other"); });
  await step("an agent chosen", async () => { await helps.bring(page, "#agents"); await sleep(900); await page.locator(".name").nth(3).click(); await sleep(300); await shot("agent-turning"); await sleep(1200); await shot("agent-chosen"); return page.evaluate(() => document.querySelector(".name input:checked")?.value); });
  await step("a story's chapter chosen", async () => { await helps.bring(page, "#factory"); await sleep(900); const chapters = page.locator("#factory .chapter"); const all = await chapters.count(); await chapters.nth(Math.min(2, all - 1)).click(); await sleep(400); await shot("chapter-turning"); await sleep(1600); await shot("chapter-chosen"); return `${all} chapters`; });
  await step("a picture of the film chosen", async () => { await helps.bring(page, ".film"); await sleep(2200); await shot("film"); });
  await step("the menu", async () => { await to(0); await sleep(500); if (page.size.width < 760) await page.locator(".site-nav summary:visible").last().click(); else await page.locator(".site-nav summary:visible").first().click(); await sleep(900); await shot("menu"); return page.evaluate(() => [...document.querySelectorAll(".site-nav details")].map((one) => `${one.className} ${one.open}`).join(", ")); });
  await step("the menu closed", async () => { await page.evaluate(() => { for (const one of document.querySelectorAll(".site-nav details")) one.open = false; }); await sleep(400); });
  await errors("the presses");
}
if (parts.includes("scroll") && (values.host !== "simulator" || hand.finger)) {
  await step("scrolled by hand", async () => {
    await to(0); await sleep(500); const places = [];
    for (let i = 0; i < 9; i += 1) { await hand.wheel(page.size.height * 0.62); places.push(await page.evaluate(() => Math.round(window.scrollY))); await shot(`hand-${i}`); }
    await hand.wheel(-page.size.height * 0.4); await shot("hand-back");
    const now = await page.measure(); return `${places.join(" ")}, the window is ${now.width} by ${now.height} now`;
  }, 150000);
  await errors("the scroll");
}
if (parts.includes("ghost")) {
  await step("home again", () => page.goto("/")); await rest(1500);
  await step("the opening's ghost visits", () => ghosts.heroVisits(page), 120000);
  // As the site's own suite asks them: with a pointer, in a window for a desk.
  if (!hand.finger && page.size.width >= 1000) {
    await step("the ghost follows", () => ghosts.ghostFollows(page), 120000);
    await step("the questions' ghost reads", () => ghosts.questionsRead(page), 120000);
    await step("the crowd lives", () => ghosts.crowdLives(page), 150000);
  }
  for (const heading of ["#agents h2", "#handoff h2", "#factory h2", "#remote h2", "#trust h2", "#faq h2"]) await step(`${heading} is clear`, () => ghosts.headingClear(page, heading));
  await step("its pops", async () => { await to(0); for (let i = 0; i < 12; i += 1) { await shot(`ghost-${i}`); await sleep(250); } });
  await errors("the ghost");
}
if (parts.includes("still")) {
  await step("motion is not welcome", async () => { await page.goto("/"); if (!(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches))) throw new Error("the browser does not say so"); });
  await rest(1200); const html = await page.evaluate(() => fetch("/").then((answer) => answer.text()));
  await step("the ghosts rest", () => ghosts.ghostsRest(page, html), 120000);
  const { height: high } = page.size; const all = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let top = 0; top < all - high * 0.3; top += Math.round(high * 0.9)) { const at = await to(top); await sleep(350); await shot(`still-${at}`); }
  await errors("without motion");
}
if (parts.includes("pages")) for (const path of PAGES) {
  const name = path.slice(1).replaceAll("/", "-");
  await step(`${path} opens`, () => page.goto(path)); await rest(900); await shot(`${name}-top`);
  await step(`${path}: nothing out of place`, async () => { const told = await misfits(page); if (told.length) throw new Error(told.join(" | ")); }, 180000);
  await step(`${path}: pictures`, async () => { const told = await pictures(); if (told.length) throw new Error(told.join("; ")); });
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })); await rest(1500); await shot(`${name}-end`); await errors(path);
}
if (parts.includes("film")) {
  // The film of the home page, filmed off the simulator's own screen: as it is, and between with what it did before
  // 25 December: the pictures a take begins with decoded as it is put in, in the frame that draws the one before it.
  const { spawn } = await import("node:child_process");
  // What the world leaves unpainted shows the frame's own ground: magenta here, so nothing can be taken for it.
  // Which of the two plays is seen in the film itself: the page's bar is green in the old way.
  const bare = " .film-frame { background: #ff00ff !important }";
  const sheet = { was: bare + " .site-nav { background: #00d000 !important }", now: bare };
  const turned = ({ was, css }) => {
    const sheet = new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets = [sheet];
    window.__was?.disconnect(); window.__was = null;
    if (was) {
      window.__was = new MutationObserver((records) => { for (const { addedNodes } of records) for (const node of addedNodes) if (node.matches?.(".film-take")) for (const picture of node.querySelectorAll('[data-from="-1"] img, [data-from="0"] img')) picture.decode().catch(() => {}); });
      window.__was.observe(document.querySelector(".film-world"), { childList: true });
    }
    // How long the page itself stood still, and where in the film.
    window.__held = []; const mine = (window.__turn = {}); let last = performance.now();
    const look = (now) => { if (window.__turn !== mine) return; if (now - last > 50) { const { chapter, moment } = document.querySelector(".film-frame").dataset; window.__held.push([Math.round(now - last), chapter + " " + moment]); } last = now; requestAnimationFrame(look); };
    requestAnimationFrame(look);
  };
  await step("home for the film", () => page.goto("/")); await rest(800);
  await step("the film in the middle", async () => { await helps.bring(page, ".film-frame"); await sleep(1500); return page.evaluate(() => { const box = document.querySelector(".film-frame").getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height, dpr: devicePixelRatio, inner: [innerWidth, innerHeight], callout: CSS.supports("-webkit-touch-callout: none"), agent: navigator.userAgent }; }); });
  await shot("film-place");
  for (const [turn, kind] of (process.env.FILM_TURNS || "now,was,now,was,now").split(",").map((kind, i) => [String(i + 1), kind])) await step(`the film ${turn} ${kind}`, async () => {
    await page.evaluate(turned, { was: kind === "was", css: sheet[kind] });
    await sleep(1500);
    const file = `${out}/film-${turn}-${kind}.mp4`;
    const camera = spawn("xcrun", ["simctl", "io", values.udid, "recordVideo", "--codec=h264", "--force", file], { stdio: ["ignore", "pipe", "pipe"] });
    let said = ""; camera.stderr.on("data", (d) => { said += d; }); camera.stdout.on("data", (d) => { said += d; });
    for (let i = 0; i < 60 && !/started/i.test(said); i += 1) await sleep(250);
    const seen = []; const start = Date.now();
    try {
    await page.evaluate(() => document.querySelector('.film input[value="window"]').click());
    // Until it has come round to its first chapter again.
    while (Date.now() - start < 130000) { const at = await page.evaluate(() => { const { chapter, moment } = document.querySelector(".film-frame").dataset; return `${chapter} ${moment}`; }); if (seen.at(-1) !== at) seen.push(at); if (seen.length > 20 && at.startsWith("window")) break; await sleep(400); }
    } finally { camera.kill("SIGINT"); await new Promise((done) => { camera.on("exit", done); setTimeout(done, 20000); }); }
    const { exit, ...far } = await page.evaluate(() => { const hand = document.querySelector(".film-hand > span"), frame = document.querySelector(".film-frame").getBoundingClientRect(), at = hand.getBoundingClientRect(), svg = hand.querySelector("svg").getBoundingClientRect(); return { hand: [at.x, at.y].map(Math.round), svg: [svg.x, svg.y, svg.width].map(Math.round), frame: [frame.x, frame.y, frame.width, frame.height].map(Math.round), zoom: getComputedStyle(document.querySelector(".film-world")).zoom }; });
    const held = await page.evaluate(() => { const all = window.__held.splice(0); return { times: all.length, all: all.reduce((sum, [ms]) => sum + ms, 0), begins: all.filter(([, at]) => at.endsWith(" 0")).map(([ms, at]) => at + " " + ms).join(", "), longest: all.sort((a, b) => b[0] - a[0]).slice(0, 8).map(([ms, at]) => ms + " " + at).join(", ") }; });
    return `${Math.round((Date.now() - start) / 1000)} s, ${seen.length} moments, ${JSON.stringify(far)}, stood still ${JSON.stringify(held)}`;
  }, 300000);
  await errors("the film");
}
if (page.late) say(`late: ${page.late}`);
say(`${failures} things to look at, ${count} pictures`);
await server.close(); await hand.close?.();
process.exit(0);
