/**
 * What's new over the real chat screen, with an invented record of what was seen
 * (`?preview=settled&whats-new=<case>`, src/dev/whatsNewPreview.tsx), against the changelog this
 * build carries: after an update the card opens on the changes since the version the person had,
 * with focus on Got it; a run of skipped versions is one card that lists a dozen and counts the
 * rest; a copy from before the card shows what this version added; nothing new shows nothing and
 * records this version's changes; a click beside the card leaves it, Got it and Escape close it
 * and record what was seen; the changes scroll from the keyboard; it is still under reduced motion;
 * and it is accessible in both appearances. The update that brought Ghost's look shows it, offers it
 * to a profile on another theme and gives that theme back, says so to a profile it moved, says when
 * a save fails, asks nobody who wears it already, and starts the tour.
 *
 * At every moment of the card coming in, its text is as wide as it stays and a scroll bar is there
 * only if it is there at rest. Chromium hides its bars from a check unless it is told not to.
 *
 * In the app itself, over a shell that is made up: "Take the new tour" is the introduction from its
 * first stop, also for a profile that has seen the tour and left it half way, and Settings has the
 * list of its chapters, with all of that still counted.
 *
 * Usage: node scripts/check-whats-new.mjs [--server URL] [--engines chromium,webkit]
 *        [--only card,bar,still,app]
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { chromium, webkit } from "playwright";
import { patience } from "./patience.mjs";
import { uncaught } from "./uncaught.mjs";
import { whatsNewData } from "./whats-new.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: "chromium,webkit" },
    only: { type: "string", default: "card,bar,still,app" },
  },
});
const parts = values.only.split(",");

// The card rises in and its words flip up; audit only once every finite animation ends.
const settled = (page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const given = values.server ?? process.env.CHECK_URL;
const origin = given ?? "http://127.0.0.1:1482";
const out = resolve(app, "../../target/whats-new-browser");
const changelog = whatsNewData(await readFile(resolve(app, "../../CHANGELOG.md"), "utf8"));
const known = changelog.known.length;
// What a copy from before the card is shown: this build's changes beyond what 0.16.1 listed.
const before = new Set(
  (await readFile(resolve(app, "src/lib/whatsNewBefore.ts"), "utf8"))
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .match(/\d+/g)
    .map(Number),
);
const sinceBefore = changelog.known.filter((pull) => !before.has(pull)).length;
const server = given
  ? null
  : spawn(
      process.execPath,
      [
        resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js"),
        "--host",
        "127.0.0.1",
        "--port",
        "1482",
        "--strictPort",
      ],
      { cwd: app, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
let output = "";
for (const stream of [server?.stdout, server?.stderr])
  stream?.on("data", (part) => {
    output = (output + part).slice(-8192);
  });
const calls = (page) => page.evaluate(() => document.body.dataset.whatsNewCalls ?? "");
const loaded = (page) =>
  page.waitForFunction(() => document.body.dataset.whatsNewLoaded !== undefined);
const axe = async (page, what) =>
  assert.deepEqual(
    (
      await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()
    ).violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.target),
    })),
    [],
    what,
  );

/**
 * Runs in the page before it loads: a shell for the app itself. It answers what a launch reads, for
 * a profile that came to the new look with an update, and refuses everything else.
 */
function shell({ seen, walked }) {
  localStorage.setItem("ghost.tour-walked.local", JSON.stringify(walked));
  let saved;
  const setup = async () => {
    // WebKit has no page to read a bare path against here, so the address is whole.
    const { DEFAULT_GENERAL } = await import(new URL("/src/lib/setup.ts", location.href).href);
    saved ??= {
      revision: 1,
      step: "project",
      motion: "full",
      appearance: "light",
      theme: "aura",
      text_size: "default",
      completed: true,
      first_project_id: null,
      tour_seen: seen,
      general: DEFAULT_GENERAL,
    };
    return { preferences: saved, cold_start: false, notice: null };
  };
  window.tourSeen = () => saved.tour_seen;
  const answers = {
    app_info: () => ({
      app_version: "0.30.0",
      os: "windows",
      os_version: "",
      arch: "x86_64",
      profile: { id: "local", kind: "local", display_name: "Local", created_at: 1 },
      glass: "none",
      launch: { type: "normal" },
      notices: [],
      recovery_notice: null,
      fatal: null,
      media: false,
    }),
    setup_snapshot: setup,
    setup_apply: async ({ action }) => {
      await setup();
      const tour_seen = [...new Set([...saved.tour_seen, ...(action.stops ?? [])])];
      saved = { ...saved, tour_seen, revision: saved.revision + 1 };
      return setup();
    },
    whats_new_status: () => ({
      current: "0.30.0",
      seen: { version: "0.29.2", changes: [] },
      moved_from: null,
    }),
    whats_new_seen: () => null,
    launch_cache: () => ({ chats: null, workspace: null }),
    chats_list: () => [],
    workspace_snapshot: () => ({ projects: [], chats: [] }),
    window_ready: () => null,
    look_settled: () => null,
  };
  let last = 0;
  const next = () => {
    last += 1;
    return last;
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: next,
    unregisterCallback: () => {},
    convertFileSrc: (path) => path,
    invoke: async (command, args) => {
      if (answers[command]) return answers[command](args);
      if (command.startsWith("plugin:event|")) return next();
      throw { code: "internal", message: `This shell has no ${command}.` };
    },
  };
}

