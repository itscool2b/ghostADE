/**
 * Scripted checks of Ghost's two looks (`?preview=settings&page=appearance`, and in each look
 * `?preview=plan`, `?preview=permission`, `?preview=new` and `?preview=settings&page=agents`).
 * Settings > Appearance shows Light and Dark as two pictures and a switch that follows the computer:
 * a click or an arrow key applies a look at once, a reload keeps it, and a save that fails gives the
 * saved one back. The chat's busiest surfaces, New chat's stage and Settings > Agents pass axe in both,
 * contrast included. In Chromium the painted dots of a page of Settings, a chat, a menu, a dialog, a
 * request and a meter are read in Windows' high contrast.
 * Usage: node scripts/check-appearance.mjs (CHECK_URL names a server to use).
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import AxeBuilder, { settled } from "./audit.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const LOOKS = ["light", "dark"];

/** Where each chat preview has drawn its busiest surface. */
const VIEWS = {
  plan: (page) => page.getByRole("button", { name: "Accept plan" }).waitFor(),
  permission: (page) => page.getByRole("button", { name: /Allow/ }).first().waitFor(),
  // New chat's stage: the message box first, the agent, folder and Chat or Terminal chips under it.
  new: (page) => page.getByRole("textbox", { name: "First message" }).waitFor(),
  // Settings > Agents: the agents joining Ghost, above their rows.
  "settings&page=agents": (page) => page.getByTestId("agent-connect").first().waitFor(),
};

export async function checkAppearance(browser, url, out, engine) {
  const errors = [];
  for (const computer of LOOKS) await checkChoice(browser, url, out, engine, computer, errors);
  for (const look of LOOKS) await checkSurfaces(browser, url, out, engine, look, errors);
  assert.deepEqual(errors, []);
  if (engine === "chromium") await checkContrast(browser, url, out);
}

/** A tab on a computer that is light or dark. */
async function openTab(browser, computer, errors) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: computer,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  patience(page);
  uncaught(page, errors);
  return { context, page };
}

async function audit(page, label, tags) {
  await settled(page);
  const builder = new AxeBuilder({ page });
  const { violations } = await (tags ? builder.withTags(tags) : builder).analyze();
  assert.deepEqual(
    violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
    ),
    [],
    label,
  );
}

