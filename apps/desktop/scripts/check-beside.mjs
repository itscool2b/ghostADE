/** Keyboard, ownership and divider checks in the full two-chat desktop fixture. */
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
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/beside-browser");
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
      const view = page.getByTestId("chat-view");
      const left = page.getByRole("region", { name: "Left chat", exact: true });
      const right = page.getByRole("region", { name: "Right chat", exact: true });
      const text = (pane) => pane.getByTestId("composer-input");
      const row = (id) => page.locator(`[data-testid="chat-row"][data-test-chat-id="${id}"]`);
      const divider = page.getByRole("separator", { name: "Resize chats" });
      const focus = async (where) => {
        await page.waitForFunction(
          (at) => document.activeElement?.closest(".chat-view")?.dataset.position === at,
          where,
        );
      };
      const ready = async () => {
        await left.waitFor();
        await right.waitFor();
        await divider.waitFor();
      };
      const shot = (name) => page.screenshot({ path: resolve(out, `${engine}-${name}.png`) });
      try {
        for (const [width, height, theme] of [
          [1440, 900, "light"],
          [1200, 720, "dark"],
          [3840, 2160, "light"],
        ]) {
          await page.setViewportSize({ width, height });
          await page.goto(`${server.url}/?preview=calm&chat=calm-empty&theme=${theme}`);
          await row("calm-full").waitFor();
          await text(view).fill("Left draft");
          await row("calm-full").click({ modifiers: ["Control"] });
          await ready();
          await text(right).fill("Right draft");
          await shot(`${width}-pair`);
          await page.keyboard.press("Control+Shift+ArrowLeft");
          await focus("left");
          assert.equal(await text(left).inputValue(), "Left draft");
          await page.keyboard.press("Control+Shift+ArrowRight");
          await focus("right");
          assert.equal(await text(right).inputValue(), "Right draft");
          const size = async (pane) => pane.evaluate((node) => node.getBoundingClientRect().width);
          const from = await size(left);
          await divider.press("ArrowRight");
          assert.ok((await size(left)) > from, "the arrow moved the divider");
          await divider.dblclick();
          assert.ok(Math.abs((await size(right)) - (await size(left))) <= 1);
          await left.getByRole("button", { name: "Changes", exact: true }).click();
          await page.locator(".changes-panel").waitFor();
          assert.equal(await right.isVisible(), false);
          await left.getByRole("button", { name: "Changes", exact: true }).click();
          await ready();
          assert.equal(await text(right).inputValue(), "Right draft");
          await right.getByRole("button", { name: "Close this pane" }).click();
          await divider.waitFor({ state: "detached" });
          assert.equal(await text(view).inputValue(), "Left draft");
          await page.keyboard.press("Control+Shift+Backslash");
          await ready();
          await page.reload();
          await ready();
          await page.keyboard.press("Control+Shift+Backslash");
          await divider.waitFor({ state: "detached" });
          await row("calm-full").click({ button: "middle" });
          await ready();
          await page.setViewportSize({ width: 960, height: 640 });
          await divider.waitFor({ state: "detached" });
          await row("calm-empty").click();
          await row("calm-full").click({ modifiers: ["Control"] });
          await page.getByText("Two chats need a window at least 1200 pixels wide.").waitFor();
          assert.equal(await view.count(), 1);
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
