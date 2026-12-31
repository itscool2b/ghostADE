/**
 * A first conversation, the folder it gets to itself and both ways of turning it into a project.
 * Uses ChatsScreen and the in-memory workspace and agent from tourPreview. No disk operations.
 */
import assert from "node:assert/strict";
import { choose, chosen } from "./choose.mjs";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const url = process.argv[2] ?? (await previewUrl());
for (const [engine, launcher] of checkEngines()) {
  const browser = await launcher.launch({ headless: true });
  try {
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({
        viewport: { width: 960, height: 640 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      patience(page, 12000);
      const errors = [];
      uncaught(page, errors);
      const visit = (args) => page.goto(`${url}/?preview=tour&loose${args}&theme=${theme}`);
      const get = (id) => page.getByTestId(id);
      const group = get("loose-chats");
      const row = (id) => group.locator(`[data-test-chat-id="${id}"]`);
      const active = (id) =>
        page.locator(`[data-testid="chat-view"][data-test-chat-id="${id}"]`).waitFor();
      const action = async (what) => {
        await page.locator(".chat-header-menu > summary").click();
        await get(`chat-loose-${what}`).click();
      };
      const dialog = page.getByRole("dialog");
      const submit = (name) => dialog.getByRole("button", { name, exact: true });
      const first = "loose-made-1";
      await visit("=none&noprojects");
      await get("new-chat-button").click();
      const input = get("new-chat-message");
      await input.fill("Pick a name for the tool.");
      assert.equal(await chosen(get("new-chat-place")), "loose");
      assert.equal(await group.count(), 0);
      await input.press("Enter");
      await active(first);
      await row(first).waitFor();
      await page.getByText("Done. It is in this chat’s folder.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.tourFixture.acts().created), 1);
      assert.equal(await page.evaluate(() => window.tourFixture.acts().sent), 1);
      await action("files");
      await page.waitForFunction(() => window.tourFixture.shown().length === 1);
      assert.match(await page.evaluate(() => window.tourFixture.shown()[0]), /\/Ghost\/.+/);
      await action("project");
      const name = dialog.getByLabel("Project name");
      await name.fill("Name picker");
      await submit("Make project").click();
      await group.waitFor({ state: "detached" });
      await get("chat-list").getByText("Name picker", { exact: true }).waitFor();
      await active(first);
      // Moving to another folder leaves the same conversation in the chosen project.
      const moving = "loose-k7qd";
      await visit("");
      await row(moving).waitFor();
      await get("loose-fold").click();
      await row(moving).waitFor({ state: "hidden" });
      await get("loose-fold").click();
      await row(moving).click();
      await active(moving);
      await action("move");
      assert.ok(await submit("Move chat").isDisabled());
      assert.match(await dialog.textContent(), /Its files stay/);
      await choose(get("loose-move-folder"), "shop-folder");
      await submit("Move chat").click();
      await row(moving).waitFor({ state: "detached" });
      await active(moving);
      await page.getByText(/This chat works in C:\/Projects\/storefront/).waitFor();
      assert.equal(await group.locator("[data-test-chat-id]").count(), 2);
      // Do not allow a move while an answer or a running turn is outstanding.
      for (const state of ["asks", "working"]) {
        await visit(`&${state}`);
        await row(moving).click();
        await active(moving);
        await action("move");
        await choose(get("loose-move-folder"), "docs-folder");
        await dialog.getByRole("status").first().waitFor();
        assert.ok(await submit("Move chat").isDisabled());
        await page.keyboard.press("Escape");
        await row(moving).waitFor();
      }
      assert.deepEqual(errors, [], `${engine} ${theme}`);
      await page.close();
      console.log(engine, theme, "no folder, make a project, move, blocked moves passed");
    }
  } finally {
    await browser.close();
  }
}
