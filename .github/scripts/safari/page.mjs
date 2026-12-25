// As much of Playwright's page as the website's own checks use, over a page that is asked through serve.mjs and a hand
// that is told through a host (hosts.mjs). A finger presses on a phone, a pointer on a computer.
const FIND = `(steps) => { let all = [document]; for (const step of steps) {
  if (step.css !== undefined) { const seen = step.css.includes(":visible"); const css = step.css.replaceAll(":visible", "");
    all = [...new Set(all.flatMap((one) => [...one.querySelectorAll(css)]))]; if (seen) all = all.filter((one) => one.checkVisibility({ visibilityProperty: true })); }
  if (step.text !== undefined) all = all.filter((one) => one.textContent.includes(step.text));
  if (step.nth !== undefined) all = all.slice(step.nth, step.nth === -1 ? undefined : step.nth + 1);
} return all; }`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
class Locator {
  constructor(page, steps) { this.of = page; this.steps = steps; }
  page() { return this.of; }
  add(step) { return new Locator(this.of, [...this.steps, step]); }
  locator(css) { return this.add({ css }); }
  nth(nth) { return this.add({ nth }); }
  first() { return this.nth(0); }
  last() { return this.nth(-1); }
  filter({ hasText }) { return this.add({ text: hasText }); }
  evaluateAll(work, argument) { return this.of.evaluate(`({ steps, argument }) => (${work})((${FIND})(steps), argument)`, { steps: this.steps, argument }); }
  async evaluate(work, argument) { await this.waitFor({ state: "attached" }); return this.of.evaluate(`({ steps, argument }) => (${work})((${FIND})(steps)[0], argument)`, { steps: this.steps, argument }); }
  count() { return this.evaluateAll((all) => all.length); }
  async all() { return Array.from({ length: await this.count() }, (_, i) => this.nth(i)); }
  getAttribute(name) { return this.evaluate((el, name) => el.getAttribute(name), name); }
  textContent() { return this.evaluate((el) => el.textContent); }
  allTextContents() { return this.evaluateAll((all) => all.map((el) => el.textContent)); }
  isVisible() { return this.evaluateAll((all) => Boolean(all[0]?.checkVisibility({ visibilityProperty: true }))); }
  boundingBox() { return this.evaluate((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; }); }
  async waitFor({ state = "visible", timeout = 10000 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const is = await this.evaluateAll((all) => [all.length, Boolean(all[0]?.checkVisibility({ visibilityProperty: true }))]);
      if (state === "attached" ? is[0] > 0 : state === "hidden" ? !is[1] : is[1]) return;
      if (Date.now() > end) throw new Error(`${JSON.stringify(this.steps)} is not ${state} after ${timeout} ms`);
      await sleep(60);
    }
  }
  scrollIntoViewIfNeeded() { return this.evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); if (top < 0 || bottom > window.innerHeight) el.scrollIntoView({ block: "center", behavior: "instant" }); }); }
  /** Its middle, once it stands still in the window. */
  async place() {
    await this.waitFor();
    return this.evaluate(async (el) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const box = () => el.getBoundingClientRect();
      if (box().top < 60 || box().bottom > window.innerHeight - 4) { el.scrollIntoView({ block: "center", behavior: "instant" }); await frame(); await frame(); }
      for (let i = 0; i < 90; i += 1) { const was = box(); await frame(); await frame(); const is = box(); if (Math.abs(was.top - is.top) < 0.5 && Math.abs(was.left - is.left) < 0.5) break; }
      const { left, top, width, height } = box();
      return [left + width / 2, top + height / 2];
    });
  }
  async click() { const [x, y] = await this.place(); await this.of.hand.press(x, y); }
  tap() { return this.click(); }
  async hover() { const [x, y] = await this.place(); await this.of.hand.move(x, y); }
  async focus() { await this.evaluate((el) => el.focus()); }
  async press(key) { await this.focus(); await this.of.hand.key(key); }
}
export class Page {
  constructor(server, hand) {
    this.server = server; this.hand = hand; this.size = { width: 0, height: 0 };
    this.mouse = { move: (x, y) => hand.move(x, y), click: (x, y) => hand.press(x, y), wheel: (_, dy) => hand.wheel(dy), down: () => hand.down?.(), up: () => hand.up?.() };
    this.touchscreen = { tap: (x, y) => hand.press(x, y) };
    this.keyboard = { press: (key) => hand.key(key) };
  }
  evaluate(work, argument) { return this.server.ask(String(work), argument); }
  waitForTimeout(ms) { return sleep(ms); }
  viewportSize() { return this.size; }
  locator(css) { return new Locator(this, [{ css }]); }
  async waitForFunction(work, argument, { timeout = 15000 } = {}) { const end = Date.now() + timeout; while (!(await this.evaluate(work, argument))) { if (Date.now() > end) throw new Error(`not so after ${timeout} ms: ${String(work).slice(0, 140)}`); await sleep(60); } }
  async measure() { const [width, height] = await this.evaluate(() => [window.innerWidth, window.innerHeight]); this.size = { width, height }; return this.size; }
  /** Goes there the way a link does, and waits until the page has come to itself. */
  async goto(path) {
    const came = this.server.hello();
    await this.server.ask("(path) => { setTimeout(() => location.assign(path), 30); }", path);
    await came; await this.ready();
  }
  async ready() {
    await this.waitForFunction(() => document.readyState === "complete" && (document.documentElement.hasAttribute("data-ready") || !document.querySelector("main")), undefined, { timeout: 25000 }).catch((error) => { this.late = `${error.message}`; });
    await this.evaluate(() => document.fonts.ready.then(() => true));
    await this.measure();
  }
}
