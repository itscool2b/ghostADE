/** Which browsers a check gets, without starting one: node --test scripts/engines.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { asOnWindows, checkEngines, engineList } from "./engines.mjs";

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

test("on Linux Chromium starts as it is on Windows, and elsewhere as it is", () => {
  const starts = [];
  const engine = { name: () => "chromium", launch: (options) => starts.push(options) };
  assert.equal(asOnWindows(engine, "win32"), engine);
  assert.equal(asOnWindows(engine, "darwin"), engine);

  const stand = asOnWindows(engine, "linux");
  assert.equal(stand.name(), "chromium");
  stand.launch();
  stand.launch({ headless: true, args: ["--mute-audio"] });
  const [plain, more] = starts;
  assert.ok(plain.args.includes("--font-render-hinting=none"));
  assert.match(plain.args.join(" "), /--user-agent=\S+ \(Windows NT 10\.0/);
  assert.equal(more.headless, true);
  assert.deepEqual(more.args, [...plain.args, "--mute-audio"]);
});
