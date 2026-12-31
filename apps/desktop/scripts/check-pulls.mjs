/** Open Pull requests from the sidebar and carry a reviewed issue to New chat. */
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
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/pulls-browser");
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
          [3840, 2160, "light"],
        ]) {
          await page.setViewportSize({ width, height });
          await page.goto(`${server.url}/?preview=calm&chat=calm-empty&pulls&theme=${theme}`);
          await page.getByTestId("pulls-button").click();
          await page.getByTestId("pull-row").first().waitFor();
          await shot(`${width}-pulls`);
          await page.getByTestId("pulls-tab-issues").click();
          await page.getByTestId("issue-row").first().waitFor();
          await shot(`${width}-issues`);
          await page.getByTestId("issue-row").getByTestId("work-start-chat").first().click();
          await page.getByTestId("issue-chip").first().waitFor();
          assert.equal(
            await page.getByTestId("new-chat-message").inputValue(),
            "Work on this issue",
          );
          await page.getByRole("button", { name: "Remove issue" }).click();
          await page.locator(".chat-add-popover > summary:visible").first().click();
          await page.getByText("From an issue…", { exact: true }).first().click();
          await page.getByLabel("Find an issue").fill("voucher");
          const issue = page
            .getByRole("dialog")
            .getByText(/two vouchers/)
            .first();
          await issue.waitFor();
          await shot(`${width}-picker`);
          await issue.click();
          await page.getByLabel("Find an issue").waitFor({ state: "hidden" });
          assert.match(await page.getByTestId("issue-chip").first().textContent(), /214/);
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
