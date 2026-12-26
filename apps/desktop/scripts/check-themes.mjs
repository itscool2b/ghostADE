/**
 * Scripted theme checks (`?preview=settings`, `?preview=plan`, `?preview=permission`,
 * `?preview=new`, `?preview=settings&page=agents`). The gallery lists Ghost and its colorways, the
 * classics (Gruvbox), then one theme per agent, each named by its theme alone; a click or an arrow key applies a theme at
 * once, a reload keeps it, and Ghost sets no palette. The drawn window follows the theme the
 * pointer is on. Every theme then passes axe, contrast included, over the chat's busiest surfaces,
 * New chat's stage and Settings > Agents, in both appearances. In Chromium the painted dots of a
 * page of Settings, a chat, a menu, a dialog, a request and a meter are read in Windows' high contrast.
 * Usage: node scripts/check-themes.mjs (CHECK_URL defaults to http://localhost:1448).
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { patience } from "./patience.mjs";
import { uncaught } from "./uncaught.mjs";

/** What Settings lists, in order: the saved name, then the name a person reads. */
const THEMES = [
  ["aura", "Ghost"],
  ["void", "Void"],
  ["bone", "Bone"],
  ["obsidian", "Obsidian"],
  ["moss", "Moss"],
  ["orchid", "Orchid"],
  ["gruvbox", "Gruvbox"],
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["grok", "Grok Build"],
  ["pi", "Pi"],
  ["antigravity", "Antigravity"],
  ["cursor", "Cursor"],
  ["opencode", "OpenCode"],
  ["oh_my_pi", "oh-my-pi"],
  ["hermes", "Hermes"],
];

/** Where each chat preview has drawn its busiest surface. */
const VIEWS = {
  plan: (page) => page.getByRole("button", { name: "Accept plan" }).waitFor(),
  permission: (page) => page.getByRole("button", { name: /Allow/ }).first().waitFor(),
  // New chat's stage: the message box first, the agent, folder and Chat or Terminal chips under it.
  new: (page) => page.getByRole("textbox", { name: "First message" }).waitFor(),
  // Settings > Agents: the agents joining Ghost, above their rows.
  "settings&page=agents": (page) => page.getByTestId("agent-connect").first().waitFor(),
};

// A new palette repaints every control; audit once every finite transition has ended.
const settled = (page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );

