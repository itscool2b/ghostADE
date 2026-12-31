/** The browser checks' runner without a browser: node --test scripts/browser-checks.test.mjs */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import Audit, { settled } from "./audit.mjs";
import {
  annotation,
  CHECKS,
  choose,
  firstError,
  jobsOf,
  learned,
  runAll,
  shardOf,
  share,
  summary,
} from "./browser-checks.mjs";
import { patience } from "./patience.mjs";

const scripts = fileURLToPath(new URL(".", import.meta.url));
const tests = fileURLToPath(new URL("../../web/tests/", import.meta.url));
const seconds = JSON.parse(await readFile(join(scripts, "browser-checks.json"), "utf8"));
const jobs = jobsOf(CHECKS, seconds);
const keys = (some) => some.map((job) => job.key).sort();

/** The arguments every listed run of a script gets, as `--part 1`. */
const runsOf = (script) =>
  CHECKS.filter((one) => one.command("webkit")[0] === script).map((one) =>
    one.command("webkit").slice(1).join(" "),
  );

// Native probes drive real installed agents, which hosted machines do not have: checks for a
// person's own computer (docs/plugin-library.md).
const BY_HAND = ["check-native-mcp.mjs"];

test("every check there is runs, by itself or as part of another", async () => {
  const files = (await readdir(scripts)).filter((file) => /^check-.*\.mjs$/.test(file));
  const reached = new Set();
  const reach = async (file) => {
    if (reached.has(file)) return;
    reached.add(file);
    const source = await readFile(join(scripts, file), "utf8");
    for (const [, other] of source.matchAll(/from "\.\/(check-[^"]+\.mjs)"/g)) await reach(other);
  };
  for (const one of CHECKS) {
    const [script] = one.command("webkit");
    if (script.startsWith("scripts/")) await reach(script.slice("scripts/".length));
  }
  assert.deepEqual(
    files.filter((file) => !reached.has(file)),
    BY_HAND,
    "A check that is not in CHECKS (browser-checks.mjs) never runs",
  );
});

test("a check audits a page that stands (audit.mjs), not one that is still fading in", async () => {
  const around = [];
  for (const [folder, checks] of [
    [scripts, /^check-.*\.mjs$/],
    [tests, /\.mjs$/],
  ])
    for (const file of await readdir(folder))
      if (checks.test(file) && /@axe-core/.test(await readFile(join(folder, file), "utf8")))
        around.push(file);
  assert.deepEqual(around, []);
});

test("a page stands only in a frame that is drawn (audit.mjs)", async () => {
  // As Playwright asks: at once, and then in every frame, with the same argument.
  const asks = async (given) => {
    const said = [];
    const page = {
      waitForFunction: async (stands, asked) => {
        for (const animations of given) {
          globalThis.document = { getAnimations: () => animations };
          said.push(stands(asked));
        }
      },
    };
    try {
      await settled(page);
    } finally {
      delete globalThis.document;
    }
    return said;
  };
  const one = (playState, iterations, visible) => ({
    playState,
    effect: { getTiming: () => ({ iterations }), target: { checkVisibility: () => visible } },
  });
  const [over, comes, turns, shut] = [
    one("finished", 1, true),
    one("running", 1, true),
    one("running", Infinity, true),
    one("running", 1, false),
  ];
  assert.deepEqual(await asks([[], []]), [false, true], "between two frames it is not known");
  assert.deepEqual(await asks([[over], [comes], [comes, turns], [over]]), [
    false,
    false,
    false,
    true,
  ]);
  assert.deepEqual(await asks([[], [turns, shut]]), [false, true]);
});

test("what an audit finds has to be there on a page that has come to rest", async (t) => {
  const wrong = { violations: [{ id: "color-contrast" }] };
  const right = { violations: [] };
  const page = { waitForFunction: async () => undefined };
  for (const [looks, answer] of [
    [[right], right],
    [[wrong, right], right],
    [[wrong, wrong, right], right],
    [[wrong, wrong, wrong], wrong],
  ]) {
    const given = [...looks];
    const axe = t.mock.method(AxeBuilder.prototype, "analyze", async () => given.shift());
    assert.equal(await new Audit({ page }).analyze(), answer);
    assert.equal(axe.mock.callCount(), looks.length);
    axe.mock.restore();
  }
});

