/** Choose project folders for this chat, including a long folder name on a narrow screen. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: { server: { type: "string" }, engines: { type: "string", default: engineList() } },
});
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/repos-browser");
await mkdir(out, { recursive: true });
const server = await previewServer(values.server);
try {
  const launchers = { chromium, webkit };
  for (const engine of values.engines.split(",")) {
    const browser = await launchers[engine].launch({ headless: true });
    try {
      const page = await browser.newPage({ reducedMotion: "reduce" });
      patience(page);
      const errors = [];
      uncaught(page, errors);
      const shot = (name) => page.screenshot({ path: resolve(out, `${engine}-${name}.png`) });
      try {
        for (const [width, height, theme] of [
          [960, 640, "light"],
          [1440, 900, "dark"],
          [2560, 1440, "light"],
        ]) {
          await page.setViewportSize({ width, height });
          await page.goto(`${server.url}/?preview=calm&chat=calm-empty&repos&theme=${theme}`);
          await page
            .getByRole("button", { name: "New chat in storefront", exact: true })
            .press("Enter");
          const control = page.locator(".folder-line-menu > summary");
          await control.waitFor();
          const chips = page.locator(".folder-line > button");
          assert.equal(await chips.count(), 2);
          await chips.first().click();
          assert.equal(await chips.count(), 1);
          await control.press("Enter");
          await page.getByRole("checkbox", { name: "service", exact: true }).check();
          assert.equal(await chips.count(), 2);
          await shot(`${width}-folders`);
          await page.keyboard.press("Escape");
          assert.equal(await page.locator(".folder-line-menu[open]").count(), 0);
          console.log(engine, width, theme, "passed");
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        console.error(errors, (await page.locator("body").textContent())?.slice(0, 560));
        await shot("error");
        throw error;
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
