/** Browser acceptance for real ChatsScreen header routing. Synthetic metadata only. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: { server: { type: "string" }, engines: { type: "string", default: engineList() } },
});
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/header-labels-browser");
const server = await previewServer(values.server);
const url = server.url;
const config = JSON.parse(await readFile(resolve(app, "src-tauri/tauri.conf.json"), "utf8"));
const windowConfig = config.app.windows.find((window) => window.label === "main");
assert.ok(windowConfig.minWidth > 0 && windowConfig.minHeight > 0);
const sizes = [
  { width: 1440, height: 900 },
  { width: 1024, height: 700 },
  { width: windowConfig.minWidth, height: windowConfig.minHeight },
];
const cases = [
  {
    id: "header-tree",
    title: "Review release checklist",
    label:
      "Client portal · ghost/9d6cd062 (worktree from C:/Users/Example/Work/Customer Platforms/October Delivery/Shared Engineering Workspaces/Client Portal/desktop-and-web-application)",
    visible: "Client portal · ghost/9d6cd062",
    path: "C:/Users/Example/AppData/Local/auracode/profiles/local/worktrees/9d6cd062e86e",
  },
  {
    id: "header-source",
    title: "Local source folder",
    label: "Client portal · portal-source",
    visible: "Client portal · portal-source",
    path: "C:/Users/Example/Work/Customer Platforms/October Delivery/Shared Engineering Workspaces/Client Portal/desktop-and-web-application",
  },
  {
    id: "header-documents",
    title: "Local second folder",
    label: "Client portal · Design notes",
    visible: "Client portal · Design notes",
    path: "C:/Projects/Client Portal/design-notes",
  },
  {
    id: "header-notes",
    title: "Local matching names",
    label: "notes",
    visible: "notes",
    path: "C:/Projects/notes",
  },
];
await mkdir(out, { recursive: true });

async function inspect(engine, launcher) {
  const browser = await launcher.launch({ headless: true });
  const errors = [];
  const results = [];
  try {
    const context = await browser.newContext({ reducedMotion: "reduce", colorScheme: "dark" });
    await context.route("**/*", (route) =>
      route.request().url().startsWith(url) ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    patience(page);
    uncaught(page, errors);
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      for (const size of sizes) {
        await page.setViewportSize(size);
        await page.goto(`${url}/?preview=header-labels`);
        await page.locator('[data-testid="chat-view"][data-test-phase="live"]').waitFor();
        await page.evaluate(() => document.fonts.ready);
        for (const item of cases) {
          const key = `${engine}-${theme}-${size.width}x${size.height}-${item.id}`;
          const row = page.locator(`[data-testid="chat-row"][data-test-chat-id="${item.id}"]`);
          await row.click();
          await page
            .locator(
              `[data-testid="chat-view"][data-test-chat-id="${item.id}"][data-test-phase="live"]`,
            )
            .waitFor();
          const label = page.locator(".chat-header-folder");
          await page.waitForFunction(
            (expected) => document.querySelector(".chat-header-folder")?.textContent === expected,
            item.label,
          );
          assert.equal(await row.getAttribute("aria-current"), "true", key);
          assert.equal(await page.locator(".chat-header-title").textContent(), item.title, key);
          assert.equal(await label.textContent(), item.label, key);
          // The path first, then what a click on the project does.
          assert.equal((await label.getAttribute("title")).split("\n")[0], item.path, key);
          assert.equal(
            await page.getByRole("button", { name: "Changes", exact: true }).isVisible(),
            true,
            key,
          );
          const menu = page.locator(".chat-header-menu summary");
          assert.equal(await menu.isVisible(), true, key);
          assert.equal(await menu.getAttribute("aria-label"), "Chat details and controls", key);
          const geometry = await label.evaluate((element, prefix) => {
            const box = element.getBoundingClientRect();
            const controls = document
              .querySelector(".chat-header-controls")
              .getBoundingClientRect();
            const range = document.createRange();
            range.setStart(element.firstChild, 0);
            range.setEnd(element.firstChild, prefix.length);
            const visible = range.getBoundingClientRect();
            return {
              pageOverflow: document.documentElement.scrollWidth > innerWidth,
              width: box.width,
              controlsClear: box.right <= controls.left + 1,
              prefixVisible: visible.right <= box.right + 1,
              clipped: element.scrollWidth > element.clientWidth,
              textOverflow: getComputedStyle(element).textOverflow,
            };
          }, item.visible);
          assert.equal(geometry.pageOverflow, false, `${key}: page overflow`);
          assert.ok(geometry.width > 0, `${key}: hidden header label`);
          assert.equal(geometry.controlsClear, true, `${key}: header controls overlap`);
          assert.equal(geometry.prefixVisible, true, `${key}: project/branch name clipped`);
          assert.equal(geometry.textOverflow, "ellipsis", `${key}: path truncation`);
          if (item.id === "header-tree")
            assert.equal(geometry.clipped, true, `${key}: long fixture`);
          const scan = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
            .analyze();
          assert.deepEqual(scan.violations, [], `${key}: accessibility violations`);
          await page.screenshot({ path: resolve(out, `${key}.png`) });
          results.push({ size, chat: item.id, label: item.label, geometry, violations: [] });
        }
      }
    }
    assert.deepEqual(errors, [], `${engine}: browser errors`);
    console.log(
      `${engine}: ${results.length} header selections, layout views and accessibility scans passed`,
    );
  } finally {
    await writeFile(
      resolve(out, `${engine}-results.json`),
      `${JSON.stringify({ errors, results }, null, 2)}\n`,
    );
    await browser.close();
  }
}

try {
  for (const engine of values.engines.split(",")) {
    const launcher = { chromium, webkit }[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    await inspect(engine, launcher);
  }
} finally {
  server.close();
}