/**
 * Runs in the page once the card is at rest: has it come in again, a step at a time, and answers what
 * its changes take up at rest and at each of those steps. By then its font is there as well.
 */
function comingIn() {
  const region = document.querySelector(".whats-new-scroll");
  const list = region.querySelector(".whats-new-list");
  const takes = () => ({
    bar: region.offsetWidth - region.clientWidth,
    more: region.scrollHeight - region.clientHeight,
    text: list.offsetWidth,
  });
  const rest = takes();
  const none = document.createElement("style");
  none.textContent = ".whats-new-change { animation: none !important }";
  document.head.append(none);
  // To ask for the animations is what makes the page take the rule in.
  list.getAnimations({ subtree: true });
  none.remove();
  const rows = list.getAnimations({ subtree: true });
  const steps = [];
  for (let at = 0; at <= 1500; at += 50) {
    for (const row of rows) {
      row.pause();
      row.currentTime = at;
    }
    steps.push({ at, ...takes() });
  }
  const low = getComputedStyle(list.lastElementChild).transform;
  for (const row of rows) row.currentTime = 0;
  const first = getComputedStyle(list.lastElementChild).transform;
  return { rest, steps, rows: rows.length, rises: first !== low };
}

/** No bar comes and goes as the changes rise in, and their words are as wide as they stay. */
async function bar(launcher, engine) {
  const browser = await launcher.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    for (const viewport of [
      { width: 1200, height: 760 },
      { width: 1024, height: 678 },
      { width: 960, height: 640 },
    ])
      for (const kind of ["one", "update", "moved", "skipped"]) {
        const page = await browser.newPage({ viewport });
        patience(page, 15000);
        await page.goto(`${origin}/?preview=settled&theme=light&palette=aura&whats-new=${kind}`);
        await page.locator(".whats-new-panel").waitFor();
        await settled(page);
        const { rest, steps, rows, rises } = await page.evaluate(comingIn);
        const what = `${engine} ${viewport.width}x${viewport.height} ${kind}`;
        assert.ok(rows > 0 && rises, `${what}: its changes rise in`);
        assert.deepEqual(
          steps.filter(
            ({ bar, more, text }) => bar !== rest.bar || more !== rest.more || text !== rest.text,
          ),
          [],
          `${what}: from the first moment what is there at rest, ${JSON.stringify(rest)}`,
        );
        if (kind === "one") assert.equal(rest.more, 0, `${what}: one change needs no bar`);
        // Where a bar takes room at all: a Mac may draw it over the text, and WebKit does here.
        if (kind === "skipped" && engine === "chromium" && process.platform !== "darwin")
          assert.ok(rest.bar > 0, `${what}: a long run has its bar`);
        await page.close();
      }
  } finally {
    await browser.close();
  }
}

