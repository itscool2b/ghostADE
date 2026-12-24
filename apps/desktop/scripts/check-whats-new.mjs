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
 * Usage: node scripts/check-whats-new.mjs [--engines chromium,webkit]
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
import { uncaught } from "./uncaught.mjs";
import { whatsNewData } from "./whats-new.mjs";

const { values } = parseArgs({
  options: { engines: { type: "string", default: "chromium,webkit" } },
});

// The card rises in and its words flip up; audit only once every finite animation ends.
const settled = (page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const origin = "http://127.0.0.1:1482";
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
const server = spawn(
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
for (const stream of [server.stdout, server.stderr])
  stream.on("data", (part) => {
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
try {
  await mkdir(out, { recursive: true });
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw new Error(output);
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
      await Promise.all([appearance("dark"), appearance("light")]);

      // Reduced motion: the card is simply there, whole, and simply gone.
      const still = await browser.newContext({
        viewport: { width: 1200, height: 760 },
        reducedMotion: "reduce",
      });
      const page = await still.newPage();
      await page.goto(`${origin}/?preview=settled&theme=dark&palette=aura&whats-new=look`);
      const card = page.getByRole("dialog", { name: "What's new in Ghost 0.30.0" });
      await card.waitFor();
      const parts = ["panel", "ghost", "word", "change"].map((part) => `.whats-new-${part}`);
      const moving = await page.evaluate(
        (parts) =>
          parts.map((part) => getComputedStyle(document.querySelector(part)).animationName),
        [...parts, ".new-look-windows"],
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
            getComputedStyle(document.querySelector(".new-look-window[data-appearance=dark]"))
              .clipPath,
        ),
        /^circle\(194px/,
      );
      await page.screenshot({ path: resolve(out, `${engine}-still.png`) });
      await page.getByTestId("whats-new-done").click();
      await card.waitFor({ state: "detached", timeout: 1000 });
      await still.close();
      console.log(
        `${engine}: the card after an update, skipped versions, a copy from before the card, nothing new, closing and recording, the look offered, worn, given back, moved and not saved, its tour, a low window, the keyboard, reduced motion and accessibility in both appearances passed`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server.kill();
}
