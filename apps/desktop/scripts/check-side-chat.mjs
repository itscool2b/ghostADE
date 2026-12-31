/** An isolated side conversation in the desktop fixture. No provider runs. */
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
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/side-chat-browser");
await mkdir(out, { recursive: true });
const server = await previewServer(values.server);
try {
  const launchers = { chromium, webkit };
  for (const engine of values.engines.split(",")) {
    const browser = await launchers[engine].launch({ headless: true });
    try {
      const page = await browser.newPage({ reducedMotion: "reduce" });
      await page.route("**/*", (route) =>
        new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
      );
      patience(page);
      const errors = [];
      uncaught(page, errors);
      const side = page.getByTestId("side-chat");
      const field = side.getByTestId("side-input");
      const draft = page.getByTestId("composer-input");
      const button = (name) => side.getByRole("button", { name, exact: true });
      const shot = (name) => page.screenshot({ path: resolve(out, `${engine}-${name}.png`) });
      const open = async (mode, theme = "light") => {
        await page.goto(`${server.url}/?preview=settled&agents=lineup&theme=${theme}&side=${mode}`);
        await page.getByTestId("chat-side").waitFor();
      };
      try {
        for (const [width, height, theme] of [
          [1440, 900, "light"],
          [960, 640, "dark"],
          [3840, 2160, "dark"],
        ]) {
          await page.setViewportSize({ width, height });
          await open("ready", theme);
          await draft.fill("Keep this draft.");
          await page.keyboard.press("Control+Shift+s");
          await button("What is it doing?").waitFor();
          assert.ok(
            await field.evaluate((node) => document.activeElement === node),
            "the side field has focus",
          );
          await shot(`${width}-start`);
          await field.fill("How does this work?");
          await field.press("Enter");
          await button("Add to chat").waitFor();
          assert.equal(await draft.inputValue(), "Keep this draft.");
          await shot(`${width}-answer`);
          assert.ok(
            await side.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
            "fits the pane",
          );
          await button("Add to chat").click();
          assert.match(await draft.inputValue(), /^Keep this draft\.\s+From the side chat\n> /);
          if (width < 1200) await page.getByTestId("chat-side").click();
          await button("New side chat").click();
          await button("Did it do what it said?").click();
          await side.getByText("Missing", { exact: true }).waitFor();
          await page.getByTestId("side-history").click();
          await page.getByText("How does this work?", { exact: true }).last().click();
          await button("Add to chat").waitFor();
          await field.fill("Keep this question.");
          await field.press("Escape");
          await side.waitFor({ state: "detached" });
          await page.waitForFunction(
            () => document.activeElement?.getAttribute("data-testid") === "composer-input",
          );
          await page.getByTestId("chat-side").click();
          await button("Add to chat").waitFor();
          assert.equal(await field.inputValue(), "Keep this question.");
          const model = side.locator(".chat-model-popover > summary");
          await model.click();
          await side.getByText("GPT", { exact: true }).click();
          await shot(`${width}-model`);
          await page.keyboard.press("Escape");
          await side.locator(".chat-agent-pill > summary").click();
          await side.getByText("Claude Code", { exact: true }).last().click();
          await side
            .locator(".chat-agent-pill > summary")
            .getByText("Claude Code")
            .waitFor({ state: "attached" });
          console.log(engine, width, theme, "passed");
        }
        await page.setViewportSize({ width: 960, height: 640 });
        for (const mode of ["none", "slow", "fail"]) {
          await open(mode);
          await page.getByTestId("chat-side").click();
          if (mode === "none") {
            await button("Check again").waitFor();
            assert.ok(await field.isDisabled());
          } else {
            await button("What is it doing?").click();
            if (mode === "slow") {
              await button("Stop side question").click();
              await side.getByRole("alert").waitFor();
            } else {
              await button("Try again").click();
              await button("Add to chat").waitFor();
            }
          }
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        console.error((await side.textContent().catch(() => ""))?.slice(-1250));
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
