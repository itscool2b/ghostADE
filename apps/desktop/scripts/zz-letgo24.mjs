// The chat's place after its reader has let go, many times over, with every write of it and who made it.
//   node p-letgo24.mjs <port> <engine> [turns] [slower (Chromium)] [&os=macos] [wheel|touchmove|pointerdown]
import { chromium, webkit } from "playwright";
const [port, engine = "chromium", turns = "40", slower = "1", system = "macos", types = "wheel,touchmove,pointerdown"] = process.argv.slice(2);
const os = system === "none" ? "" : `&os=${system}`;
const browser = await { chromium, webkit }[engine].launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.addInitScript(() => {
  window.addEventListener("scrollend", (event) => event.stopImmediatePropagation(), true);
});
const log = page.getByTestId("transcript");
await page.goto(`http://127.0.0.1:${port}/?preview=thinking${os}`);
await page.locator('[data-test-phase="live"]').waitFor();
if (Number(slower) > 1) {
  const session = await context.newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: Number(slower) });
}
await page.evaluate(async () => {
  const { ev } = await import("/src/lib/chat/testing.ts");
  const say = (events) => window.dispatchEvent(new CustomEvent("ghost-preview-events", { detail: events }));
  say([ev.turnEnded("next"), ev.turnStarted("written"), ev.user("written-user", "Write on."), ev.message("written-answer", "A line of it.\n\n".repeat(80))]);
  window.setInterval(() => say([ev.message("written-answer", "And one more.\n\n")]), 50);
});
await log.evaluate((node) => {
  const place = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  window.__asked = 0;
  window.__log = [];
  const who = () => (new Error().stack ?? "").split("\n").slice(2, 9).map((line) => line.trim().replace(/^at /, "").replace(/\(?http.*?\/(src|@fs|node_modules)\//, "(").replace(/\?[^:)]*/, "").slice(0, 70)).join(" < ");
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => place.get.call(node),
    set: (value) => {
      const from = place.get.call(node);
      window.__asked += 1;
      place.set.call(node, value);
      const to = place.get.call(node);
      window.__log.push({ at: performance.now(), what: `write ${Math.round(value)} (${Math.round(from)} > ${Math.round(to)})`, who: from === to ? "" : who() });
    },
  });
  const to = node.scrollTo.bind(node);
  node.scrollTo = (o) => {
    const from = place.get.call(node);
    to(o);
    window.__log.push({ at: performance.now(), what: `scrollTo ${Math.round(o.top)} (${Math.round(from)} > ${Math.round(place.get.call(node))}) of ${node.scrollHeight - node.clientHeight}`, who: who() });
  };
  node.addEventListener("scroll", (event) => window.__log.push({ at: performance.now(), what: `scroll ${event.isTrusted ? "" : "said "}${Math.round(place.get.call(node))} of ${node.scrollHeight - node.clientHeight}`, who: "" }), true);
  const look = () => {
    window.__log.push({ at: performance.now(), what: `| ${Math.round(place.get.call(node))} of ${node.scrollHeight - node.clientHeight}`, who: "" });
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});
const latest = page.getByTestId("jump-latest");
const said = {};
for (let turn = 0; turn < Number(turns); turn += 1)
  for (const type of types.split(",")) {
    for (const key of ["ArrowUp", "PageUp"]) {
      await log.press("End");
      await latest.waitFor({ state: "detached" });
      if (os.includes("macos")) await page.waitForFunction(() => window.__asked > 4);
      await page.evaluate(() => { window.__asked = 0; });
      await page.keyboard.press(key);
      await page.waitForTimeout(250);
    }
    await log.press("End");
    await latest.waitFor({ state: "detached" });
    if (os.includes("macos")) await page.waitForFunction(() => window.__asked > 4);
    await page.evaluate(() => { window.__asked = 0; });
    const { went, moved, lines } = await log.evaluate(
      (node, type) =>
        new Promise((done) => {
          requestAnimationFrame(() => {
            const Kind = { wheel: WheelEvent, pointerdown: PointerEvent }[type] ?? Event;
            const words = () => -node.querySelector('[data-row-key*="written-answer"]').getBoundingClientRect().top;
            const stood = node.scrollTop;
            const read = words();
            const t0 = performance.now();
            window.__log.push({ at: t0, what: `##### ${type}`, who: "" });
            node.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, deltaY: -1, button: 0 }));
            const last = [...node.querySelectorAll("[data-row-key]")].at(-1).firstElementChild;
            last.style.paddingBottom = `${last.clientHeight + 60}px`;
            setTimeout(() => {
              const went = node.scrollTop - stood;
              const moved = words() - read;
              last.style.paddingBottom = "";
              done({ went, moved, lines: window.__log.filter(({ at }) => at > t0 - 120 && at < t0 + 200).map(({ at, what, who }) => `${(at - t0).toFixed(1)} ${what}${who ? `   BY ${who}` : ""}`) });
            }, 200);
          });
        }),
      type,
    );
    await page.evaluate(() => { window.__log.length = 0; });
    said[type] ??= { turns: 0, went: 0, moved: 0 };
    if (Math.abs(moved) > 1) said[type].moved += 1;
    said[type].turns += 1;
    if (Math.abs(went) > 1) {
      said[type].went += 1;
      if (said[type].went <= 3 || Math.abs(moved) > 1) console.log(`${engine} ${type} ${turn}: went on by ${went}, the words by ${moved}\n   ${lines.join("\n   ")}`);
    }
  }
console.log(engine, `slower ${slower}`, os, JSON.stringify(said));
await browser.close();
