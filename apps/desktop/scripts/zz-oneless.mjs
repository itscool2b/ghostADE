// Where a chat stands, frame by frame, once its reader lets go while it grows.  node p-oneless.mjs <port> <engine> [os]
import { chromium, webkit } from "playwright";
const [port, engine = "webkit", os = "macos"] = process.argv.slice(2);
const browser = await { chromium, webkit }[engine].launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto(`http://127.0.0.1:${port}/?preview=thinking&os=${os}`);
await page.locator('[data-test-phase="live"]').waitFor();
const log = page.getByTestId("transcript");
await page.evaluate(async () => {
  const { ev } = await import("/src/lib/chat/testing.ts");
  const say = (events) => window.dispatchEvent(new CustomEvent("ghost-preview-events", { detail: events }));
  say([ev.turnEnded("next"), ev.turnStarted("written"), ev.user("written-user", "Write on."), ev.message("written-answer", "A line of it.\n\n".repeat(80))]);
  window.setInterval(() => say([ev.message("written-answer", "And one more.\n\n")]), 50);
});
await log.evaluate((node) => {
  const place = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  window.__log = [];
  Object.defineProperty(node, "scrollTop", {
    get: () => place.get.call(node),
    set: (value) => {
      const from = place.get.call(node);
      place.set.call(node, value);
      window.__log.push(`w${value}(${from}>${place.get.call(node)})`);
    },
  });
  const to = node.scrollTo.bind(node);
  node.scrollTo = (o) => { const from = place.get.call(node); to(o); window.__log.push(`to${o.top}(${from}>${place.get.call(node)})`); };
  node.addEventListener("scroll", () => window.__log.push(`s${place.get.call(node)}`), true);
  const look = () => { window.__log.push(`|${place.get.call(node)}/${node.scrollHeight - node.clientHeight}`); requestAnimationFrame(look); };
  requestAnimationFrame(look);
});
const latest = page.getByTestId("jump-latest");
for (const grow of [true, false]) {
  await log.press("End");
  await latest.waitFor({ state: "detached" });
  await page.waitForTimeout(150);
  const said = await log.evaluate((node, grow) => new Promise((done) => requestAnimationFrame(() => {
    window.__log.push("GESTURE");
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
    const last = [...node.querySelectorAll("[data-row-key]")].at(-1).firstElementChild;
    if (grow) last.style.paddingBottom = `${last.clientHeight + 60}px`;
    setTimeout(() => done(window.__log.splice(0)), 250);
  })), grow);
  const at = said.indexOf("GESTURE");
  console.log(engine, grow ? "grows" : "as it is", said.slice(Math.max(0, at - 14), at + 34).join(" "));
}
await browser.close();
