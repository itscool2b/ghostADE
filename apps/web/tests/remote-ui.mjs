// The paired browser's presentation over a synthetic host. No native profile or live relay.
// Chromium and WebKit, or the engines named: node tests/remote-ui.mjs firefox
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

const web = fileURLToPath(new URL("../", import.meta.url));
const out = fileURLToPath(new URL("../../../target/remote-chat-browser/", import.meta.url));
await mkdir(out, { recursive: true });
const engines = { chromium, webkit, firefox };
const asked = process.argv.length > 2 ? process.argv.slice(2) : ["chromium", "webkit"];
for (const name of asked) assert.ok(engines[name], `There is no engine ${name}`);
const icons = fileURLToPath(new URL("../../desktop/src-tauri/icons/", import.meta.url));
/**
 * Pictures to add, as bytes. By its path WebKit on Windows refuses one whose time is a whole second,
 * as in an unpacked archive: it rounds the time anew at each look and finds the file changed.
 */
const pictures = (names) =>
  Promise.all(
    names.map(async (name) => ({
      name,
      mimeType: "image/png",
      buffer: await readFile(join(icons, name)),
    })),
  );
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
  page.setDefaultTimeout(30_000);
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
  /** What moves a screen or a sheet in has set it down. */
  const settled = (selector) =>
    page.waitForFunction(
      (selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box && box.left >= 0 && box.bottom <= innerHeight + 0.5;
      },
      selector,
      { polling: 50 },
    );
  try {
    // Before anything is paired: Ghost's own theme, as light or as dark as the phone is, whatever
    // theme a computer would bring.
    await page.goto(`${base}remote?fixture&view=unpaired`, { timeout: 45_000 });
    await page.getByRole("heading", { name: "Reach your computer from here." }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Ghost ADE" }).getAttribute("href"), "/");
    assert.equal(
      await page.locator(".remote").evaluate((node) => getComputedStyle(node).backgroundColor),
      appearance === "light" ? "rgb(255, 255, 255)" : "rgb(8, 9, 11)",
    );
    await shot("unpaired");

    // The list, a sheet that rises and goes back down, and a chat that comes in and goes back.
    await page.goto(`${base}remote?fixture&theme=${theme}&appearance=${appearance}`);
    const start = page.getByRole("button", { name: "New chat" });
    await start.waitFor();
    await shot("list");
    // By the keyboard: a press with the pointer leaves the focus where it was in Safari.
    await start.press("Enter");
    const sheet = page.getByRole("dialog", { name: "New chat" });
    await sheet.waitFor();
    await settled(".remote-dialog");
    await shot("new-chat");
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.ok(await start.evaluate((node) => node === document.activeElement), "focus goes back");
    await page.getByRole("button", { name: /Tighten the hero spacing/ }).click();
    await page.getByRole("heading", { name: "Tighten the hero spacing" }).waitFor();
    const field = page.getByRole("textbox", { name: "Message" });
    await field.fill("Now check it in Safari.");
    const send = page.getByRole("button", { name: "Send", exact: true });
    assert.equal(
      await send.evaluate((node) => {
        const probe = document.createElement("i");
        probe.style.backgroundColor = "var(--g-accent)";
        node.append(probe);
        node.style.transition = "none";
        const same =
          getComputedStyle(probe).backgroundColor === getComputedStyle(node).backgroundColor;
        probe.remove();
        return same;
      }),
      true,
      "Send wears the theme's mark",
    );
    await shot("typed");
    await page.getByRole("button", { name: "All chats" }).click();
    await start.waitFor();
    await settled(".remote-list-screen");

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

/**
 * The sheets on the smallest phone and on one held on its side: every choice is in sight at once,
 * an agent's name is read whole, and a picture that was just added is not under the buttons.
 */
async function small(browser, name) {
  for (const [width, height] of [
    [320, 568],
    [844, 390],
  ]) {
    const at = `${name} ${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === host ? route.continue() : route.abort(),
    );
    try {
      await page.goto(`${base}remote?fixture&view=chat-idle`, { timeout: 45_000 });
      await page.getByRole("button", { name: "Model and agent" }).click();
      const choices = page.getByRole("dialog", { name: "Model and agent" });
      await choices.getByRole("combobox", { name: "Thinking" }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const held = await choices.evaluate((sheet) => ({
        hidden: sheet.scrollHeight - sheet.clientHeight,
        cut: [...sheet.querySelectorAll("select")].flatMap((field) => {
          const style = getComputedStyle(field);
          const pen = document.createElement("canvas").getContext("2d");
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const words = field.selectedOptions[0].text;
          const room =
            field.clientWidth -
            Number.parseFloat(style.paddingLeft) -
            Number.parseFloat(style.paddingRight);
          return pen.measureText(words).width > room ? [words] : [];
        }),
      }));
      assert.ok(held.hidden <= 1, `${at}: ${held.hidden}px of the choices are out of sight`);
      assert.deepEqual(held.cut, [], `${at}: a choice is cut`);

      await page.goto(`${base}remote?fixture`, { timeout: 45_000 });
      await page.getByRole("button", { name: "New chat" }).click();
      const start = page.getByRole("dialog", { name: "New chat" });
      await start
        .locator("input[type=file]")
        .setInputFiles(await pictures(["128x128.png", "128x128@2x.png"]));
      await start.getByRole("img").nth(1).waitFor();
      const sight = () =>
        start.evaluate((sheet) => {
          const foot = sheet.querySelector(".remote-dialog-actions").getBoundingClientRect();
          const last = sheet.querySelector(".remote-photos li:last-child").getBoundingClientRect();
          return Math.round(foot.top - last.bottom);
        });
      const deadline = Date.now() + 10_000;
      while ((await sight()) < 0 && Date.now() < deadline) await page.waitForTimeout(50);
      assert.ok((await sight()) >= 0, `${at}: an added picture is ${-(await sight())}px under`);
    } finally {
      await context.close();
    }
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
  // Every look at once: each has a window of its own, and most of the time goes into waiting.
  await Promise.all(
    asked.map(async (name) => {
      const browser = await engines[name].launch();
      try {
        const themes = name === "chromium" ? ["aura", "obsidian", "claude"] : ["aura"];
        const looks = themes.flatMap((theme) =>
          ["dark", "light"].map((appearance) => [theme, appearance]),
        );
        await Promise.all([
          ...looks.map(async ([theme, appearance]) => {
            await inspect(browser, name, theme, appearance);
            console.log(`Remote chat: ${name} ${theme} ${appearance} passed`);
          }),
          small(browser, name).then(() => console.log(`Remote chat: ${name} small passed`)),
        ]);
      } finally {
        await browser.close();
      }
    }),
  );
} finally {
  server.kill();
}
