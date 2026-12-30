/** A group can be folded, compared, kept or restored. A task can use up to three agents. */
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
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/several-browser");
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
      const button = (name) => page.getByRole("button", { name, exact: true });
      const shot = (name) => page.screenshot({ path: resolve(out, `${engine}-${name}.png`) });
      try {
        for (const [width, height, theme, chat] of [
          [1440, 900, "light", "calm-empty"],
          [960, 640, "dark", "calm-long"],
          [2560, 1440, "light", "calm-long"],
        ]) {
          await page.setViewportSize({ width, height });
          await page.goto(`${server.url}/?preview=calm&chat=${chat}&theme=${theme}&several`);
          const group = page.locator(".several-row summary");
          await group.waitFor();
          await group.press("Enter");
          assert.equal(await page.locator(".several-row .chat-chats").isVisible(), false);
          await group.click();
          await button("Compare").click();
          const modal = page.getByRole("dialog", { name: "Compare agents" });
          await modal.getByText("No checks recorded.").waitFor();
          if (width === 960) await modal.getByRole("button", { name: "Claude Code 2" }).click();
          await modal.getByText("Passed · 3 checks").first().waitFor();
          await shot(`${width}-compare`);
          await modal.getByLabel("Message to all agents").fill("Please run the tests.");
          await button("Send to all").click();
          await page.waitForFunction(
            () => document.querySelector("[aria-label='Message to all agents']")?.value === "",
          );
          await modal
            .locator(".several-columns button:visible")
            .filter({ hasText: "Keep this one" })
            .first()
            .click();
          await button("Undo").click();
          await button("Keep all").click();
          await modal.waitFor({ state: "hidden" });
          await page.locator(".several-strip").waitFor({ state: "hidden" });
          await button("New chat").click();
          await page.getByTestId("new-chat-message").fill("Fix the receipt totals.");
          for (let n = 1; n < 3; n++) {
            await page.locator(".new-chat-agent-picker > summary").click();
            await button("Add another agent").click();
            assert.equal(await page.locator(".several-picker").count(), n);
          }
          await shot(`${width}-new`);
          await button("Remove agent").first().click();
          assert.equal(await page.locator(".several-picker").count(), 1);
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
