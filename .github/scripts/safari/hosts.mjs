// Who opens the page, presses, turns the wheel or draws a finger over it, and photographs it: Safari on this Mac,
// Safari in an iPhone simulator, or, to try a walk without either, a browser of Playwright's.
import { execFile, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Runs a program that may never answer. */
const run = (file, args, { seconds = 30, quiet = false } = {}) => new Promise((done, fail) => execFile(file, args, { timeout: seconds * 1000, killSignal: "SIGKILL", maxBuffer: 1 << 26 }, (error, out, err) => { if (error && !quiet) fail(new Error(`${file} ${args.slice(0, 4).join(" ")}: ${String(err || error.message).trim().slice(0, 300)}`)); else done(String(out).trim()); }));
const KEYS = { Enter: 36, Return: 36, Escape: 53, Tab: 48, Space: 49, " ": 49, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126, Home: 115, End: 119, PageDown: 121, PageUp: 116 };

export function mac(server, { tools }) {
  const tool = (name, ...args) => run(`${tools}/${name}`, args.map(String), { seconds: 20 });
  let pid = 0, edge = [0, 0];
  const at = (x, y) => [Math.round(x + edge[0]), Math.round(y + edge[1])];
  const hand = {
    kind: "mac",
    async open(path) {
      const came = server.hello();
      await run("open", ["-a", "Safari", `http://127.0.0.1:${server.port}${path}`]);
      await came; pid = Number((await run("pgrep", ["-x", "Safari"])).split("\n")[0]);
      await tool("press", pid, "front"); await sleep(600);
    },
    async size(width, height) { const said = await tool("press", pid, "size", width, height); await sleep(900); return said; },
    /** Where the page begins inside the window: the pointer is moved, and the page says where it saw it. */
    async calibrate() {
      const [, , , w, h] = (await tool("press", pid, "window")).split(" ").map(Number);
      const from = [Math.round(w / 2), Math.round(h / 2)];
      await server.ask("() => { window.__at = null; addEventListener('pointermove', (event) => { window.__at = [event.clientX, event.clientY]; }, { capture: true }); }");
      for (let i = 0; i < 8; i += 1) { await tool("press", pid, "move", from[0] + i, from[1] + i); await sleep(150); const seen = await server.ask("() => window.__at"); if (seen) { edge = [from[0] + i - seen[0], from[1] + i - seen[1]]; return edge; } }
      throw new Error("the page never saw the pointer");
    },
    move: async (x, y) => { await tool("press", pid, "move", ...at(x, y)); await sleep(120); },
    press: async (x, y) => { await tool("press", pid, "click", ...at(x, y)); await sleep(120); },
    key: async (key) => { await tool("press", pid, "key", KEYS[key]); await sleep(120); },
    wheel: async (dy) => { const { width, height } = hand.page.size; await tool("wheel", pid, ...at(width / 2, height / 2), dy > 0 ? -4 : 4, Math.max(1, Math.round(Math.abs(dy) / 40))); },
    async shot(file) { const [number] = (await tool("press", pid, "window")).split(" "); await run("screencapture", ["-x", "-o", "-l", number, file], { seconds: 20 }); },
    burst: (prefix, count, gap, x, y) => tool("burst", pid, prefix, count, gap, "click", ...at(x, y)),
    get pid() { return pid; },
  };
  return hand;
}

export function simulator(server, { udid, axe, tools }) {
  const simctl = (...args) => run("xcrun", ["simctl", ...args], { seconds: 60 });
  const touch = (...args) => run(axe, [...args.map(String), "--udid", udid], { seconds: 60 });
  let edge = [0, 0], screen = [0, 0];
  const hand = {
    kind: "simulator", finger: Boolean(axe),
    async open(path) { const came = server.hello(120000); await simctl("openurl", udid, `http://127.0.0.1:${server.port}${path}`); await came; await sleep(1500); },
    /** Where the page begins on the screen: a finger lands on it, and the page says where it felt it. */
    async calibrate() {
      screen = await server.ask("() => [screen.width, screen.height]");
      await server.ask("() => { window.__at = null; addEventListener('pointerdown', (event) => { window.__at = [event.clientX, event.clientY]; event.preventDefault(); }, { capture: true, once: false }); }");
      for (const y of [0.5, 0.42, 0.6]) { await touch("tap", "-x", 6, "-y", Math.round(screen[1] * y), "--tap-style", "physical"); await sleep(500); const seen = await server.ask("() => window.__at"); if (seen) { edge = [6 - seen[0], Math.round(screen[1] * y) - seen[1]]; return edge; } }
      throw new Error("the page never felt the finger");
    },
    move: async () => {},
    press: async (x, y) => { await touch("tap", "-x", Math.round(x + edge[0]), "-y", Math.round(y + edge[1]), "--tap-style", "physical"); await sleep(150); },
    key: async () => { throw new Error("a phone has no keys"); },
    /** A finger drawn up the screen by so many points goes down the page. */
    wheel: async (dy) => { const x = Math.round(screen[0] * 0.5), from = Math.round(screen[1] * (dy > 0 ? 0.72 : 0.3)); await touch("swipe", "--start-x", x, "--start-y", from, "--end-x", x, "--end-y", Math.round(from - Math.sign(dy) * Math.min(Math.abs(dy), screen[1] * 0.5)), "--duration", "0.35"); await sleep(900); },
    shot: (file) => simctl("io", udid, "screenshot", "--type=png", file),
    async turn(key) { const pid = (await run("pgrep", ["-x", "Simulator"], { quiet: true })).split("\n")[0]; if (!pid) throw new Error("no Simulator.app"); await run(`${tools}/press`, [pid, "front"]); await sleep(500); await run(`${tools}/press`, [pid, "key", String(key), "cmd"]); await sleep(2500); },
  };
  return hand;
}

/** A browser of Playwright's, to try the walk and to have the same places beside the real ones. */
export async function local(server, { engine, width, height, dpr, touch }) {
  const { default: all } = await import(process.env.PW_MODULE);
  const browser = await all[engine].launch();
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, ...(engine === "firefox" ? {} : { isMobile: touch }), hasTouch: touch, reducedMotion: process.env.REDUCED ? "reduce" : "no-preference" });
  const page = await context.newPage();
  return {
    kind: "local", finger: touch,
    async open(path) { const came = server.hello(); await page.goto(`http://127.0.0.1:${server.port}${path}`, { waitUntil: "commit" }); await came; },
    size: (w, h) => page.setViewportSize({ width: w, height: h }),
    calibrate: async () => [0, 0],
    move: (x, y) => page.mouse.move(x, y),
    press: (x, y) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)),
    key: (key) => page.keyboard.press(key),
    wheel: async (dy) => { if (engine === "webkit" && touch) await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: "instant" }), dy); else await page.mouse.wheel(0, dy); await sleep(400); },
    shot: (path) => page.screenshot({ path }).then(() => {}),
    close: () => browser.close(),
  };
}
export { run, sleep, writeFileSync, execFileSync };
