// The paired browser's presentation over a synthetic host. No native profile or live relay.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, webkit } from "playwright";

const web = fileURLToPath(new URL("../", import.meta.url));
const out = fileURLToPath(new URL("../../../target/remote-chat-browser/", import.meta.url));
await mkdir(out, { recursive: true });
const host = "127.0.0.1";
const base = `http://${host}:1493/`;
// React Router's development plugins can keep Node alive after Vite closes. Give the
// fixture its own process, like the desktop suite, and stop only that process on exit.
const require = createRequire(import.meta.url);
const vite = join(dirname(require.resolve("vite/package.json")), "bin/vite.js");
const server = spawn(process.execPath, [vite, "--host", host, "--port", "1493", "--strictPort"], {
  cwd: web,
  windowsHide: true,
  stdio: ["ignore", "inherit", "inherit"],
});

async function inspect(browser, name, theme, appearance) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: theme === "obsidian" ? "reduce" : "no-preference",
    colorScheme: appearance,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === host ? route.continue() : route.abort(),
  );
  const shot = async (state) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
    );
    await page.screenshot({
      path: join(out, `${name}-${theme}-${appearance}-${state}.png`),
      animations: "disabled",
    });
  };
  const open = async (view) => {
    await page.goto(
      `${base}remote?fixture&view=chat-${view}&theme=${theme}&appearance=${appearance}`,
      { timeout: 45_000 },
    );
    await page.getByRole("textbox", { name: "Message" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  const picker = page.getByRole("button", { name: "Model and agent" });
  const dialog = page.getByRole("dialog", { name: "Model and agent" });
  const select = (label) => dialog.getByRole("combobox", { name: label, exact: true });
  try {
    await open("images");
    await page.locator(".remote-document summary").click();
    await page.getByText(/Reproduce with a trackpad/).waitFor();
    await page.locator(".remote-photo img").first().waitFor();
    await page.locator(".remote-transcript").evaluate((node) => node.scrollTo(0, 0));
    await shot("attachments");
    await page.locator(".remote-work > summary").click();
    const viewed = page.locator(".remote-work .remote-output").filter({ hasText: "Frames.png" });
    await viewed.locator("summary").click();
    await viewed.getByRole("button", { name: "Open Frame pacing" }).click();
    const full = page.getByRole("dialog", { name: "Frame pacing" });
    await full.locator("img").waitFor();
    assert.ok(
      await full.locator("img").evaluate(async (image) => {
        await image.decode();
        return image.naturalWidth > 0;
      }),
    );
    await shot("viewed");
    await full.getByRole("button", { name: "Done" }).click();
    assert.doesNotMatch(
      await page
        .locator(".remote-turn")
        .allTextContents()
        .then((rows) => rows.join("")),
      /aura-image:|\[Image:/,
    );

    await open("live");
    await page.getByRole("button", { name: "Stop" }).waitFor();
    await shot("live");
    await picker.click();
    await select("Agent").selectOption("codex");
    assert.ok(await dialog.getByRole("button", { name: "Switch to Codex" }).isDisabled());

    await open("idle");
    await picker.click();
    await select("Account").waitFor();
    await shot("pickers");
    await select("Account").selectOption("own");
    await dialog.getByRole("button", { name: "Switch account" }).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await select("Account").inputValue(), "work");
    await select("Thinking").selectOption("high");
    await dialog.getByRole("alert").waitFor();
    assert.equal(await select("Thinking").inputValue(), "normal");
    await shot("refused");

    await open("error");
    await page.locator(".remote-failure summary").click();
    await page.getByText(/Check that pnpm is installed/).waitFor();
    await shot("failed");
    assert.deepEqual(errors, []);
  } catch (error) {
    await shot("unexpected");
    throw error;
  } finally {
    await context.close();
  }
}

try {
  const deadline = Date.now() + 45_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error("The paired browser server stopped");
    try {
      if ((await fetch(base, { signal: AbortSignal.timeout(5000) })).ok) break;
    } catch {
      // Waiting for the dev server to bind.
    }
    if (Date.now() > deadline) throw new Error("The paired browser server did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  for (const [name, launcher] of Object.entries({ chromium, webkit })) {
    const browser = await launcher.launch();
    try {
      for (const theme of name === "chromium" ? ["aura", "obsidian", "claude"] : ["aura"])
        for (const appearance of ["dark", "light"]) {
          await inspect(browser, name, theme, appearance);
          console.log(`Remote chat: ${name} ${theme} ${appearance} passed`);
        }
    } finally {
      await browser.close();
    }
  }
  // Verify both phone pictures used on the site against this same isolated host.
  if (process.env.CHECK_URL) {
    await promisify(execFile)(
      process.execPath,
      [
        join(web, "scripts/product-images.mjs"),
        "--server",
        process.env.CHECK_URL,
        "--web-server",
        base,
        "--only",
        "remote",
        "--only",
        "remote-chat",
        "--evidence",
      ],
      { cwd: web, windowsHide: true, timeout: 90_000 },
    );
  }
} finally {
  server.kill();
}
