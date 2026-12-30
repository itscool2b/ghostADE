/** The quick page only. OS registration, focus and real screen capture need native checks. */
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
        viewport: { width: 600, height: 260 },
      });
      patience(page, 12000);
      const errors = [];
      uncaught(page, errors);
      const open = async (extra = "") => {
        await page.goto(url + "/?preview=quick&speed=two&appearance=" + colorScheme + extra);
        await page.getByTestId("speed").waitFor();
      };
      const button = (name) => page.getByRole("button", { name, exact: true });
      const input = page.getByTestId("quick-message");
      await open();
      await input.fill("Review these changes.");
      await input.press("Escape");
      await page.waitForFunction(() => window.quickFixture.hidden === 1);
      await page.evaluate(() => window.quickFixture.wake());
      assert.equal(await input.inputValue(), "Review these changes.");
      await choose(page.getByLabel("Project folder", { exact: true }), "website");
      await page.getByTestId("speed").getByRole("button").click();
      await input.press("ControlOrMeta+Shift+p");
      await button("Crop screen").click();
      const rect = await page.locator(".quick-crop").boundingBox();
      assert.ok(rect);
      await page.mouse.move(rect.x + 2, rect.y + 2);
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.up();
      await button("Crop").click();
      await input.press("Enter");
      await page.getByText("Sent to Claude Code").waitFor();
      await button("Open").click();
      const request = await page.evaluate(() => window.quickFixture.requests[0]);
      assert.equal(request.folder_id, "website");
      assert.equal(request.attachments.length, 1);
      assert.equal(request.choices.options.speed.value, "fast");
      await page.waitForFunction(() => window.quickFixture.opened === 1);
      await page.evaluate(() => window.quickFixture.wake());
      await input.fill("Next chat");
      await input.press("ControlOrMeta+Enter");
      await page.waitForFunction(() => window.quickFixture.opened === 2);
      await open("&denied&blocked");
      await button("Take a picture of the screen").click();
      await page.getByText("Screen recording was refused.").waitFor();
      await input.fill("Wait for the folder");
      await input.press("Enter");
      await page.getByText("The folder is busy.").waitFor();
      assert.equal(await input.inputValue(), "Wait for the folder");
      await open();
      for (const width of [320, 480, 600, 720]) {
        await page.setViewportSize({ width, height: 260 });
        await input.fill("A long message that needs a scrollbar. ".repeat(45));
        const fits = await page
          .getByTestId("quick-window")
          .evaluate((node) => node.scrollWidth <= node.clientWidth);
        assert.ok(fits, engine + " at " + width);
        assert.ok(await input.evaluate((node) => node.scrollHeight > node.clientHeight));
      }
      await page.goto(url + "/?preview=settings&page=general&appearance=" + colorScheme);
      const toggle = page.getByRole("switch", { name: "Quick window" });
      assert.equal(await toggle.isChecked(), false);
      await toggle.click();
      const keys = button("Change quick window shortcut");
      await keys.click();
      await keys.press("Control+c");
      await page.getByRole("alert").filter({ hasText: /Press/ }).waitFor();
      await keys.press("Control+Shift+u");
      await page.getByText(/Ctrl \+ Shift \+ U/).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(engine + ": quick window, attachments, refusal, keys and layouts in both looks");
  } finally {
    await browser.close();
  }
}