export async function checkThemes(browser, url, out, engine) {
  for (const appearance of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: appearance,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      patience(page);
      const errors = [];
      uncaught(page, errors);
      const palette = async (on = page) =>
        (await on.locator("html").getAttribute("data-palette")) ?? "aura";
      // Settings is a whole page; a chat preview is one pane, audited as check-chat does.
      const audit = async (label, tags, on = page) => {
        await settled(on);
        const builder = new AxeBuilder({ page: on });
        const { violations } = await (tags ? builder.withTags(tags) : builder).analyze();
        assert.deepEqual(
          violations.map(
            (violation) =>
              `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
          ),
          [],
          `${engine} ${appearance} ${label}`,
        );
      };

      await page.goto(`${url}/?preview=settings&theme=system&page=appearance`);
      const gallery = page.getByTestId("settings-themes");
      // Loaded: the gallery is disabled until the saved preferences arrive.
      const loaded = () =>
        page.waitForFunction(
          () => document.querySelector('[data-testid="settings-themes"]')?.disabled === false,
        );
      await loaded();
      assert.equal(await page.locator("html").getAttribute("data-theme"), appearance);
      const radio = (name) => gallery.getByRole("radio", { name, exact: true });
      // The gallery shows a choice once React has rendered it, which can be a frame later.
      const chosen = (id) =>
        page.waitForFunction(
          (want) =>
            document.querySelector(`[data-testid="settings-themes"] input[value="${want}"]`)
              ?.checked === true,
          id,
        );
      assert.deepEqual(
        await gallery.getByRole("radio").evaluateAll((items) => items.map((item) => item.value)),
        THEMES.map(([id]) => id),
      );
      // Each choice is named by its theme alone, never by its mark's "Claude Code, Idle".
      for (const [id, name] of THEMES) assert.equal(await radio(name).getAttribute("value"), id);
      // A fresh profile starts on the default, Ghost (owner, 25 November 2026, as Main): the base
      // palette, saved as "aura", which names no palette of its own.
      await chosen("aura");
      assert.equal(await page.locator("html").getAttribute("data-palette"), null);
      await gallery.scrollIntoViewIfNeeded();
      await settled(page);
      await gallery.screenshot({ path: resolve(out, `${engine}-${appearance}-gallery.png`) });

      // The drawn window shows the chosen theme, and the one the pointer rests on while it does.
      const stage = gallery.locator(".theme-stage");
      // The stage is drawn a render after the pointer moves, so each name (in the caption under
      // it) is waited for.
      const drawn = (name) =>
        gallery
          .locator(".theme-preview-caption .theme-stage-name", { hasText: new RegExp(`^${name}$`) })
          .waitFor();
      assert.equal(await stage.getAttribute("aria-hidden"), "true");
      await drawn("Ghost");
      await gallery.getByTestId("theme-obsidian").hover();
      await drawn("Obsidian");
      assert.equal(await palette(), "aura", "looking at a theme does not choose it");
      await page.mouse.move(0, 0);
      await drawn("Ghost");

      // A click applies the theme at once, and the page stays accessible in every one.
      for (const [id] of THEMES) {
        await gallery.getByTestId(`theme-${id}`).click();
        await page.waitForFunction(
          (want) => (document.documentElement.dataset.palette ?? "aura") === want,
          id,
        );
        await chosen(id);
        await audit(`settings ${id}`);
        // A classic is worn whole: Gruvbox repaints the terminal, status and every kind of code.
        if (id === "gruvbox") {
          const token = (name) =>
            page.evaluate(
              (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
              name,
            );
          assert.equal(
            await token("--g-ansi-red"),
            "#cc241d",
            `${engine} ${appearance} gruvbox ansi`,
          );
          assert.equal(await token("--g-code-type"), appearance === "dark" ? "#fabd2f" : "#946010");
          assert.equal(await token("--g-green"), appearance === "dark" ? "#b8bb26" : "#67630c");
        }
      }
      await settled(page);
      await gallery.screenshot({
        path: resolve(out, `${engine}-${appearance}-gallery-hermes.png`),
      });

      // Arrow keys run through the themes, each painting at once with focus kept on it, even
      // while a slow save is in flight; the last one chosen is the one saved.
      const saved = () => page.evaluate(() => window.settingsFixture.theme());
      const focused = (name) => radio(name).evaluate((item) => item === document.activeElement);
      await page.evaluate(() => sessionStorage.setItem("settings-slow-save", "yes"));
      await radio("Hermes").focus();
      for (const [id, name] of [
        ["oh_my_pi", "oh-my-pi"],
        ["opencode", "OpenCode"],
        ["cursor", "Cursor"],
      ]) {
        await page.keyboard.press("ArrowLeft");
        assert.equal(await palette(), id);
        await chosen(id);
        assert.equal(await focused(name), true, `focus stays on ${name}`);
      }
      await page.waitForFunction(() => window.settingsFixture.theme() === "cursor");
      await settled(page);
      assert.equal(await palette(), "cursor");
      assert.equal(await focused("Cursor"), true);
      await page.evaluate(() => sessionStorage.removeItem("settings-slow-save"));

      // The choice survives a reload, as the appearance does.
      await page.reload();
      await loaded();
      assert.equal(await palette(), "cursor");
      await chosen("cursor");

      // A save that fails returns to the saved theme, beside the error.
      await page.evaluate(() => sessionStorage.setItem("settings-fail-save", "yes"));
      await gallery.getByTestId("theme-grok").click();
      await page.getByRole("alert").filter({ hasText: "Preferences could not be saved" }).waitFor();
      assert.equal(await palette(), "cursor");
      await chosen("cursor");
      assert.equal(await saved(), "cursor");
      await page.evaluate(() => sessionStorage.removeItem("settings-fail-save"));

      // Back to Ghost clears the palette and the error.
      await gallery.getByTestId("theme-aura").click();
      await page.waitForFunction(() => document.documentElement.dataset.palette === undefined);
      await chosen("aura");
      await page.getByRole("alert").waitFor({ state: "hidden" });
      assert.equal(await saved(), "aura");

      // Every theme over the chat's busiest surfaces (a plan to review and an approval), New chat's
      // stage and Settings > Agents. Each theme gets a fresh page: one page loading every view's
      // modules from the dev server 80 times ran Chromium out of resources
      // (net::ERR_INSUFFICIENT_RESOURCES) and drew nothing.
      await page.close();
      for (const [id] of THEMES) {
        const themed = await context.newPage();
        patience(themed);
        uncaught(themed, errors);
        try {
          for (const [view, ready] of Object.entries(VIEWS)) {
            await themed.goto(`${url}/?preview=${view}&theme=${appearance}&palette=${id}`);
            await ready(themed);
            assert.equal(await palette(themed), id, `${view} paints ${id}`);
            await audit(`${view} ${id}`, ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], themed);
            if (view === "plan" && (id === "claude" || id === "grok"))
              await themed.screenshot({
                path: resolve(out, `${engine}-${appearance}-plan-${id}.png`),
              });
          }
        } finally {
          await themed.close();
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  if (engine === "chromium") await checkContrast(browser, url, out);
}

/**
 * What of a list of asks a page does not show, read from its dots as painted: `edge`, a line round a
 * part; `ink` and `words`, a sign or words that stand out from their ground, in the part's middle,
 * clear of its edge and round corners; `apart`, a part whose ground stands out from another's. By
 * WCAG's contrast: 4.5 for words, 3 for the rest.
 */
async function unseen(page, asks) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, asks }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const { width, height } = image;
      const pen = Object.assign(document.createElement("canvas"), { width, height }).getContext(
        "2d",
      );
      pen.drawImage(image, 0, 0);
      const boxOf = (selector) => {
        const { x, y, right, bottom } = document.querySelector(selector).getBoundingClientRect();
        const [left, top] = [Math.round(x), Math.round(y)];
        return [left, top, Math.round(right) - left, Math.round(bottom) - top];
      };
      const middleOf = (selector) => {
        const [x, y, w, h] = boxOf(selector);
        const by = Math.round(Math.min(w, h) / 5);
        return [x + by, y + by, w - 2 * by, h - 2 * by];
      };
      const dotsIn = (...box) => {
        const { data } = pen.getImageData(...box);
        return Array.from({ length: data.length / 4 }, (_, at) => data.slice(at * 4, at * 4 + 3));
      };
      const light = (dot) => {
        const [red, green, blue] = [...dot].map((part) =>
          part <= 10 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4,
        );
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const contrast = (one, other) => {
        const [low, high] = [light(one), light(other)].sort((a, b) => a - b);
        return (high + 0.05) / (low + 0.05);
      };
      const best = (dots, ground) => Math.max(...dots.map((dot) => contrast(dot, ground)));
      const groundOf = (dots) => {
        const seen = new Map();
        for (const dot of dots) seen.set(`${dot}`, (seen.get(`${dot}`) ?? 0) + 1);
        const [most] = [...seen].sort((a, b) => b[1] - a[1])[0];
        return most.split(",").map(Number);
      };
      /** The faintest of a part's four sides: a step to each side of where its edge is, inwards. */
      const edgeOf = (selector) => {
        const [x, y, w, h] = boxOf(selector);
        const along = (from, length) =>
          [0.25, 0.5, 0.75].map((at) => from + Math.round(length * at));
        const sides = [
          along(y, h).map((at) => dotsIn(x - 2, at, 6, 1)),
          along(y, h).map((at) => dotsIn(x + w - 4, at, 6, 1).reverse()),
          along(x, w).map((at) => dotsIn(at, y - 2, 1, 6)),
          along(x, w).map((at) => dotsIn(at, y + h - 4, 1, 6).reverse()),
        ];
        return Math.min(
          ...sides.map((places) => Math.max(...places.map((dots) => best(dots, dots.at(-1))))),
        );
      };
      return asks.flatMap(([ask, name, selector, other]) => {
        const least = ask === "words" ? 4.5 : 3;
        const middle = dotsIn(...middleOf(selector));
        const got = {
          edge: () => edgeOf(selector),
          apart: () => contrast(...[selector, other].map((one) => groundOf(dotsIn(...boxOf(one))))),
          ink: () => best(middle, groundOf(middle)),
          words: () => best(middle, groundOf(middle)),
        }[ask]();
        return got >= least ? [] : [`${name} (${ask}): ${got.toFixed(1)}`];
      });
    },
    { png, asks },
  );
}

/**
 * Windows' high contrast (a contrast theme) paints words, lines and grounds in the person's few
 * colours and draws no shadow and no fill of ours. What is on, what is chosen and what acts still
 * stand out there, and a pane, a card, a menu, a dialog and a tip have an edge. In its white and its
 * black, the last with the app's own theme the other way round. Only Chromium imitates it.
 */
async function checkContrast(browser, url, out) {
  for (const [colorScheme, theme] of [
    ["light", "light"],
    ["dark", "dark"],
    ["dark", "light"],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme,
      forcedColors: "active",
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      patience(page);
      const label = `${colorScheme}, the app ${theme}`;
      const missing = [];
      const look = async (name, asks) => {
        await settled(page);
        await page.screenshot({
          path: resolve(out, `contrast-${colorScheme}-${theme}-${name}.png`),
        });
        missing.push(...(await unseen(page, asks)));
      };

      await page.goto(`${url}/?preview=settings&page=general&theme=${theme}`);
      await page.getByRole("switch").first().waitFor();
      const [on, off] = [".g-switch:checked", ".g-switch:not(:checked, :disabled)"];
      const [here, there] = ["[aria-current]", ":not([aria-current])"].map(
        (one) => `.settings-sidebar nav button${one}`,
      );
      const [chosen, other] = [":has(:checked)", ":not(:has(:checked))"].map(
        (one) => `.g-segment${one}`,
      );
      await look("settings", [
        ["apart", "a switch that is on", on, off],
        ["ink", "the knob of a switch that is on", on],
        ["ink", "the knob of a switch that is off", off],
        ["edge", "a switch that is off", off],
        ["apart", "the page you are on, in Settings' list", here, there],
        ["words", "the name of the page you are on", here],
        ["apart", "a chosen segment", chosen, other],
        ["words", "the words of a chosen segment", chosen],
        ["edge", "a card", ".g-card"],
      ]);

      await page.goto(`${url}/?preview=settled&theme=${theme}`);
      await page.locator(".chat-composer .g-textarea").fill("Run the tests");
      const [open, shut] = [true, false].map((one) => `.chat-row[aria-current="${one}"]`);
      await look("chat", [
        ["edge", "the pane", ".chat-main"],
        ["edge", "the message box", ".chat-composer"],
        ["apart", "Send", ".chat-send", ".chat-composer"],
        ["ink", "Send's arrow", ".chat-send"],
        ["apart", "the open chat", open, shut],
        ["words", "the open chat's name", open],
      ]);

      await page.locator('summary[aria-label*="Access level"]').click();
      const menu = ".chat-popover[open]";
      await page.locator(`${menu} .picker-choices`).waitFor();
      const [taken, free] = [true, false].map((one) => `${menu} [aria-pressed="${one}"]`);
      await look("menu", [
        ["edge", "a menu", `${menu} .chat-popover-panel`],
        ["apart", "the chosen entry of a menu", taken, free],
        ["words", "the words of a chosen entry", taken],
      ]);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+k");
      await page.locator("dialog[open]:not([data-waits])").waitFor();
      await look("dialog", [["edge", "a dialog", "dialog[open]"]]);

      await page.goto(`${url}/?preview=permission&theme=${theme}`);
      const [dock, needy] = [".chat-permission-dock", ".chat-row:has(.g-status-dot)"];
      const [acts, quiet] = [":is", ":not"].map(
        (one) => `${dock} .g-button${one}(.g-button-primary)`,
      );
      await page.locator(acts).waitFor();
      await look("request", [
        ["edge", "a request", dock],
        ["apart", "the dot of a request", ".chat-attention-mark .g-status-dot", dock],
        ["apart", "the dot of a chat that needs you", `${needy} .g-status-dot`, needy],
        ["apart", "the button that acts", acts, quiet],
        ["words", "the words of the button that acts", acts],
      ]);

      await page.goto(`${url}/?preview=accounts&theme=${theme}`);
      const meter = 'progress.g-meter[value="64"]';
      await page.locator(meter).first().waitFor();
      await look("meter", [["ink", "how much is used", meter]]);
      assert.deepEqual(missing, [], `high contrast (${label}) does not show`);
    } finally {
      await context.close();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { chromium, webkit } = await import("playwright");
  const out = fileURLToPath(new URL("../../../target/themes-browser/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
    const browser = await browserType.launch();
    try {
      await checkThemes(browser, process.env.CHECK_URL ?? "http://localhost:1448", out, engine);
      console.log(
        `${engine}: the theme gallery, keyboard, persistence and every theme's accessibility passed in both appearances`,
      );
    } finally {
      await browser.close();
    }
  }
}
