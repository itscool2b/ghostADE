/** The same saved text in the first message and an existing chat. */
import assert from "node:assert/strict";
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
      patience(page, 10000);
      const errors = [];
      uncaught(page, errors);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const plus = () => page.locator(".chat-add-popover > summary").first().click();
      for (const [mode, field] of [
        ["new-plain", "new-chat-message"],
        ["settled", "composer-input"],
      ]) {
        await page.goto(url + "/?preview=" + mode + "&speed=two&appearance=" + colorScheme);
        const input = page.getByTestId(field).first();
        const selected = () =>
          input.evaluate((node) => node.value.slice(node.selectionStart, node.selectionEnd));
        await input.fill("Read {file} for {issue}.");
        await plus();
        await page
          .locator(".chat-add-popover")
          .getByText("Save as a prompt", { exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Name", { exact: true }).fill("Review");
        await dialog.getByRole("switch", { name: "Include agent and settings" }).click();
        await button("Save prompt").click();
        await dialog.waitFor({ state: "hidden" });
        await input.fill("/rev");
        await page.getByTestId("slash-menu").getByText("Saved prompt").waitFor();
        await input.press("Enter");
        await page.waitForFunction(
          (id) => document.querySelector('[data-testid="' + id + '"]').value.startsWith("Read"),
          field,
        );
        assert.equal(await selected(), "{file}");
        await input.press("Tab");
        assert.equal(await selected(), "{issue}");
        await input.press("Shift+Tab");
        assert.equal(await selected(), "{file}");
        await page.keyboard.insertText("README.md");
        await input.press("Tab");
        assert.equal(await selected(), "{issue}");
        await input.press("Enter");
        await page.getByText(/Still blank/).waitFor();
        await input.fill("");
        await plus();
        await page.locator(".chat-add-popover").getByText("Saved prompts", { exact: true }).click();
        await button("Insert Review").click();
        await page.waitForFunction(
          (id) => document.querySelector('[data-testid="' + id + '"]').value.startsWith("Read"),
          field,
        );
        assert.equal(await selected(), "{file}");
        await input.press("ControlOrMeta+z");
        assert.equal(await input.inputValue(), "");
        if (mode === "settled") {
          await input.press("ControlOrMeta+k");
          const search = page.getByRole("combobox", { name: "Search and commands" });
          await search.fill("Saved prompt: Review");
          await page
            .getByRole("option")
            .filter({ hasText: "Saved prompt: Review" })
            .first()
            .click();
          await page.waitForFunction(
            (id) => document.querySelector('[data-testid="' + id + '"]').value.startsWith("Read"),
            field,
          );
          assert.equal(await selected(), "{file}");
        }
      }
      await page.goto(url + "/?preview=settings&page=chats&appearance=" + colorScheme);
      await button("Add Review my changes").click();
      await button("Options for Review my changes").click();
      await page.getByText("Delete", { exact: true }).last().click();
      await button("Undo").click();
      await button("Options for Review my changes").waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(engine + ": saved prompts, blanks, both composers, palette and undo in both looks");
  } finally {
    await browser.close();
  }
}
