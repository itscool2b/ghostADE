/**
 * The app's own update on the real chat screen, with a synthetic updater
 * (`?preview=agent-updates&app-update=<case>`, src/dev/appUpdateFixture.ts): nothing shows while
 * the app is current; a newer version shows Update at the sidebar's foot; one button downloads,
 * installs and ends on the restart; a release that came out after the pill appeared, or after its
 * package was downloaded, is the one that installs, in one press; a failed signature says so and
 * passes on the next press; what Ghost waits for is named until it is over, and then it goes on by
 * itself; kept open, it offers the same again; an update that could not be installed offers the
 * restart; the pill folds to its arrow in the rail; and the panel is accessible in both appearances.
 *
 * Usage: node scripts/check-app-update.mjs [--engines chromium,webkit]
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder, { settled } from "./audit.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: { engines: { type: "string", default: engineList() } },
});

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/app-update-browser");
const server = await previewServer();
const origin = server.url;
const calls = (page) => page.evaluate(() => document.body.dataset.appUpdateCalls ?? "");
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
  const launchers = { chromium, webkit };
  for (const engine of values.engines.split(",")) {
    const launcher = launchers[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    const browser = await launcher.launch({ headless: true });
    try {
      for (const scheme of ["dark", "light"]) {
        const context = await browser.newContext({
          viewport: { width: 1200, height: 760 },
          colorScheme: scheme,
        });
        const page = await context.newPage();
        patience(page);
        const errors = [];
        uncaught(page, errors);
        await page.route("**/*", (route) =>
          new URL(route.request().url()).hostname === "127.0.0.1"
            ? route.continue()
            : route.abort(),
        );
        const open = (kind) =>
          page.goto(`${origin}/?preview=agent-updates&theme=${scheme}&app-update=${kind}`);
        const pill = page.getByTestId("app-update");
        const start = page.getByTestId("app-update-start");
        const panel = page.getByRole("region", { name: "Update Ghost" });
        /** Installed as far as a preview goes: what is left is the restart. */
        const over = async () => {
          await panel.getByText("Preview: nothing was installed.").waitFor();
          assert.equal((await pill.textContent())?.trim(), "Restart");
          assert.equal((await start.textContent())?.trim(), "Restart Ghost");
        };

        // Up to date: the footer is as it always was.
        await open("current");
        await page.getByTestId("notifications-bell").waitFor();
        await page.waitForTimeout(300);
        assert.equal(await pill.count(), 0, "no Update while the app is current");

        // A newer version: the pill, then one button for the whole update.
        await open("available");
        await pill.waitFor();
        assert.equal((await pill.textContent())?.trim(), "Update");
        // The word sits inside the pill with room each side, clear of the bell: a token that did
        // not exist once dropped the pill's padding, and the word ran to its edge.
        const room = await page.evaluate(() => {
          const edges = (selector) => document.querySelector(selector).getBoundingClientRect();
          const [around, arrow, word, bell] = [
            edges(".app-update-pill"),
            edges(".app-update-pill > svg"),
            edges(".app-update-word"),
            edges('[data-testid="notifications-bell"]'),
          ];
          return {
            left: arrow.left - around.left,
            right: around.right - word.right,
            clear: bell.left - around.right,
          };
        });
        assert.ok(room.left >= 8 && room.right >= 8, `the pill's padding: ${JSON.stringify(room)}`);
        assert.ok(room.clear >= 0, `the pill runs under the bell: ${JSON.stringify(room)}`);
        assert.equal(await calls(page), "", "showing the pill asks for nothing");
        await pill.click();
        // The panel opens with what the restart ends in it: the first words are the right ones.
        assert.match(
          await panel.getByTestId("app-update-stops").textContent(),
          /^“Fix the login flow” is working\. Restarting stops it\./,
        );
        await panel.getByRole("heading", { name: "Ghost 0.1.1571" }).waitFor();
        assert.match(await panel.textContent(), /You have 0\.1\.1570/);
        assert.match(await panel.textContent(), /The Update button\./);
        // And follows it while it is open: that chat finished meanwhile.
        await page.evaluate(() => window.appUpdate.stops(null));
        await panel.getByText("Ghost restarts once. Drafts are saved first.").waitFor();
        await settled(page);
        await axe(page, `${engine} ${scheme}: the update panel`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-available.png`) });
        await start.click();
        await panel.getByRole("progressbar", { name: "Update download" }).waitFor();
        assert.equal(await start.isDisabled(), true, "no second start while it downloads");
        await over();
        assert.equal(await calls(page), "download,install");

        // A signature that does not verify: it says so, installs nothing, and the next press passes.
        await open("fail");
        await pill.click();
        await start.click();
        await panel.getByRole("alert").waitFor();
        assert.match(await panel.getByRole("alert").textContent(), /signature .* is invalid/);
        assert.equal(await calls(page), "download", "a failed download is never installed");
        assert.equal((await start.textContent())?.trim(), "Try again");
        await settled(page);
        await axe(page, `${engine} ${scheme}: a failed update`);
        await start.click();
        await over();
        assert.equal(await calls(page), "download,download,install");

        // Two releases came out after the pill appeared: one press installs the newest, not the
        // one the pill was offering, and the heading names it.
        await open("newer");
        await pill.click();
        await panel.getByRole("heading", { name: "Ghost 0.1.1571" }).waitFor();
        await start.click();
        await panel.getByRole("heading", { name: "Ghost 0.1.1573" }).waitFor();
        await over();
        assert.equal(await calls(page), "download,install", "one press, straight to the newest");

        // A package downloaded earlier, and a release since: Install fetches the new one first.
        await open("ready");
        await pill.click();
        assert.equal((await start.textContent())?.trim(), "Install and restart");
        await start.click();
        await panel.getByRole("heading", { name: "Ghost 0.1.1572" }).waitFor();
        await over();
        assert.equal(await calls(page), "install", "the newer release installs in the same press");

        // Work still finishing: it says which, and goes on by itself once that is done.
        await open("busy");
        await pill.click();
        await start.click();
        await panel.getByText("Finishing a commit in “Site”.").waitFor();
        assert.equal((await pill.textContent())?.trim(), "Waiting");
        assert.equal((await start.textContent())?.trim(), "Waiting…");
        assert.equal(await start.isDisabled(), true, "there is nothing to press again");
        assert.equal(await panel.getByTestId("app-update-stops").count(), 0);
        await settled(page);
        await axe(page, `${engine} ${scheme}: an update that waits`);
        await page.screenshot({ path: resolve(out, `${engine}-${scheme}-waiting.png`) });
        await page.evaluate(() => window.appUpdate.finish());
        await over();
        assert.equal(await calls(page), "download,install");

        // Kept open instead: nothing went wrong, and the same is on offer again.
        await open("kept");
        await pill.click();
        await start.click();
        await panel.getByRole("button", { name: "Install and restart" }).waitFor();
        assert.equal(await panel.getByRole("alert").count(), 0);
        assert.equal((await pill.textContent())?.trim(), "Update");

        // Everything stopped and nothing installed: it says so, and the restart is one press.
        await open("unsaved");
        await pill.click();
        await start.click();
        await panel.getByText("Ghost could not save everything").waitFor();
        await settled(page);
        await axe(page, `${engine} ${scheme}: an update that was not installed`);
        await panel.getByRole("button", { name: "Restart Ghost" }).click();
        await page.waitForFunction(() => document.body.dataset.appUpdateCalls.endsWith(",restart"));
        assert.equal(await calls(page), "download,install,restart");

        // The rail: the arrow alone, still named for a screen reader.
        await open("available");
        await pill.waitFor();
        await page.getByRole("button", { name: /Collapse sidebar|Hide sidebar/ }).click();
        await page.waitForTimeout(300);
        assert.equal(await pill.locator(".app-update-word").isVisible(), false);
        assert.ok((await pill.boundingBox()).width <= 30, "the pill folds to its arrow");
        assert.match(
          await page.locator(".app-update > summary").getAttribute("aria-label"),
          /Update: Ghost 0\.1\.1571 is available/,
        );
        await settled(page);
        await axe(page, `${engine} ${scheme}: the rail`);
        assert.deepEqual(errors, []);
        await context.close();
      }
      console.log(
        `${engine}: nothing while current, the Update pill, one-button update, straight to the newest release, a failed signature, a wait for work, the rail and accessibility in both appearances passed`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
