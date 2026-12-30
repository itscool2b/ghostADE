/** Model speeds in a running chat and before the very first message. */
import assert from "node:assert/strict";
import { choose } from "./choose.mjs";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const url = process.argv[2] ?? (await previewUrl());
for (const [engine, launcher] of checkEngines()) {
  const browser = await launcher.launch({ headless: true });
  try {
    for (const colorScheme of ["light", "dark"]) {
      const page = await browser.newPage({
        colorScheme,
        reducedMotion: "reduce",
        viewport: { width: 960, height: 640 },
      });
      patience(page, 12000);
      const errors = [];
      uncaught(page, errors);
      const open = async (speed, preview = "settled") => {
        await page.goto(`${url}/?preview=${preview}&speed=${speed}&appearance=${colorScheme}`);
        await page.getByTestId("speed").first().waitFor();
      };
      const bolt = page.getByTestId("speed").first();
      const at = (value) =>
        page
          .locator(`[data-testid=speed][data-test-speed="${value}"][data-test-saving=false]`)
          .first()
          .waitFor();
      for (const sample of ["two", "switch"]) {
        await open(sample);
        await bolt.getByRole("button").click();
        await at(sample === "two" ? "fast" : "on");
        assert.equal(await bolt.getByRole("button").getAttribute("aria-pressed"), "true");
        await page.keyboard.press("Control+Shift+Period");
        await at(sample === "two" ? "standard" : "off");
      }
      await open("three");
      await bolt.locator("summary").click();
      await bolt.locator('[data-picker-value="ultrafast"]').click();
      await at("ultrafast");
      await open("held");
      await bolt.locator("summary").click();
      await bolt.getByText(/no paid plan/).waitFor();
      await open("paused");
      assert.match(await bolt.getByRole("button").getAttribute("aria-label"), /paused/);
      await bolt.getByRole("button").click();
      await at("standard");
      await open("two", "new-plain");
      await choose(page.getByLabel("Project folder", { exact: true }), "loose");
      await page.getByRole("heading", { name: "New chat", exact: true }).waitFor();
      await page.locator('summary[aria-label="Allow edits. Access level"]').click();
      await page.locator('[data-picker-value="legacy:ask"]').click();
      await page.locator(".chat-model-popover > summary").click();
      const note = page.getByTestId("picker-speed-line");
      assert.match(await note.textContent(), /usage credits/);
      assert.ok(
        await note.evaluate(
          (node) =>
            node.getBoundingClientRect().bottom <=
            node.closest(".chat-popover-panel").getBoundingClientRect().bottom + 1,
        ),
      );
      await page.locator('[data-picker-value="high"]').click();
      await page.keyboard.press("Escape");
      await bolt.getByRole("button").click();
      await at("fast");
      const input = page.getByTestId("new-chat-message");
      await input.fill("Explain the error");
      for (const [width, height] of [
        [3840, 2160],
        [1440, 900],
        [960, 640],
      ]) {
        await page.setViewportSize({ width, height });
        assert.ok(
          await page
            .locator(".new-chat-controls")
            .evaluate(
              (row) =>
                row.scrollWidth <= row.clientWidth &&
                row.querySelector(".chat-pickers").scrollWidth <=
                  row.querySelector(".chat-pickers").clientWidth,
            ),
        );
      }
      await input.press("Enter");
      await page.waitForFunction(() => window.newChatFixture.calls().includes("create-loose"));
      const start = await page.evaluate(() => {
        const calls = window.newChatFixture.calls();
        return JSON.parse(calls[calls.indexOf("create-loose") + 1]);
      });
      assert.equal(start.access, "legacy:ask");
      assert.equal(start.options.speed.value, "fast");
      assert.equal(start.options.effort.value, "high");
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(
      `${engine}: speed choices, keys, refusals and first-turn settings passed in both looks`,
    );
  } finally {
    await browser.close();
  }
}
