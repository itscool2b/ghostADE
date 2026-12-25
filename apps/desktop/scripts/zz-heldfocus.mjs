// Every write, scroll event and frame of a chat whose change takes the keyboard and then gets End.
//   node scripts/zz-heldfocus.mjs --server <url> [--engine webkit] [--times 6] [--os macos,windows]
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";
const { values } = parseArgs({ options: { server: { type: "string" }, engine: { type: "string", default: "webkit" }, times: { type: "string", default: "5" }, os: { type: "string", default: "macos,windows" }, still: { type: "string", default: "20" } } });
const browser = await { chromium, webkit }[values.engine].launch();
const said = { lost: {}, count: {} };
for (const os of values.os.split(","))
  for (let time = 0; time < Number(values.times); time += 1) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await page.goto(`${values.server}/?preview=history-question&os=${os}`);
    await page.getByTestId("question-input").waitFor();
    await page.setViewportSize({ width: 960, height: 640 });
    await page.goto(`${values.server}/?preview=diff&os=${os}`);
    const log = page.getByTestId("transcript");
    const work = page.getByRole("button", { name: /^(Worked|Working)/ }).first();
    if (await work.count()) if ((await work.getAttribute("aria-expanded")) !== "true") await work.click();
    await page.getByTestId("tool-group").click();
    await page.getByRole("button", { name: "Show 26 more lines", exact: true }).click();
    const lines = log.locator(".chat-diff-scroll").first();
    await log.evaluate((node) => {
      const place = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      window.__log = [];
      window.__last = 0;
      Object.defineProperty(node, "scrollTop", {
        configurable: true,
        get: () => place.get.call(node),
        set: (value) => {
          const from = place.get.call(node);
          place.set.call(node, value);
          window.__log.push(`w${Math.round(value)}(${Math.round(from)}>${Math.round(place.get.call(node))})`);
        },
      });
      const to = node.scrollTo.bind(node);
      node.scrollTo = (o) => { const from = place.get.call(node); to(o); window.__log.push(`to${Math.round(o.top)}(${Math.round(from)}>${Math.round(place.get.call(node))})`); };
      node.addEventListener("scroll", (event) => { if (event.isTrusted) window.__log.push(`s${Math.round(place.get.call(node))}`); }, true);
      node.addEventListener("scrollend", () => window.__log.push(`e${Math.round(place.get.call(node))}`), true);
      window.__still = 0;
      const look = () => {
        const top = Math.round(place.get.call(node));
        window.__still = top === window.__last ? window.__still + 1 : 0;
        window.__last = top;
        window.__log.push(`|${top}`);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const rest = async () => {
      await page.evaluate(() => { window.__still = 0; });
      await page.waitForFunction((still) => window.__still >= still, Number(values.still));
      return page.evaluate(() => {
        const out = [];
        for (const part of window.__log.splice(0)) {
          const last = out.at(-1);
          if (last && last[0] === part) last[1] += 1;
          else out.push([part, 1]);
        }
        return out.map(([part, n]) => (n > 1 ? `${part}x${n}` : part)).join(" ");
      });
    };
    await rest();
    await log.press("Home");
    const home = await rest();
    await lines.focus();
    const focus = await rest();
    const held = await log.evaluate((node) => node.scrollTop);
    await page.keyboard.press("End");
    const end = await rest();
    await page.waitForTimeout(400);
    const now = await log.evaluate((node) => node.scrollTop);
    const inner = await lines.evaluate((part) => part.scrollHeight - part.clientHeight - part.scrollTop);
    said.count[os] = (said.count[os] ?? 0) + 1;
    if (held < 60 || Math.abs(now - held) > 1) said.lost[os] = (said.lost[os] ?? 0) + 1;
    console.log(`${values.engine} ${os} ${time}: held ${held}, after End ${now}, inner left ${inner}`);
    if (time < 2 || held < 60 || Math.abs(now - held) > 1) console.log(`   HOME ${home.slice(0, 700)}\n   FOCUS ${focus.slice(0, 900)}\n   END ${end.slice(0, 900)}`);
    await context.close();
  }
console.log("LOST", JSON.stringify(said));
await browser.close();
