/**
 * What the window asks before Ghost closes, and says while it waits, over a chat
 * (`?preview=settled&quit=<case>`, src/dev/quitPreview.tsx): Keep Ghost open has the focus and is
 * what every other way of closing means; new words change where they stand, without a new dialog,
 * an entrance or a lost focus; it goes by itself once nobody waits; and what cannot be hurried
 * offers no button that would. Both appearances pass axe.
 *
 *   node scripts/check-quit.mjs [--server URL] [--engines chromium,webkit]
 *
 * Screenshots go to target/quit-browser/<engine>-<scheme>-<state>.png.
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
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
  },
});

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/quit-browser");
const server = await previewServer(values.server);
const url = server.url;

try {
  await mkdir(out, { recursive: true });
  const launchers = { chromium, webkit };
  for (const engine of values.engines.split(",")) {
    const browser = await launchers[engine].launch({ headless: true });
    try {
      for (const scheme of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width: 960, height: 640 },
          colorScheme: scheme,
        });
        await context.route("**/*", (route) =>
          ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
            ? route.continue()
            : route.abort(),
        );
        const page = await context.newPage();
        patience(page);
        const errors = [];
        uncaught(page, errors);
        const calls = () => page.evaluate(() => window.quitPreview.calls());
        const dialog = page.getByRole("dialog");
        const body = page.getByTestId("quit-question");
        const keep = page.getByTestId("quit-keep");
        const go = page.getByTestId("quit-confirm");
        const focused = () => keep.evaluate((node) => node === document.activeElement);
        const open = async (kind = "") => {
          await page.goto(`${url}/?preview=settled&theme=${scheme}&quit${kind ? `=${kind}` : ""}`);
          await keep.waitFor();
          await settled(page);
        };
        const audit = async (state) => {
          await settled(page);
          await page.screenshot({ path: resolve(out, `${engine}-${scheme}-${state}.png`) });
          const { violations } = await new AxeBuilder({ page }).analyze();
          assert.deepEqual(
            violations.map((found) => `${found.id}: ${found.nodes.map((node) => node.target)}`),
            [],
            `${engine} ${scheme} ${state}: accessibility`,
          );
        };

        // One question holds everything there is to decide, a fact a paragraph.
        await open();
        await page.getByRole("dialog", { name: "Quit Ghost?" }).waitFor();
        assert.equal(await body.locator("p").count(), 3);
        assert.equal(await focused(), true, `${engine}: Enter keeps Ghost open`);
        assert.equal((await go.textContent())?.trim(), "Quit");
        assert.deepEqual(await calls(), ["shown:preview"], "Rust hears that it shows");
        await audit("question");
        await page.keyboard.press("Enter");
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual(await calls(), ["shown:preview", "answer:preview:false"]);

        await open();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual(await calls(), ["shown:preview", "answer:preview:false"]);

        await open();
        await go.click();
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual(await calls(), ["shown:preview", "answer:preview:true"]);

        // What it waits for: new words change in place, and nothing else does.
        await open("finishing");
        await page.getByRole("dialog", { name: "Closing Ghost" }).waitFor();
        assert.equal((await go.textContent())?.trim(), "Quit now");
        await audit("finishing");
        await page.evaluate(() => {
          const node = document.querySelector("dialog[open]");
          node.wasHere = true;
          window.entrances = [];
          document.addEventListener("animationstart", (event) =>
            window.entrances.push(event.animationName),
          );
          window.quitPreview.say({
            message:
              "Finishing an update of Codex. Ghost closes as soon as it is done.\n\nIf you quit now, it may be left half done.",
          });
        });
        await body.getByText("Finishing an update of Codex.").waitFor();
        await page.waitForTimeout(150);
        assert.deepEqual(
          await page.evaluate(() => ({
            same: document.querySelector("dialog[open]").wasHere === true,
            entrances: window.entrances,
          })),
          { same: true, entrances: [] },
          `${engine}: the same dialog, standing still`,
        );
        assert.equal(await focused(), true, `${engine}: the focus stays where it was`);
        // The work is over: it goes by itself, and tells Rust nothing.
        await page.evaluate(() => window.quitPreview.done());
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual(await calls(), ["shown:preview"]);

        // An update that waits for saving: nothing to hurry.
        await open("saving");
        await page.getByRole("dialog", { name: "Restarting Ghost" }).waitFor();
        assert.equal(await go.count(), 0);
        assert.equal(await focused(), true);
        await audit("saving");

        assert.deepEqual(errors, []);
        await context.close();
      }
      console.log(
        `${engine}: one question, the three ways to keep Ghost open, words that change in place, going by itself and accessibility in both appearances passed`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