/** Reduced motion: the card is simply there, whole, and simply gone. */
async function reduced(browser, engine) {
  const still = await browser.newContext({
    viewport: { width: 1200, height: 760 },
    reducedMotion: "reduce",
  });
  const page = await still.newPage();
  await page.goto(`${origin}/?preview=settled&theme=dark&palette=aura&whats-new=look`);
  const card = page.getByRole("dialog", { name: "What's new in Ghost 0.30.0" });
  await card.waitFor();
  const moving = await page.evaluate(
    (parts) => parts.map((part) => getComputedStyle(document.querySelector(part)).animationName),
    [
      ...["panel", "ghost", "word", "change"].map((part) => `.whats-new-${part}`),
      ".new-look-windows",
    ],
  );
  assert.deepEqual(
    moving,
    moving.map(() => "none"),
    "nothing moves under reduced motion",
  );
  // The picture is its last one from the start: both looks at once.
  assert.match(
    await page.evaluate(
      () =>
        getComputedStyle(document.querySelector(".new-look-window[data-appearance=dark]")).clipPath,
    ),
    /^circle\(194px/,
  );
  await page.screenshot({ path: resolve(out, `${engine}-still.png`) });
  await page.getByTestId("whats-new-done").click();
  await card.waitFor({ state: "detached", timeout: 1000 });
  await still.close();
}

/** "Take the new tour" in the app itself: what its button leads to is App.tsx's to say. */
async function newTour(browser, engine) {
  const intro = ["projects", "new-chat", "agents", "first-message", "search"];
  const stops = [
    ...(await readFile(resolve(app, "src/lib/tour/stops.ts"), "utf8")).matchAll(
      /^ {4}id: "([a-z-]+)",$/gm,
    ),
  ].map((found) => found[1]);
  assert.ok(stops.length >= 10 && intro.every((stop) => stops.includes(stop)), "the tour's stops");
  for (const { who, seen, walked, look } of [
    // One of the stops it saw is no longer in the tour.
    { who: "who saw the old one", seen: [...stops, "gone"], walked: intro.slice(0, 2), look: {} },
    { who: "who never took one", seen: [], walked: [], look: { reducedMotion: "reduce" } },
  ]) {
    const what = (words) => `${engine}, somebody ${who}: ${words}`;
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, ...look });
    await context.addInitScript(shell, { seen, walked });
    const page = await context.newPage();
    patience(page, 15000);
    const errors = [];
    uncaught(page, errors);
    await page.goto(`${origin}/`);
    const card = page.getByTestId("tour-card");
    const list = page.getByTestId("tour-topics");
    const stands = async (stop, count) => {
      await page.waitForSelector(`[data-testid=tour-card][data-stop=${stop}][data-placed]`);
      assert.equal(await card.locator(".tour-count").innerText(), count, what(stop));
    };
    await page.getByTestId("whats-new-tour").click();
    // The first thing that comes is the introduction's first stop, and not the list of chapters.
    await card.or(list).first().waitFor();
    assert.equal(await list.count(), 0, what("the tour itself, and not its list"));
    await stands("projects", "1 of 5");
    await page.waitForFunction(() => document.activeElement?.textContent === "Projects and chats");
    await page.keyboard.press("Enter");
    await stands("new-chat", "2 of 5");
    await page.keyboard.press("Escape");
    await page.getByTestId("tour").waitFor({ state: "detached" });
    // What was seen before still counts, and nothing is offered after it.
    await page.waitForFunction(
      (all) => all.every((stop) => window.tourSeen().includes(stop)),
      [...stops, ...seen],
    );
    await page.waitForTimeout(1000);
    assert.equal(await page.getByTestId("tour").count(), 0, what("nothing is offered after it"));
    // Settings goes on opening the list, which knows how far each chapter was walked.
    await page.getByTestId("sidebar-settings").click();
    await page.getByTestId("settings-tour").click();
    await list.waitFor();
    assert.equal(await card.count(), 0, what("Settings opens the list"));
    assert.equal(
      await page.getByTestId("tour-topic-intro").locator(".tour-count").innerText(),
      `${Math.max(1, walked.length)} of 5`,
      what("what was walked still counts"),
    );
    assert.deepEqual(errors, []);
    await context.close();
  }
}