test("a check takes the page's clock in a context of its own (clock.mjs)", async () => {
  const files = (await readdir(scripts)).filter((file) => /^check-.*\.mjs$/.test(file));
  const around = [];
  for (const file of files)
    if (/\.clock\s*\.install\(/.test(await readFile(join(scripts, file), "utf8")))
      around.push(file);
  assert.deepEqual(around, []);
});

test("a check in parts runs in all of them", async () => {
  for (const file of await readdir(scripts)) {
    if (!/^check-.*\.mjs$/.test(file)) continue;
    const source = await readFile(join(scripts, file), "utf8");
    const parts = /!\[(.+?)\]\.includes\(values\.part\)/.exec(source)?.[1].match(/\w+/g);
    if (!parts) {
      assert.ok(!/\bpart: \{ type: "string" \}/.test(source), `${file}: which parts are there?`);
      continue;
    }
    assert.deepEqual(
      runsOf(`scripts/${file}`),
      parts.map((part) => `--part ${part}`),
    );
  }
  // The layout in every size it is looked at, and in both appearances.
  const layouts = runsOf("scripts/check-layout.mjs");
  for (const theme of ["light", "dark"])
    for (const size of ["1440x900", "960x640"])
      assert.ok(layouts.some((args) => args.includes(`--themes ${theme} --sizes ${size} `)));
  // Both halves of the site's checks, in each of its engines.
  const source = await readFile(join(tests, "browser.mjs"), "utf8");
  const halves = /^const HALVES = \{([\s\S]+?)^\};$/m.exec(source)[1].match(/^\s*(\w+)(?=:)/gm);
  assert.deepEqual(
    runsOf("tests/browser.mjs"),
    halves.map((half) => `webkit ${half.trim()}`),
  );
  const engines = /^const ENGINES = \{(.+)\};$/m.exec(source)[1].match(/\w+/g);
  assert.deepEqual(CHECKS.find((one) => one.id === "site-looks").engines, engines);
});

test("each name stands for one check, and names it without its engine too", () => {
  assert.equal(new Set(jobs.map((job) => job.key)).size, jobs.length);
  assert.deepEqual(keys(choose(jobs, { names: ["tour"] })), ["tour:chromium", "tour:webkit"]);
  assert.deepEqual(keys(choose(jobs, { names: ["settings-1:webkit", "tour:webkit"] })), [
    "settings-1:webkit",
    "tour:webkit",
  ]);
  assert.equal(choose(jobs, { names: ["layout-*"] }).length, 8);
  assert.deepEqual(keys(choose(jobs, { names: ["layout-dark-*:webkit"], engines: ["webkit"] })), [
    "layout-dark-1440x900:webkit",
    "layout-dark-960x640:webkit",
  ]);
  assert.equal(choose(jobs, { names: ["tour", "tour:webkit"] }).length, 2);
  assert.throws(() => choose(jobs, { names: ["toor"] }), /There is no browser check toor/);
  assert.throws(() => choose(jobs, { engines: ["opera"] }), /There is no engine opera/);
  assert.throws(() => choose(jobs, { on: "windows" }), /--on is linux or mac/);
});

test("the full run gives each check to one system, and WebKit's own alone to the Macs", () => {
  const macs = choose(jobs, { on: "mac" });
  const linux = choose(jobs, { on: "linux" });
  assert.deepEqual(keys([...macs, ...linux]), keys(jobs));
  assert.ok(macs.length > 0 && macs.every((job) => job.engine === "webkit"));
});

test("the machines share every check between them, once, and end at about the same time", () => {
  for (const [on, counts] of [
    ["linux", [1, 3, 8]],
    ["mac", [1, 2, 3]],
  ]) {
    const all = choose(jobs, { on });
    for (const machines of counts) {
      const shares = share(all, machines);
      assert.deepEqual(keys(shares.flatMap((one) => one.jobs)), keys(all));
      for (const one of shares)
        assert.deepEqual([...new Set(one.jobs.map((job) => job.engine))], one.engines);
      const times = shares.map((one) => one.seconds);
      const longest = Math.max(...all.map((job) => job.seconds));
      assert.ok(
        Math.max(...times) - Math.min(...times) <= Math.max(longest, 60),
        `${machines} machines on ${on}: ${times}`,
      );
    }
  }
  // Every machine works the same shares out for itself.
  assert.deepEqual(
    share([...jobs].reverse(), 8).map((one) => keys(one.jobs)),
    share(jobs, 8).map((one) => keys(one.jobs)),
  );
});

test("long layout walks use separate machines when they can finish just as soon", () => {
  const layout = choose(jobs, { names: ["layout-*"] });
  for (const machine of share(layout, layout.length)) assert.equal(machine.jobs.length, 1);
});

test("a machine keeps to the engines it has where that costs nothing", () => {
  const of = (key, seconds) => ({ key, engine: key.split(":")[1], seconds });
  const shares = share(
    [of("a:chromium", 100), of("b:webkit", 100), of("c:chromium", 50), of("d:webkit", 50)],
    2,
  );
  assert.deepEqual(
    shares.map((one) => one.engines),
    [["chromium"], ["webkit"]],
  );
});

test("a shard is a machine and how many there are", () => {
  assert.deepEqual(shardOf("3/8"), [3, 8]);
  for (const wrong of ["0/8", "9/8", "3", "3/", "a/b", "3/8/1"])
    assert.throws(() => shardOf(wrong), /--shard is a machine and how many/);
});

test("the seconds are of checks there are", () => {
  const known = new Set(jobs.map((job) => job.key));
  assert.deepEqual(
    Object.keys(seconds).filter((key) => !known.has(key)),
    [],
  );
});

test("the first error is told on one line, with what an assertion compares", () => {
  const log = [
    "webkit: the library passed",
    "node:internal/modules/run_main:107",
    "    triggerUncaughtException(",
    "",
    "AssertionError [ERR_ASSERTION]: a step opens and its line moves",
    "",
    "11 !== 1",
    "",
    "    at small (file:///work/remote-ui.mjs:700:10)",
    "Error: another one, later",
  ].join("\n");
  assert.equal(
    firstError(log),
    "AssertionError [ERR_ASSERTION]: a step opens and its line moves 11 !== 1",
  );
  assert.equal(
    firstError(`${String.fromCharCode(27)}[31mTimeoutError: page.goto: Timeout 30000ms exceeded.`),
    "TimeoutError: page.goto: Timeout 30000ms exceeded.",
  );
  assert.equal(
    firstError(
      [
        "chromium: panes come in from their edge, and the chat makes room for them",
        "node:internal/modules/run_main:107",
        "",
        "locator.click: Timeout 12000ms exceeded.",
        "Call log:",
        "  - waiting for getByRole('button', { name: 'Get started' })",
        "",
        "    at barsMoveNothing (C:\\work\\check-panes.mjs:371:62) {",
        "  name: 'TimeoutError'",
        "}",
        "",
        "Node.js v24.15.0",
      ].join("\n"),
    ),
    "locator.click: Timeout 12000ms exceeded. Call log: - waiting for getByRole('button', { name: 'Get started' })",
  );
  assert.equal(firstError("one\n2 part(s) of the tour failed\n\n"), "2 part(s) of the tour failed");
  assert.equal(firstError(""), "It said nothing.");
});

test("what GitHub shows on the run's page keeps to its own line and field", () => {
  assert.equal(
    annotation("error", "tour:webkit, twice", "100% off\nand more"),
    "::error title=tour%3Awebkit%2C twice::100%25 off%0Aand more",
  );
});

test("a check's log names a file of its page that never came, and none that was given up", (t) => {
  const said = [];
  t.mock.method(console, "log", (line) => said.push(line));
  const page = Object.assign(new EventEmitter(), {
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
  });
  patience(page);
  const fails = (url, errorText) =>
    page.emit("requestfailed", { url: () => url, failure: () => errorText && { errorText } });
  const module = "http://127.0.0.1:1450/src/App.tsx";
  fails(module, "net::ERR_ABORTED");
  fails(module, "Load request cancelled");
  fails(module, "NS_BINDING_ABORTED");
  fails("https://onghost.dev/legal.json", "net::ERR_FAILED");
  fails("https://onghost.dev/legal.json", "net::ERR_NAME_NOT_RESOLVED");
  assert.deepEqual(said, []);
  fails(module, "net::ERR_NO_BUFFER_SPACE");
  fails(module);
  assert.deepEqual(said, [
    `Error: ${module} never came: net::ERR_NO_BUFFER_SPACE`,
    `Error: ${module} never came: it is not said why`,
  ]);
  // It is what the runner tells of the check, before the wait that ended in vain.
  assert.equal(firstError(`${said[0]}\nlocator.click: Timeout 12000ms exceeded.`), said[0]);
});

/** A job that is a line of JavaScript. */
const line = (key, source, more = {}) => ({
  key,
  engine: "webkit",
  seconds: 1,
  cwd: scripts,
  command: () => ["-e", source],
  ...more,
});

test("a check that fails comes again after the others, and a second pass is told as flaky", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "browser-checks-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const once = JSON.stringify(join(folder, "once"));
  const said = [];
  const kept = [];
  const order = [];
  const results = await runAll(
    [
      line("good", "console.log(process.env.CHECK_ENGINES, process.env.CHECK_URL)"),
      line(
        "flaky",
        `const fs = require("fs"); if (!fs.existsSync(${once})) { fs.writeFileSync(${once}, ""); throw new Error("a late frame"); }`,
        { seconds: 9 },
      ),
      line("bad", 'console.log("before"); throw new Error("never right")', { seconds: 5 }),
    ],
    {
      tries: 2,
      say: (text) => said.push(text),
      lane: async (at) => ({ CHECK_URL: `http://lane-${at}` }),
      ready: async (job) => order.push(job.key),
      keep: async (job, turn, run) => kept.push([job.key, turn, run.code, run.log.trim()]),
    },
  );
  assert.deepEqual(
    Object.fromEntries(results.map((one) => [one.key, [one.result, one.tries.length]])),
    { good: ["passed", 1], flaky: ["flaky", 2], bad: ["failed", 2] },
  );
  // The longest first, and what failed only after everything had its turn.
  assert.deepEqual(order, ["flaky", "bad", "good", "flaky", "bad"]);
  assert.deepEqual(kept.find(([key]) => key === "good").slice(1), [1, 0, "webkit http://lane-0"]);
  const text = said.join("\n");
  assert.match(text, /^again flaky \d+ s$/m);
  assert.match(text, /^::warning title=flaky is flaky::Error: a late frame$/m);
  assert.match(text, /^FAIL {2}bad \d+ s \(try 2\)$/m);
  assert.match(text, /^::error title=bad::Error: never right$/m);
  // Its whole log is there to read, folded.
  assert.match(text, /::group::bad, what try 1 said\nbefore\n/);
  assert.doesNotMatch(text, /webkit http/);
  const page = summary("Browser checks", results);
  assert.match(page, /1 passed, 1 flaky, 1 failed/);
  assert.match(page, /\| flaky \| flaky \| Error: a late frame \|/);
});