/** Settings > Appearance, on a computer that is light or dark. */
async function checkChoice(browser, url, out, engine, computer, errors) {
  const other = computer === "light" ? "dark" : "light";
  const { context, page } = await openTab(browser, computer, errors);
  const what = (said) => `${engine}, a ${computer} computer: ${said}`;
  try {
    const pictures = page.getByTestId("settings-appearance");
    const follow = page.getByTestId("settings-appearance-follow");
    const radio = (look) => page.getByTestId(`appearance-${look}`).getByRole("radio");
    // The pictures are disabled until the saved preferences arrive.
    const loaded = () =>
      page.waitForFunction(
        () => document.querySelector('[data-testid="settings-appearance"]')?.disabled === false,
      );
    /** What the window wears, what is marked and what is saved, once all three say so. */
    const is = async (look, saved, said) => {
      try {
        await page.waitForFunction(
          ([look, saved]) =>
            document.documentElement.dataset.theme === look &&
            document.querySelector(`[data-testid="appearance-${look}"] input`).checked &&
            document.querySelector('[data-testid="settings-appearance-follow"]').checked ===
              (saved === "system") &&
            window.settingsFixture.appearance() === saved,
          [look, saved],
          { timeout: 5_000 },
        );
      } catch {
        const got = await page.evaluate(() => ({
          worn: document.documentElement.dataset.theme,
          marked: document.querySelector('[data-testid="settings-appearance"] input:checked')
            ?.value,
          follows: document.querySelector('[data-testid="settings-appearance-follow"]').checked,
          saved: window.settingsFixture.appearance(),
        }));
        assert.fail(`${what(said)}: not ${look} and ${saved} but ${JSON.stringify(got)}`);
      }
    };

    // Without a look in its address the preview keeps what is chosen, and starts with the computer's.
    await page.goto(`${url}/?preview=settings&page=appearance`);
    await loaded();
    assert.deepEqual(
      await pictures.getByRole("radio").evaluateAll((items) => items.map((item) => item.value)),
      LOOKS,
      what("two looks, light first"),
    );
    for (const [look, name] of [
      ["light", "Light"],
      ["dark", "Dark"],
    ])
      assert.equal(
        await pictures.getByRole("radio", { name, exact: true }).getAttribute("value"),
        look,
      );
    await is(computer, "system", "it follows the computer");
    await audit(page, what("Appearance"));

    // The computer turns, and Ghost with it; then it is told to stay.
    await page.emulateMedia({ colorScheme: other });
    await is(other, "system", "the computer turned");
    await audit(page, what("Appearance after the computer turned"));
    await page.emulateMedia({ colorScheme: computer });
    await is(computer, "system", "the computer turned back");
    await page.getByTestId(`appearance-${computer}`).click();
    await is(computer, computer, "a press on the look it wears keeps it for good");
    await page.emulateMedia({ colorScheme: other });
    await is(computer, computer, "a look that was chosen stays");
    await page.emulateMedia({ colorScheme: computer });

    // A click applies the look at once, and so does an arrow key, with focus kept on it, even while
    // a slow save is in flight; the last one chosen is the one saved.
    await page.getByTestId(`appearance-${other}`).click();
    await is(other, other, "a click");
    await settled(page);
    await page.screenshot({ path: resolve(out, `${engine}-appearance-${other}.png`) });
    await page.evaluate(() => sessionStorage.setItem("settings-slow-save", "yes"));
    await radio(other).focus();
    for (const look of [computer, other, computer]) {
      // Not round the end: WebKit stops there.
      await page.keyboard.press(look === "light" ? "ArrowLeft" : "ArrowRight");
      await page.locator(`html[data-theme="${look}"]`).waitFor({ timeout: 1_000 });
      assert.equal(
        await radio(look).evaluate((item) => item === document.activeElement),
        true,
        what(`focus stays on ${look}`),
      );
    }
    await is(computer, computer, "the last arrow is what is saved");
    await page.evaluate(() => sessionStorage.removeItem("settings-slow-save"));

    // The choice survives a reload.
    await page.getByTestId(`appearance-${other}`).click();
    await is(other, other, "a click before a reload");
    await page.reload();
    await loaded();
    await is(other, other, "after a reload");

    // A save that fails returns to the saved look, beside the error; the next one clears it.
    await page.evaluate(() => sessionStorage.setItem("settings-fail-save", "yes"));
    await page.getByTestId(`appearance-${computer}`).click();
    await page.getByRole("alert").filter({ hasText: "Preferences could not be saved" }).waitFor();
    await is(other, other, "a save that failed");
    await page.evaluate(() => sessionStorage.removeItem("settings-fail-save"));
    await follow.click();
    await is(computer, "system", "it follows again");
    await page.getByRole("alert").waitFor({ state: "hidden" });
    await follow.click();
    await is(computer, computer, "it stops following and keeps what it wears");
  } finally {
    await context.close();
  }
}

/** The chat's busiest surfaces (a plan and an approval), New chat's stage and Settings > Agents. */
async function checkSurfaces(browser, url, out, engine, look, errors) {
  const { context, page } = await openTab(browser, look, errors);
  try {
    for (const [view, ready] of Object.entries(VIEWS)) {
      await page.goto(`${url}/?preview=${view}&theme=${look}`);
      await ready(page);
      assert.equal(await page.locator("html").getAttribute("data-theme"), look);
      // A chat preview is one pane, audited as check-chat does.
      await audit(page, `${engine} ${look} ${view}`, ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
      if (view === "plan")
        await page.screenshot({ path: resolve(out, `${engine}-${look}-plan.png`) });
    }
  } finally {
    await context.close();
  }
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
  const { checkEngines } = await import("./engines.mjs");
  const out = fileURLToPath(new URL("../../../target/appearance-browser/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, browserType] of checkEngines()) {
    const browser = await browserType.launch();
    try {
      await checkAppearance(browser, await previewUrl(), out, engine);
      console.log(
        `${engine}: the two looks, their choice by hand and by key, and their accessibility passed`,
      );
    } finally {
      await browser.close();
    }
  }
}