try {
  await mkdir(out, { recursive: true });
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (server && server.exitCode !== null) throw new Error(output);
    try {
      ready = (await fetch(origin)).ok;
    } catch {}
    if (ready) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(ready, output);
  const launchers = { chromium, webkit };
  for (const engine of values.engines.split(",")) {
    const launcher = launchers[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    const browser = await launcher.launch({ headless: true });
    try {
      // Both appearances at once, each in a window of its own.
      const appearance = async (scheme) => {
        const context = await browser.newContext({
          viewport: { width: 1200, height: 760 },
          colorScheme: scheme,
        });
        const page = await context.newPage();
        const errors = [];
        uncaught(page, errors);
        await page.route("**/*", (route) =>
          new URL(route.request().url()).hostname === "127.0.0.1"
            ? route.continue()
            : route.abort(),
        );
        const open = async (kind, theme = "aura", more = "") => {
          await page.goto(
            `${origin}/?preview=settled&theme=${scheme}&palette=${theme}&whats-new=${kind}${more}`,
          );
          await loaded(page);
        };
        const card = page.getByRole("dialog", { name: "What's new in Ghost 0.17.0" });
        const done = page.getByTestId("whats-new-done");
        const changes = page.getByTestId("whats-new-change");
        const summary = page.getByTestId("whats-new-summary");

        // An update from 0.16.1 that brought three changes: the card opens on them, Got it
        // focused, so Enter is the answer.
        await open("update");
        await card.waitFor();
        assert.equal((await summary.textContent())?.trim(), "3 changes since 0.16.1");
        assert.equal(await changes.count(), 3);
        assert.equal(await page.getByTestId("whats-new-more").count(), 0);
        assert.equal(
          await page.evaluate(() => document.activeElement?.dataset.testid),
          "whats-new-done",
          "Got it holds focus",
        );
        // Each change opens on its statement in ink, with the rest of its line under it.
        const first = changes.first();
        assert.ok(((await first.locator(".whats-new-statement").textContent()) ?? "").length > 0);
        await settled(page);
        await axe(page, `${engine} ${scheme}: the card`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-update.png`) });
        // A click beside it is the click that brings the window forward: it stays.
        await page.mouse.click(20, 20);
        await page.waitForTimeout(300);
        assert.equal(await card.isVisible(), true, "a click beside the card leaves it");
        assert.equal(await calls(page), "", "nothing is recorded until it closes");
        await done.click();
        await card.waitFor({ state: "detached" });
        assert.equal(await calls(page), `seen:${known}`, "closing records every change");

        // Escape closes it as well, and records the same.
        await open("one");
        await card.waitFor();
        assert.equal((await summary.textContent())?.trim(), "1 change since 0.16.1");
        await page.keyboard.press("Escape");
        await card.waitFor({ state: "detached" });
        assert.equal(await calls(page), `seen:${known}`);

        // Versions skipped in one go: one card of everything, a dozen listed and the rest counted,
        // and the list scrolls from the keyboard.
        await open("skipped");
        await card.waitFor();
        assert.equal((await summary.textContent())?.trim(), "20 changes since 0.12.0");
        assert.equal(await changes.count(), 12);
        assert.equal(
          (await page.getByTestId("whats-new-more").textContent())?.trim(),
          "And 8 more changes, on the changelog.",
        );
        const region = page.getByRole("region", { name: "The changes" });
        const fits = await region.evaluate((node) => node.scrollHeight <= node.clientHeight);
        assert.equal(fits, false, "a long run of changes scrolls inside the card");
        await region.focus();
        await page.keyboard.press("End");
        await page.waitForFunction(
          () => (document.querySelector(".whats-new-scroll")?.scrollTop ?? 0) > 0,
        );
        // The card stays inside the window, with its foot in view.
        const box = await page.locator(".whats-new-panel").boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= 760, JSON.stringify(box));
        await settled(page);
        await axe(page, `${engine} ${scheme}: skipped versions`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-skipped.png`) });

        // A copy from before the card kept no record: it shows what this build has beyond 0.16.1,
        // or, with nothing beyond it yet, no card and a record of this build's changes.
        await open("first");
        if (sinceBefore > 0) {
          await card.waitFor();
          assert.equal(
            (await summary.textContent())?.trim(),
            `${sinceBefore} ${sinceBefore === 1 ? "change" : "changes"} in this update`,
          );
          assert.equal(await changes.count(), Math.min(sinceBefore, 12));
          await page.keyboard.press("Escape");
          await card.waitFor({ state: "detached" });
        } else {
          await page.waitForTimeout(300);
          assert.equal(await card.count(), 0);
        }
        assert.equal(await calls(page), `seen:${known}`);

        // Nothing new: no card, and this version's changes are recorded at once.
        await open("none");
        await page.waitForTimeout(300);
        assert.equal(await card.count(), 0, "nothing new, no card");
        assert.equal(await calls(page), `seen:${known}`);

        // The update that brought Ghost's look, for a profile on another theme: the ghost comes up,
        // does its magic, and the picture turns with it; the look is one press away and one back.
        const look = page.getByRole("dialog", { name: "What's new in Ghost 0.30.0" });
        const offer = page.getByTestId("whats-new-look");
        const choose = page.getByTestId("whats-new-look-choose");
        const says = async () => (await offer.locator("p").innerText()).split(/\n+/);
        const palette = () => page.evaluate(() => document.documentElement.dataset.palette ?? "");
        const worn = (name) =>
          page.waitForFunction(
            (name) => (document.documentElement.dataset.palette ?? "") === name,
            name,
          );
        await open("look", "claude");
        await look.waitFor();
        assert.equal((await summary.textContent())?.trim(), "3 changes since 0.29.2");
        await page.waitForSelector(".new-look-windows[data-turned]");
        assert.deepEqual(await says(), [
          "Ghost has a new look.",
          "You're on Claude Code. Light or dark stays as it is.",
        ]);
        await settled(page);
        await axe(page, `${engine} ${scheme}: the look, offered`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-look.png`) });
        await choose.click();
        await worn("");
        assert.deepEqual(await says(), [
          "You're on the new look.",
          "Every theme is in Settings, under Appearance.",
        ]);
        assert.equal(
          await page.evaluate(() => document.documentElement.dataset.theme),
          scheme,
          "light or dark stays",
        );
        assert.equal(await choose.textContent(), "Put Claude Code back");
        await settled(page);
        await axe(page, `${engine} ${scheme}: the look, worn`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-look-worn.png`) });
        // The other way from the keyboard: the button that was pressed still holds focus.
        await choose.press("Enter");
        await worn("claude");
        assert.deepEqual(await says(), [
          "You're back on Claude Code.",
          "Every theme is in Settings, under Appearance.",
        ]);
        assert.equal(await calls(page), "theme:aura,theme:claude");
        // Its tour starts once the card has gone and what it showed is recorded.
        await page.getByTestId("whats-new-tour").click();
        await look.waitFor({ state: "detached" });
        assert.equal(await calls(page), `theme:aura,theme:claude,seen:${known},tour`);

        // A profile that had the default before is told that it moved, and may go back.
        await open("moved");
        await look.waitFor();
        assert.deepEqual(await says(), [
          "Your theme moved to the new look.",
          "Gruvbox was the default until now.",
        ]);
        assert.equal(await choose.textContent(), "Put Gruvbox back");
        await settled(page);
        await axe(page, `${engine} ${scheme}: a theme that moved`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-moved.png`) });
        await choose.click();
        await worn("gruvbox");
        assert.equal(await choose.textContent(), "Use the new look");

        // A save that fails says so, and the look stays what it was.
        await open("look", "claude", "&save=fails");
        await look.waitFor();
        await choose.click();
        await offer.getByRole("alert").waitFor();
        assert.deepEqual(await says(), [
          "Ghost has a new look.",
          "It could not be saved. Try again, or choose a theme in Settings.",
        ]);
        assert.equal(await palette(), "claude");
        await settled(page);
        await axe(page, `${engine} ${scheme}: a look that could not be saved`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-look-failed.png`) });

        // Whoever wears it already is asked nothing.
        await open("look");
        await look.waitFor();
        assert.equal(await offer.count(), 0);
        await page.keyboard.press("Escape");
        await look.waitFor({ state: "detached" });

        // A low window keeps the words and lets the picture go.
        await page.setViewportSize({ width: 1200, height: 560 });
        await open("look", "claude");
        await look.waitFor();
        assert.equal(await page.locator(".new-look").isVisible(), false);
        await settled(page);
        const low = await page.locator(".whats-new-panel").boundingBox();
        assert.ok(low && low.y >= 0 && low.y + low.height <= 560, JSON.stringify(low));
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-look-low.png`) });

        assert.deepEqual(errors, []);
        await context.close();
      };
      if (parts.includes("card")) await Promise.all([appearance("dark"), appearance("light")]);

      if (parts.includes("bar")) await bar(launcher, engine);
      if (parts.includes("still")) await reduced(browser, engine);
      if (parts.includes("app")) await newTour(browser, engine);
      console.log(
        `${engine}: the card after an update, skipped versions, a copy from before the card, nothing new, closing and recording, the look offered, worn, given back, moved and not saved, its tour in the app itself, a low window, no bar that comes and goes, the keyboard, reduced motion and accessibility in both appearances passed`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server?.kill();
}