test("a check that does not get what it needs has failed alone, and may be tried again", async () => {
  let built = 0;
  const results = await runAll(
    [
      line("site", "", { built: true, seconds: 9 }),
      line("unbuilt", "", { built: true, broken: true, seconds: 8 }),
      line("app", ""),
    ],
    {
      tries: 2,
      say: () => {},
      ready: async (job) => {
        if (!job.built) return;
        built += 1;
        if (job.broken || built === 1)
          throw new Error("The site could not be built.\nno such page");
      },
    },
  );
  assert.deepEqual(
    results.map(({ key, result, tries }) => [key, result, tries[0].error]),
    [
      ["site", "flaky", "Error: The site could not be built."],
      ["unbuilt", "failed", "Error: The site could not be built."],
      ["app", "passed", undefined],
    ],
  );
});

test("a check that hangs is ended, with what it started, and has failed", async () => {
  const began = Date.now();
  const hangs =
    'const { spawn } = require("child_process"); spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" }); setInterval(() => {}, 1000)';
  const [result] = await runAll([line("hangs", hangs, { seconds: -23 })], {
    say: () => {},
    least: 2,
  });
  assert.equal(result.result, "failed");
  assert.match(result.tries[0].error, /not done after .* so it was ended/);
  assert.ok(Date.now() - began < 60_000);
});

test("the table learns the middle of what passed, and forgets checks that are gone", () => {
  const run = (key, ...tries) => ({ key, on: "linux", tries });
  assert.deepEqual(
    learned({ "tour:webkit": 10, "gone:webkit": 5, "plan:webkit": 7 }, [
      run("tour:webkit", { seconds: 90 }),
      run("tour:webkit", { seconds: 70 }),
      run("tour:webkit", { seconds: 300 }),
      run("tour:chromium", { seconds: 900, code: 1, error: "late" }, { seconds: 80 }),
      // The table is in Linux's seconds, and a Mac takes three times as many.
      { ...run("chat-1:webkit", { seconds: 600 }), on: "mac" },
    ]),
    { "chat-1:webkit": 200, "plan:webkit": 7, "tour:chromium": 80, "tour:webkit": 90 },
  );
});
