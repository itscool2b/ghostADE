/** Which browsers a check gets, without starting one: node --test scripts/engines.test.mjs */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkEngines, engineList, fitted } from "./engines.mjs";

test("a check goes through both engines, or through the ones it is given", () => {
  for (const nothing of [undefined, "", " , "])
    assert.equal(engineList(nothing), "chromium,webkit");
  assert.equal(engineList("webkit"), "webkit");
  assert.equal(engineList(" webkit , chromium "), "chromium,webkit");
  // A slip must not quietly check nothing, or half of it.
  assert.throws(() => engineList("webkid"), /CHECK_ENGINES takes chromium and webkit, not webkid/);
  assert.throws(() => engineList("chromium,firefox"), /not firefox/);
});

test("the engines come with what starts them", () => {
  for (const [name, launcher] of checkEngines()) {
    assert.equal(launcher.name(), name);
    assert.equal(typeof launcher.launch, "function");
  }
});

test("on Linux Chromium starts as it is on Windows, and on a Mac as it is", () => {
  const starts = [];
  const engine = { name: () => "chromium", launch: (options) => starts.push(options) };
  assert.equal(fitted(engine, "darwin"), engine);

  const stand = fitted(engine, "linux");
  assert.equal(stand.name(), "chromium");
  stand.launch();
  stand.launch({ headless: true, args: ["--mute-audio"] });
  const [plain, more] = starts;
  assert.ok(plain.args.includes("--font-render-hinting=none"));
  assert.match(plain.args.join(" "), /--user-agent=\S+ \(Windows NT 10\.0/);
  assert.equal(more.headless, true);
  assert.deepEqual(more.args, [...plain.args, "--mute-audio"]);
});

test("on Windows Chromium leaves its ports to the system, and keeps what Playwright turns on", async () => {
  const starts = [];
  fitted({ launch: (options) => starts.push(options) }, "win32").launch();
  const [{ args }] = starts;
  assert.equal(args.length, 1);
  const [, mine] = /^--enable-features=(.+)$/.exec(args[0]);
  assert.match(mine, /,TcpPortRandomizationWin:TcpPortRandomizationWinVersionMinimum\/1000$/);
  // Chromium takes the last list alone. A Playwright that turns on another feature belongs in it.
  const playwright = createRequire(createRequire(import.meta.url).resolve("playwright"));
  const core = join(dirname(playwright.resolve("playwright-core/package.json")), "lib");
  const own = (await readFile(join(core, "coreBundle.js"), "utf8")).matchAll(
    /"--enable-features=([^"]+)"/g,
  );
  assert.deepEqual(
    Array.from(own, ([, features]) => features),
    [mine.replace(/,TcpPort.*/, "")],
  );
});
