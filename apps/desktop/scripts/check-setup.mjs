/**
 * Browser fixture evidence for setup (`?preview=setup`), the first minute with Ghost: the production
 * components on invented answers, in Chromium and WebKit. No native window, no agent and no vendor
 * command.
 *
 * The four steps are walked through with reduced motion, by the pointer and by the keyboard: a reload
 * in the middle, a save that fails, an assistant linked, a phone offered, a repository cloned. The look
 * is chosen on the first page and turns the window at once. While a step is saved nothing looks
 * different for 300 ms, and no other press is taken. In the picture no words lie on a tile, however
 * many agents there are. With motion, an agent that flies in lies over what it passes, the first
 * launch draws the ghost while the page already works, the ghost lands where the page keeps its place,
 * its name comes out from behind it, and it is handed on where it last stood when setup closes. The
 * window setup opens (`?preview=first-run`) is filmed frame by frame: there is one ghost in every
 * one, all the way home to the sidebar's foot.
 * Usage: node scripts/check-setup.mjs [--server URL] [--engines chromium,webkit] [--only motion,window]
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { chromium, webkit } from "playwright";
import { LOCKUP } from "../../../packages/ui/src/graphite/logoPaths.ts";
import { choose, chosen, labels, offered } from "./choose.mjs";
import { patience } from "./patience.mjs";
import { told } from "./told.mjs";
import { uncaught } from "./uncaught.mjs";

const PARTS = [
  "walk",
  "saving",
  "look",
  "fullest",
  "flights",
  "clone",
  "motion",
  "name",
  "window",
  "projects",
];
const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: "chromium,webkit" },
    only: { type: "string", default: PARTS.join() },
  },
});
const parts = values.only.split(",");
assert.deepEqual(
  parts.filter((part) => !PARTS.includes(part)),
  [],
  `the parts are ${PARTS.join(", ")}`,
);
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/setup-browser");
// The fixture suite hands its own server over in CHECK_URL; alone, this check starts one.
const given = values.server ?? process.env.CHECK_URL;
const url = (given ?? "http://127.0.0.1:1463").replace(/\/$/, "");
const require = createRequire(import.meta.url);
let server;
let serverOutput = "";

async function ready() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server && server.exitCode !== null) break;
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The preview server did not start.\n${serverOutput}`);
}

// Sheets fade in and controls settle their colours; audit only once every finite animation ends.
const settled = (page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );

/** Everything one engine is asked. `errors` holds what the pages threw, and stays empty. */
class Setup {
  constructor(engine, browser) {
    this.engine = engine;
    this.browser = browser;
    this.errors = [];
  }

  /** A profile of its own that reaches nothing beyond this computer. */
  async profile(options = {}) {
    const context = await this.browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      ...options,
    });
    const host = new URL(url).hostname;
    await context.route("**/*", (route) =>
      new URL(route.request().url()).hostname === host ? route.continue() : route.abort(),
    );
    return context;
  }

  async page(context) {
    const page = await context.newPage();
    patience(page);
    uncaught(page, this.errors);
    return page;
  }

  picture(page, name) {
    return page.screenshot({ path: resolve(out, `${this.engine}-${name}.png`) });
  }

  async accessible(page, what) {
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).analyze()).violations,
      [],
      `${this.engine} ${what} accessibility`,
    );
  }

  /** Setup looks for agents; it never starts one, asks a vendor or updates anything. */
  async noVendorCalls(page) {
    assert.deepEqual(
      await page.evaluate(() =>
        window.setupFixture
          .methods()
          .filter((name) =>
            ["agentAuthStatus", "agentUpdate", "chatCreate", "send", "start"].includes(name),
          ),
      ),
      [],
    );
  }

  /**
   * There is one ghost, and it stands on the place the page keeps for it. The box it lives in is a
   * plain one: as an item of a grid or a flex row, each of its frames would lay out the whole page.
   */
  async ghost(page, where) {
    const seen = await page
      .waitForFunction(() => {
        const ghosts = document.querySelectorAll(".setup-shell .g-ghost");
        const perch = document.querySelector(".setup-shell [data-perch]")?.getBoundingClientRect();
        const stands = document.querySelector('[data-testid="setup-ghost"]:not([data-away])');
        const box = stands?.getBoundingClientRect();
        if (!perch || !box || ghosts.length === 0) return false;
        const away = Math.max(
          Math.abs(box.left + box.width / 2 - perch.left - perch.width / 2),
          Math.abs(box.top + box.height / 2 - perch.top - perch.height / 2),
          Math.abs(box.width - perch.width),
        );
        return (
          away < 2 && {
            ghosts: ghosts.length,
            parent: getComputedStyle(ghosts[0].parentElement).display,
            box: { x: box.left + box.width / 2, y: box.top + box.height / 2, size: box.width },
          }
        );
      })
      .then((handle) => handle.jsonValue());
    assert.equal(seen.ghosts, 1, `${this.engine}: ${where} has one ghost`);
    assert.equal(seen.parent, "block", `${this.engine}: ${where} keeps the ghost in a plain box`);
    return seen.box;
  }

  /** The column, the top row and Skip setup stay clear of each other, and nothing old is drawn. */
  async layout(page, where) {
    const layout = await page.evaluate(() => {
      const box = (node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      };
      const count = (selector) => document.querySelectorAll(selector).length;
      return {
        window: { width: innerWidth, height: innerHeight },
        column: box(document.querySelector(".setup-column")),
        heading: box(document.querySelector(".setup-heading")),
        top: box(document.querySelector(".setup-top")),
        skip: box(document.querySelector(".setup-skip")),
        creatures: count(".g-swimmer, .g-creature, .g-shallows"),
        dither: count(".g-dither, canvas"),
        wings: count('.setup-shell [class*="wing"], .setup-intro'),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    const { window, column, heading, top, skip } = layout;
    const say = (what) => `${this.engine}: ${where} at ${window.width}x${window.height}: ${what}`;
    assert.equal(layout.creatures, 0, say("setup must not render aquatic decoration"));
    assert.equal(layout.dither, 0, say("setup still draws the dither field"));
    assert.equal(layout.wings, 0, say("setup still draws the wing"));
    assert.ok(
      Math.abs(column.left + column.right - window.width) <= 1,
      say("the column is not centred"),
    );
    assert.ok(
      heading.left >= column.left && heading.right <= column.right,
      say("the heading leaves the column"),
    );
    assert.ok(heading.top >= top.bottom, say("the heading runs under the top row"));
    assert.ok(skip.right <= window.width && skip.left >= 0, say("Skip setup is clipped"));
    assert.equal(layout.overflow, false, say("setup scrolls sideways"));
  }

  async resize(page, width, height) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((width) => innerWidth === width, width);
  }

  /* ----------------------------------------------------------------- the four steps, end to end */

  async walk() {
    const { engine } = this;
    const context = await this.profile();
    const page = await this.page(context);
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(`${url}/?preview=setup&theme=system`);
      await page.getByRole("button", { name: "Get started" }).waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      await this.layout(page, `welcome in ${theme}`);
      await this.accessible(page, `welcome in ${theme}`);
    }
    await page.goto(`${url}/?preview=setup`);
    await page.getByRole("button", { name: "Get started" }).waitFor();
    // The greeting is said in full, though the ghost in it is only a picture.
    await page.getByRole("heading", { name: "Welcome to Ghost ADE", exact: true }).waitFor();
    const steps = page.getByRole("navigation", { name: "Setup steps" });
    assert.deepEqual(await steps.getByRole("button").allTextContents(), [
      "Welcome",
      "Agents",
      "Project",
      "Extras",
    ]);
    assert.equal(await page.locator("[data-handoff]").count(), 0, "reduced motion has no flight");
    await page.waitForFunction(() => !document.querySelector("[data-cinematic]"));
    await this.ghost(page, "the first page");
    // Continuing accepts BASH.AI LLC's Terms of Service and Privacy Policy, linked in the line;
    // nothing is accepted by looking.
    const legal = page.getByTestId("setup-legal");
    assert.match(
      await legal.textContent(),
      /By continuing, you agree to Ghost’s Terms of Service and Privacy Policy\./,
    );
    assert.equal(
      await legal.getByRole("link", { name: "Terms of Service" }).getAttribute("href"),
      "https://onghost.dev/terms",
    );
    assert.equal(
      await legal.getByRole("link", { name: "Privacy Policy" }).getAttribute("href"),
      "https://onghost.dev/privacy",
    );
    assert.equal(await page.evaluate(() => localStorage.getItem("o7.legal.accepted")), null);
    await this.picture(page, "welcome");
    // The first page is whole in the window: at the size Ghost opens in and at its smallest.
    const whole = () =>
      page.locator(".setup-shell").evaluate((box) => box.scrollHeight <= box.clientHeight + 1);
    assert.ok(await whole(), `${engine}: the first page is whole at 1440x900`);
    await this.resize(page, 960, 640);
    await this.layout(page, "welcome");
    await this.ghost(page, "the first page in the smallest window");
    assert.ok(await whole(), `${engine}: the first page is whole at 960x640`);
    await this.picture(page, "compact");
    await this.resize(page, 1440, 900);
    await this.noVendorCalls(page);
    // The newly announced heading is focused. Enter advances without stealing input/form keys.
    await page.keyboard.press("Enter");
    // The heading follows detection: three fixture agents are installed, six are not.
    await page.getByRole("heading", { name: "Found 3 agents." }).waitFor();
    assert.equal(
      await page.evaluate(() => localStorage.getItem("o7.legal.accepted")),
      "2026-11-29",
      `${engine}: continuing accepted the Terms and Privacy`,
    );
    // What this computer has leads; every shown row is whole, inside the column and clear of the
    // next, and the six missing agents fold into one row.
    const rows = await page.evaluate(() => {
      const column = document.querySelector(".setup-column").getBoundingClientRect();
      return [...document.querySelectorAll(".setup-column .agent-row")].map((row) => {
        const rect = row.getBoundingClientRect();
        const name = row.querySelector(".agent-row-name strong");
        return {
          text: row.textContent,
          top: rect.top,
          bottom: rect.bottom,
          inside: rect.left >= column.left - 8 && rect.right <= column.right + 8,
          truncated: name.scrollWidth > name.clientWidth,
        };
      });
    });
    assert.equal(rows.length, 3, `${engine}: installed agents lead`);
    for (const [index, row] of rows.entries()) {
      assert.ok(row.inside && row.bottom > row.top, `${engine}: clipped ${row.text}`);
      assert.ok(!row.truncated, `${engine}: truncated ${row.text}`);
      for (const other of rows.slice(index + 1))
        assert.ok(row.bottom <= other.top, `${engine}: overlapping ${row.text} / ${other.text}`);
    }
    // The picture stands beside the form, at the smallest window too. It shows the agents found, and
    // a ring for every place whose step has not come.
    const map = page.getByTestId("setup-map");
    const tiles = (of) => map.locator(`[data-tile]${of}`).count();
    assert.equal(await map.getAttribute("data-focus"), "agents");
    assert.equal(await tiles('[data-group="agents"][data-state="joined"]'), 3);
    assert.equal(await tiles("[data-shut]"), 6, "four assistants, a phone and a project to come");
    await this.layout(page, "agents");
    await this.resize(page, 960, 640);
    const side = await map.boundingBox();
    assert.ok(
      side && side.x > 450 && side.y >= 0 && side.y + side.height <= 640,
      `${engine}: the setup picture stays beside the form`,
    );
    await this.layout(page, "agents");
    await this.ghost(page, "the picture in the smallest window");
    await this.resize(page, 1440, 900);
    await this.ghost(page, "the picture");
    await page.getByRole("button", { name: "Show 6 not installed" }).waitFor();
    // A row under the keyboard has its tile in the picture come forward, and only that one.
    const forward = () =>
      map
        .locator("[data-tile][data-hinted]")
        .evaluateAll((all) => all.map((tile) => tile.dataset.tile));
    assert.deepEqual(await forward(), []);
    await page.getByRole("button", { name: /Codex.*Installed/ }).focus();
    assert.deepEqual(await forward(), ["agent-codex"], `${engine}: the row's tile comes forward`);
    await page.locator(".setup-heading").focus();
    assert.deepEqual(await forward(), [], `${engine}: and goes back`);
    await page.getByRole("button", { name: /Claude Code.*Installed/ }).click();
    await this.noVendorCalls(page);
    await this.picture(page, "discovery");
    await this.accessible(page, "discovery");
    // Setup offers no account and no sign-in: the first project follows the agents.
    assert.equal(await page.getByRole("button", { name: "Open Account" }).count(), 0);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("heading", { name: "Add a first project." }).waitFor();
    assert.equal(await map.getAttribute("data-focus"), "project");
    assert.equal(await tiles('[data-group="agents"][data-state="joined"]'), 3);
    assert.equal(await tiles("[data-shut]"), 5, "the project's place has opened");
    await this.layout(page, "project");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("heading", { name: "Found 3 agents." }).waitFor();
    assert.equal(await tiles("[data-shut]"), 5, "a place that has opened stays open");
    await steps.getByRole("button", { name: "Extras, step 4 of 4" }).click();
    await page.getByRole("heading", { name: "Optional tools" }).waitFor();
    assert.equal(await map.getAttribute("data-focus"), "extras");
    assert.equal(await tiles("[data-shut]"), 0, "every place is open on the last page");
    await this.layout(page, "extras");
    assert.equal(await page.locator(".setup-extras [aria-expanded=false]").count(), 2);
    await page.getByRole("button", { name: /^Link an assistant/ }).click();
    assert.equal(await map.getAttribute("data-focus"), "bots");
    // The four assistants are named with their marks. Opening the dialog changes nothing.
    assert.equal(await page.locator(".setup-bots .remote-bot-pick .g-agent-mark").count(), 4);
    await page.getByTestId("setup-link-openclaw").click();
    const linking = page.getByRole("dialog", { name: "Link a bot" });
    assert.equal(await linking.getByRole("radio", { name: "OpenClaw" }).isChecked(), true);
    await page.keyboard.press("Escape");
    await linking.waitFor({ state: "detached" });
    const remoteCalls = () => page.evaluate(() => window.remoteFixture.calls());
    assert.deepEqual(await remoteCalls(), []);
    // A link made here shows as linked, on its button and in the picture.
    await page.getByTestId("setup-link-hermes").click();
    // The dialog's steps: the assistant, what it can do, what it may approve. Nothing is made
    // before the last one's Create link.
    await linking.getByRole("button", { name: "Next" }).click();
    await linking.getByRole("group", { name: "What it can do" }).waitFor();
    await linking.getByRole("button", { name: "Next" }).click();
    await linking.getByRole("group", { name: "What it may approve" }).waitFor();
    assert.deepEqual(await remoteCalls(), []);
    await linking.getByRole("button", { name: "Create link" }).click();
    await linking.getByRole("textbox", { name: "Lines for Hermes' config" }).waitFor();
    // The picture under the dialog waits, so the line is seen to run once the dialog is gone.
    assert.equal(await tiles('[data-group="bots"][data-state="joined"]'), 0);
    await linking.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: /^Hermes\s*Linked/ }).waitFor();
    assert.deepEqual(await remoteCalls(), ["enabled:true", "create-bot:Hermes"]);
    await settled(page);
    assert.ok(
      await page
        .locator(".setup-scroll")
        .evaluate((box) => box.scrollHeight <= box.clientHeight + 1),
      `${engine}: both optional tools fit when the assistant picker is open`,
    );
    await this.picture(page, "assistant");
    await this.accessible(page, "assistant");
    assert.equal(await tiles('[data-group="bots"][data-state="joined"]'), 1);
    // The other row opens Android setup. Only Accept and download may fetch it.
    await page.getByRole("button", { name: /^Test mobile apps/ }).click();
    assert.equal(await map.getAttribute("data-focus"), "phone");
    assert.equal(await page.getByTestId("setup-link-hermes").count(), 0);
    assert.match(
      await page.getByTestId("setup-phone-android").textContent(),
      /About 2\.5 GB from Google/,
    );
    await page.getByTestId("setup-phone-setup").click();
    await page.getByTestId("device-offer").waitFor();
    assert.equal(await page.locator(".setup-column .g-button-primary").count(), 1);
    assert.match(await page.getByTestId("device-license").textContent(), /License Agreement/);
    await settled(page);
    await this.picture(page, "phone-offer");
    await this.accessible(page, "phone offer");
    await page.getByRole("button", { name: "Not now" }).click();
    await page.getByTestId("setup-phone").waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.deviceFixture.calls.filter((call) => call !== "refresh")),
      ["fetchOffer", "fetchCancel"],
    );
    await settled(page);
    await this.picture(page, "phone");
    await this.accessible(page, "phone");
    // Last optional page shares the saved Project step so a previous build can resume it.
    await page.reload();
    await page.getByRole("heading", { name: "Add a first project." }).waitFor();
    await page.waitForFunction(() => !document.querySelector("[data-cinematic]"));
    // The step survives a restart, and a setup saved at the retired motion step resumes at the
    // step that followed it.
    await page.getByRole("heading", { name: /^Add a first project\./ }).waitFor();
    await page.evaluate(() => {
      const saved = JSON.parse(sessionStorage.getItem("setup-fixture"));
      saved.preferences.step = "motion";
      sessionStorage.setItem("setup-fixture", JSON.stringify(saved));
    });
    await page.reload();
    await page.getByRole("heading", { name: /^Add a first project\./ }).waitFor();
    await page.waitForFunction(() => !document.querySelector("[data-cinematic]"));
    await this.ghost(page, "a setup that goes on");
    await page.getByRole("button", { name: /Choose a folder/ }).click();
    await page.getByRole("textbox", { name: "Project name" }).fill("A quiet project");
    assert.equal(await tiles('[data-group="project"][data-state="joining"]'), 1);
    await page.evaluate(() => sessionStorage.setItem("fail-setup", "yes"));
    await page.getByRole("button", { name: "Add project", exact: true }).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await page.evaluate(() => window.setupFixture.projects()), 1);
    await page.evaluate(() => sessionStorage.removeItem("fail-setup"));
    await page.getByRole("button", { name: "Save selection", exact: true }).click();
    await page.getByText("A quiet project is ready.", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => window.setupFixture.projects()),
      1,
      "Retry duplicated the project",
    );
    await this.accessible(page, "project");
    assert.equal(await tiles('[data-group="project"][data-state="joined"]'), 1);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("heading", { name: "Optional tools" }).waitFor();
    assert.match(await map.getAttribute("aria-label"), /first project A quiet project/);
    await page.getByRole("button", { name: "Open Ghost", exact: true }).click();
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    await this.agents(page);
    await page.getByRole("button", { name: "Run setup again" }).click();
    await page.getByRole("button", { name: "Get started" }).waitFor();
    await this.ghost(page, "setup run again");
    await page.getByRole("button", { name: "Skip setup", exact: true }).click();
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    await context.close();
  }

  /* ---------------------------------------------------------------- a step while it is being saved */

  /**
   * Most saves are over before a word about them could be read. So the page looks as it did for 300 ms
   * and only the button's state says that it is busy; then the word comes. Whatever is pressed in the
   * meantime is not taken. The clock is stepped by hand here, and a save takes 900 ms.
   */
  async saving() {
    const { engine } = this;
    const context = await this.profile({ viewport: { width: 1024, height: 678 } });
    const page = await this.page(context);
    await page.addInitScript(() => sessionStorage.setItem("slow-setup", "900"));
    await page.clock.install({ time: 0 });
    await page.goto(`${url}/?preview=setup&missing`);
    await page.getByRole("button", { name: "Get started" }).waitFor();
    await page.clock.pauseAt(60_000);
    const main = page.locator(".setup-next");
    const press = (controls) =>
      page.evaluate((controls) => {
        for (const control of document.querySelectorAll(controls)) control.click();
      }, controls);
    const saves = () =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem("setup-fixture")).preferences.revision);
    const step = async (pressed, heading) => {
      const say = (what) => `${engine}: on the way to "${heading}" ${what}`;
      await page.clock.runFor(2000);
      await settled(page);
      const [before, count] = [await page.screenshot(), await saves()];
      await press(pressed);
      await page.clock.runFor(250);
      await settled(page);
      assert.ok(before.equals(await page.screenshot()), say("a save shows at once"));
      assert.equal(await main.getAttribute("aria-busy"), "true", say("nothing says it is saved"));
      await press(
        ".setup-step, .setup-skip, .setup-folder, .setup-clone, .setup-bots button, .setup-navigation button",
      );
      await page.clock.runFor(100);
      await page
        .locator(".setup-next:disabled", { hasText: "Saving…" })
        .waitFor()
        .catch(() => assert.fail(say("a long save has no word")));
      await page.clock.runFor(900);
      await page.getByRole("heading", { name: heading }).waitFor();
      assert.equal(await page.getByRole("dialog").count(), 0, say("a dialog opened"));
      assert.equal(await saves(), count + 1, say("a second press was taken"));
    };
    await step(".setup-next", "No agents found.");
    await step(".setup-next", "Add a first project.");
    await step(".setup-navigation > button:first-child", "No agents found.");
    await step(".setup-next", "Add a first project.");
    // The optional tools are a page of the same saved step.
    await press(".setup-next");
    await page.getByRole("button", { name: /^Link an assistant/ }).click();
    // The demo was pressed on the way as well: without it the window opens on the workspace.
    await step(".setup-next", "Workspace ready");
    await context.close();
  }

  /* --------------------------------------------------------- the Agents page, where setup starts */

  async agents(page) {
    const { engine } = this;
    await page.getByRole("button", { name: "Agents", exact: true }).click();
    // Agents: a row's menu owns the keyboard while open and hands focus back on Escape; the
    // page has no axe violations with it open, and opening it runs no vendor command.
    await page.getByRole("button", { name: "Claude Code actions" }).focus();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("menu", { name: "Claude Code actions" }).waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("role")),
      "menuitem",
    );
    await this.accessible(page, "Agents");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menu").count(), 0);
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      "Claude Code actions",
    );
    await this.noVendorCalls(page);
    // One entry per agent: Claude Code's ACP adapter is a connection in its details, chosen
    // there (Automatic by default), never a second row. What this computer has comes first, as
    // in Settings, then the agents it lacks in catalog order.
    assert.deepEqual(
      await page.locator(".agent-row-name strong").allTextContents(),
      [
        "Claude Code",
        "Codex",
        "Pi",
        "Hermes",
        "Antigravity",
        "Cursor",
        "Grok Build",
        "oh-my-pi",
        "OpenCode",
      ],
      `${engine}: one row per agent`,
    );
    await page
      .locator(".agent-row", { has: page.locator("strong", { hasText: /^Claude Code$/ }) })
      .locator(".agent-row-toggle")
      .click();
    const connection = page.getByRole("combobox", { name: "Claude Code connection" });
    await connection.waitFor();
    assert.equal(await chosen(connection), "", `${engine}: Automatic by default`);
    assert.deepEqual(await labels(connection), ["Automatic (Direct)", "Direct", "ACP adapter"]);
    await choose(connection, "claude-acp");
    await page.waitForFunction(() => window.setupFixture.methods().includes("agentSetConnection"));
    await offered(
      page.getByRole("combobox", { name: "Claude Code connection" }),
      "Automatic (ACP adapter)",
    ).waitFor({ state: "attached" });
    assert.equal(await chosen(connection), "claude-acp");
    await this.picture(page, "agents-connection");
    await this.accessible(page, "Agents connection");
    await choose(connection, "");
    await offered(
      page.getByRole("combobox", { name: "Claude Code connection" }),
      "Automatic (Direct)",
    ).waitFor({ state: "attached" });
    assert.equal(await chosen(connection), "");
    await this.noVendorCalls(page);
  }

  /* ---------------------------------------------------------------------- the look, page by page */

  /**
   * Light, dark or like this computer, on the first page: a choice turns the window at once and is
   * saved behind it, however fast the next one comes; one that cannot be saved is taken back. The
   * steps after it are audited in light here; the walk above is in dark.
   */
  async look() {
    const { engine } = this;
    const context = await this.profile({ colorScheme: "light" });
    await context.addInitScript(told);
    const page = await this.page(context);
    await page.goto(`${url}/?preview=setup&theme=system`);
    await page.getByRole("button", { name: "Get started" }).waitFor();
    const group = page.getByRole("group", { name: "Appearance" });
    const mode = (name) => group.getByRole("radio", { name, exact: true });
    const shown = (theme) =>
      page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, theme);
    // Every save counts one up, so a wait knows the last of a quick few from the first of them.
    const preferences = () => JSON.parse(sessionStorage.getItem("setup-fixture")).preferences;
    const before = (await page.evaluate(preferences)).revision;
    const kept = (value, saves) =>
      page.waitForFunction(
        ([value, revision]) => {
          const saved = JSON.parse(sessionStorage.getItem("setup-fixture")).preferences;
          return saved.appearance === value && saved.revision === revision;
        },
        [value, before + saves],
      );
    assert.equal(await group.getByRole("radio").count(), 3);
    assert.equal(await mode("System").isChecked(), true, `${engine}: like this computer at first`);
    await shown("light");
    await page.getByTestId("appearance-dark").click();
    await shown("dark");
    await kept("dark", 1);
    assert.equal(await mode("Dark").isChecked(), true);
    // By keyboard, and faster than anything is saved: the last one stands.
    await mode("Dark").focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await mode("Light").isChecked(), true, `${engine}: arrow keys choose`);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await shown("light");
    await kept("light", 4);
    assert.equal(await mode("Light").isChecked(), true);
    // One that is not saved is taken back, and says so, to the window too: it went dark for it.
    await page.evaluate(() => {
      sessionStorage.setItem("fail-setup", "yes");
      window.told.length = 0;
    });
    await page.getByTestId("appearance-dark").click();
    await page.getByRole("alert").waitFor();
    await shown("light");
    await page.waitForFunction(() => window.told.includes("look_coming light aura"));
    assert.equal(await mode("Light").isChecked(), true, `${engine}: a look not saved goes back`);
    // One that fails while the next is chosen already takes nothing back: the next one stands.
    await page.evaluate(() => {
      sessionStorage.setItem("fail-setup", "once");
      for (const look of ["system", "dark"])
        document.querySelector(`[data-testid="appearance-${look}"]`).click();
    });
    await kept("dark", 5);
    await shown("dark");
    assert.equal(await mode("Dark").isChecked(), true, `${engine}: the look chosen last stands`);
    assert.equal(await page.getByRole("alert").count(), 0);
    await page.getByTestId("appearance-light").click();
    await kept("light", 6);
    // A chosen look has nothing of its own for Enter to do, so there it goes on.
    await mode("Light").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Found 3 agents." }).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    await this.picture(page, "light-agents");
    await this.accessible(page, "agents in light");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Add a first project." }).waitFor();
    await this.picture(page, "light-project");
    await this.accessible(page, "project in light");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Optional tools" }).waitFor();
    await this.picture(page, "light-extras");
    await this.accessible(page, "extras in light");
    // Enter alone finishes setup, and what was chosen is still what the window wears.
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    await shown("light");
    assert.equal((await page.evaluate(preferences)).appearance, "light");
    await context.close();
  }

  /* --------------------------------------------------------------- the picture at its fullest */

  /** However many agents a computer has, the words under the phone and the project lie on no tile. */
  async fullest() {
    const { engine } = this;
    const context = await this.profile();
    await Promise.all(
      ["missing", "found=5", "found=9"].map(async (agents) => {
        const page = await this.page(context);
        await page.goto(`${url}/?preview=setup&${agents}`);
        await page.getByRole("button", { name: "Get started" }).click();
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByRole("button", { name: "Extras, step 4 of 4" }).click();
        await page.getByRole("heading", { name: "Optional tools" }).waitFor();
        for (const [width, height] of [
          [1440, 900],
          [960, 640],
        ]) {
          await this.resize(page, width, height);
          await settled(page);
          const gaps = await page.evaluate(() => {
            const box = (node) => node.getBoundingClientRect();
            const tiles = [...document.querySelectorAll(".setup-map [data-tile]")];
            return [...document.querySelectorAll(".setup-map-label")].map((words) => {
              const mine = box(words);
              const others = tiles.filter((tile) => !tile.contains(words)).map(box);
              return Math.min(
                ...others.map((tile) =>
                  Math.max(
                    tile.left - mine.right,
                    mine.left - tile.right,
                    tile.top - mine.bottom,
                    mine.top - tile.bottom,
                  ),
                ),
              );
            });
          });
          assert.equal(gaps.length, 2, "the phone and the project have their words");
          assert.ok(
            gaps.every((gap) => gap >= 6),
            `${engine}: ${agents} at ${width}x${height}: words lie on a tile (${gaps})`,
          );
        }
        await page.close();
      }),
    );
    await context.close();
  }

  /* ------------------------------------------------------------------- the agents that fly in */

  /**
   * An agent on its way in lies over every place it passes: the rings where more will stand, and the
   * agents that were found before it. Its flight is stopped again and again, and whatever it touches
   * is asked which of the two is on top.
   */
  async flights() {
    const { engine } = this;
    const context = await this.profile({ reducedMotion: "no-preference" });
    // All at once as the picture opens, and one more while ten others stand: four agents, the
    // assistants, the project and the phone.
    for (const [agents, before] of [
      ["found=9", 0],
      ["found=9&detect=up", 10],
    ]) {
      const page = await this.page(context);
      await page.goto(`${url}/?preview=setup&${agents}`);
      await page.locator(".setup-skip-intro, .setup-shell:not([data-cinematic])").first().waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Get started" }).click();
      const seen = await page.evaluate(async (before) => {
        const tiles = () => [...document.querySelectorAll(".setup-map [data-tile]")];
        const flights = () =>
          document.getAnimations().filter((way) => way.effect.target?.matches("[data-tile]"));
        let stood = [];
        while (flights().length === 0 || stood.length < before || tiles().length === stood.length) {
          stood = tiles();
          await new Promise((done) => requestAnimationFrame(done));
        }
        // Those that were there make room, or are still on their own way in on a slow computer: only
        // who has landed can be passed.
        for (const way of flights()) if (stood.includes(way.effect.target)) way.finish();
        const ways = flights().filter((way) => !stood.includes(way.effect.target));
        for (const way of ways) way.pause();
        const [met, under] = [new Set(), new Set()];
        const ends = ways.map((way) => way.effect.getComputedTiming().endTime);
        for (let time = 0; time < Math.max(...ends); time += 20) {
          const flying = ways.filter((way, index) => {
            way.currentTime = Math.min(time, ends[index] - 0.01);
            return time >= way.effect.getComputedTiming().delay && time < ends[index];
          });
          const air = new Set(flying.map((way) => way.effect.target));
          for (const tile of air)
            for (const other of tiles()) {
              if (air.has(other)) continue;
              const [a, b] = [tile.getBoundingClientRect(), other.getBoundingClientRect()];
              const [left, right] = [Math.max(a.left, b.left), Math.min(a.right, b.right)];
              const [top, bottom] = [Math.max(a.top, b.top), Math.min(a.bottom, b.bottom)];
              if (right - left < 2 || bottom - top < 2) continue;
              const pair = `${tile.dataset.tile} over ${other.dataset.tile}`;
              met.add(pair);
              const first = document
                .elementsFromPoint((left + right) / 2, (top + bottom) / 2)
                .find((node) => tile.contains(node) || other.contains(node));
              if (other.contains(first)) under.add(pair);
            }
        }
        return { met: [...met], under: [...under] };
      }, before);
      assert.ok(
        seen.met.some((pair) => (before ? / over agent-/ : / over (bot-|project)/).test(pair)),
        `${engine}: with ${agents} nothing was passed: ${seen.met}`,
      );
      assert.deepEqual(seen.under, [], `${engine}: with ${agents} a flight went under what stands`);
      await page.close();
    }
    await context.close();
  }

  /* ------------------------------------------------------------ a clone, a demo, a small window */

  async clone() {
    const { engine } = this;
    const context = await this.profile();
    // Clone as the first project, by keyboard: the form shows the exact command first; Enter
    // clones, and the new folder becomes the project at once. Escape leaves the form.
    const page = await this.page(context);
    await page.goto(`${url}/?preview=clone`);
    await page.getByRole("heading", { name: /^Clone a repository\./ }).waitFor();
    await page
      .getByText(
        "git clone --progress -- https://github.com/auracode/orbit C:\\Users\\fixture\\code\\orbit",
        { exact: true },
      )
      .waitFor();
    assert.deepEqual(await page.evaluate(() => window.setupFixture.cloneCalls()), ["clone-check"]);
    // A page like the other steps: the way back at the left of its foot, one filled button right.
    const foot = page.locator(".setup-navigation");
    await foot.getByRole("button", { name: "Back", exact: true }).waitFor();
    assert.equal(await page.locator(".setup-column .g-button-primary").count(), 1);
    await foot.getByRole("button", { name: "Clone", exact: true }).waitFor();
    await this.layout(page, "clone");
    await this.accessible(page, "clone form");
    await page.getByRole("textbox", { name: "Repository" }).press("Enter");
    await page.getByText("orbit is ready.", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.setupFixture.folders()), [
      "C:\\Users\\fixture\\code\\orbit",
    ]);
    await page.getByRole("button", { name: "Clone a repository", exact: true }).click();
    await page.getByRole("textbox", { name: "Repository" }).press("Escape");
    await page.getByRole("heading", { name: /^Add a first project\./ }).waitFor();
    await page.close();

    const empty = await this.page(context);
    await empty.goto(`${url}/?preview=setup&missing`);
    await empty.getByRole("button", { name: "Get started" }).click();
    await empty.getByRole("button", { name: /Explore the local demo/ }).click();
    await empty.getByRole("heading", { name: "Local demo" }).waitFor();
    await empty.close();

    // Below the smallest window, as a zoomed page is, setup scrolls down and never sideways.
    const small = await this.page(context);
    await small.setViewportSize({ width: 720, height: 600 });
    await small.goto(`${url}/?preview=setup`);
    await small.getByRole("button", { name: "Get started" }).waitFor();
    const sideways = () => small.evaluate(() => document.body.scrollWidth > innerWidth);
    assert.equal(await sideways(), false);
    await this.picture(small, "small");
    await small.getByRole("button", { name: "Get started" }).click();
    await small.getByRole("heading", { name: "Found 3 agents." }).waitFor();
    assert.equal(await sideways(), false, `${engine}: the agents' page scrolls sideways at 720`);
    await this.picture(small, "small-agents");
    // The next page opens at its top, wherever the last one was left.
    const down = () => small.evaluate(() => document.querySelector(".setup-shell").scrollTop);
    await small.evaluate(() => document.querySelector(".setup-shell").scrollTo(0, 400));
    assert.ok((await down()) > 0, `${engine}: the agents' page scrolls at 720x600`);
    await small.evaluate(() => document.querySelector(".setup-next").click());
    await small.getByRole("heading", { name: "Add a first project." }).waitFor();
    assert.equal(await down(), 0, `${engine}: a page opens at its top`);
    await context.close();
  }

  /* ------------------------------------------------------------------ with motion: in, and out */

  async motion() {
    const { engine } = this;
    const context = await this.profile({ reducedMotion: "no-preference" });
    const open = async () => {
      const page = await this.page(context);
      // What the opening did, noted by the page as it happens: a slow machine would look too late.
      await page.addInitScript(() => {
        window.opening = { drawn: false, usable: false, skippable: false, flew: false };
        new MutationObserver(() => {
          const shell = document.querySelector(".setup-shell");
          if (!shell) return;
          if (shell.dataset.handoff !== undefined) window.opening.flew = true;
          if (shell.dataset.mode !== "live") return;
          window.opening.drawn = true;
          if (shell.querySelector(".setup-next:enabled")) window.opening.usable = true;
          if (shell.querySelector(".setup-skip-intro")) window.opening.skippable = true;
        }).observe(document, { childList: true, subtree: true, attributes: true });
      });
      await page.goto(`${url}/?preview=setup`);
      return page;
    };
    const opening = (page) => page.evaluate(() => window.opening);

    // The first launch: the ghost draws itself in the middle of the window, then flies to its place
    // in the greeting. The page under it works all along.
    const first = await open();
    await first.locator(".setup-shell:not([data-cinematic], [data-handoff])").waitFor();
    assert.deepEqual(
      await opening(first),
      { drawn: true, usable: true, skippable: true, flew: true },
      `${engine}: the first launch draws the ghost over a page that works`,
    );
    await this.ghost(first, "the greeting after the flight");
    await first.close();

    // Escape puts everything in its place at once.
    const page = await open();
    await page.locator(".setup-skip-intro, .setup-shell:not([data-cinematic])").first().waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("[data-cinematic]"));
    await this.ghost(page, "the greeting after a skip");
    await page.getByRole("button", { name: "Skip setup", exact: true }).click();
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    // Skipped once, setup stays skipped: the reload shows the ready workspace and never the first
    // launch's drawing. Timing the heading cannot say which played: on CI's macOS the page alone
    // takes over 1.5 s to start.
    await page.reload();
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    assert.equal(
      (await opening(page)).drawn,
      false,
      `${engine}: the first launch's drawing played again after a reload`,
    );
    // Run again, setup opens at once: the ghost pops out of the air on its place.
    await page.getByRole("button", { name: "Agents", exact: true }).click();
    await page.getByRole("button", { name: "Run setup again" }).click();
    await page.getByRole("button", { name: "Get started" }).waitFor();
    await this.ghost(page, "setup run again with motion");
    assert.equal((await opening(page)).drawn, false, `${engine}: run again, nothing is drawn`);

    // The ghost flies to the middle of the picture, and at the end it is handed to the window where
    // it last stood (lib/tour/handover.ts), for the tour's offer to fly on with.
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByRole("heading", { name: "Found 3 agents." }).waitFor();
    await this.ghost(page, "the picture after the flight");
    const steps = page.getByRole("navigation", { name: "Setup steps" });
    await steps.getByRole("button", { name: "Extras, step 4 of 4" }).click();
    await page.getByRole("heading", { name: "Optional tools" }).waitFor();
    const stood = await this.ghost(page, "the last page");
    const handed = page.evaluate(async () => {
      const { takeGhost } = await import("/src/lib/tour/handover.ts");
      for (let frame = 0; frame < 1800; frame += 1) {
        const place = takeGhost();
        if (place) return place;
        await new Promise((next) => requestAnimationFrame(next));
      }
      return null;
    });
    await page.getByRole("button", { name: "Open Ghost", exact: true }).click();
    const place = await handed;
    assert.ok(place, `${engine}: setup hands the ghost on as it closes`);
    for (const side of ["x", "y", "size"])
      assert.ok(
        Math.abs(place[side] - stood[side]) < 2,
        `${engine}: the ghost is handed on where it stood: ${JSON.stringify({ place, stood })}`,
      );
    await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
    await context.close();
  }

  /**
   * "Ghost ADE" comes out from behind the ghost, once that is at its place. What is not out yet ends
   * under its body, at the height of every letter, and none of it is seen through its eyes. The
   * clocks of both are held, and in each frame the page is asked what lies along the letters.
   */
  async name() {
    const { engine } = this;
    const context = await this.profile({ reducedMotion: "no-preference" });
    // The lettering's clock is the browser's own and cannot be held before it is seen to run, so it
    // is a hundred times as slow until then.
    await context.addInitScript(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`.setup-ghost, .setup-ghost * { pointer-events: auto !important; }
        .setup-ghost svg > :not(.g-ghost-body) { display: none; }
        .setup-hello .g-wordmark {
          animation-duration: calc(100 * var(--g-dur-flight)) !important;
        }`);
      document.adoptedStyleSheets = [sheet];
    });
    const look = (page, time) =>
      page.evaluate((time) => {
        const name = document.querySelector(".setup-hello .g-wordmark");
        const way = name.getAnimations()[0];
        if (way?.playState === "running") {
          way.pause();
          window.setOut = time;
        }
        if (way && window.setOut !== undefined) {
          const { delay } = way.effect.getTiming();
          const gone = time - window.setOut - delay;
          way.currentTime = delay + (gone > 0 ? 100 * gone : gone);
        }
        const body = document.querySelector(".setup-ghost .g-ghost-body");
        const perch = document.querySelector(".setup-hello [data-perch]").getBoundingClientRect();
        const ink = name.querySelector("path").getBoundingClientRect();
        const starts = name.getBoundingClientRect().left;
        const em = Number.parseFloat(getComputedStyle(name).fontSize);
        const wrong = [];
        let cut = false;
        for (let row = 1; row < 10; row += 1) {
          const spots = [];
          for (let x = perch.left; x < perch.right + em / 2; x += 1) {
            const here = document.elementsFromPoint(x, ink.top + (ink.height * row) / 10);
            spots.push({ x, ghost: here.includes(body), name: here.includes(name) });
          }
          const first = spots.find((spot) => spot.name);
          const side = spots.findLast((spot) => spot.ghost)?.x;
          if (first && first.x > starts + 1) {
            cut = true;
            if (!first.ghost)
              wrong.push(`row ${row}: cut at ${first.x}, the ghost ends at ${side}`);
          }
          if (spots.some((spot) => spot.name && !spot.ghost && spot.x < side))
            wrong.push(`row ${row}: seen through the ghost`);
        }
        return {
          wrong,
          cut,
          over: window.setOut !== undefined && name.getAnimations().length === 0,
          lockup: { ghost: perch.width / em, gap: (starts - perch.right) / em },
        };
      }, time);
    const follow = async (page, launch) => {
      await page.locator(".setup-shell:not([data-cinematic])").waitFor();
      // The ghost does no magic before it knows that it is on the screen.
      await page.evaluate(async () => {
        await new Promise((seen) => {
          new IntersectionObserver(seen).observe(document.querySelector(".setup-ghost .g-ghost"));
        });
      });
      let behind = 0;
      for (let time = 0; time < 4000; time += 40) {
        if (time > 0) await page.clock.runFor(40);
        const { wrong, cut, over, lockup } = await look(page, time);
        assert.deepEqual(wrong, [], `${engine}: ${launch}: the name at ${time} ms`);
        if (cut) behind += 1;
        if (!over) continue;
        assert.ok(behind > 3, `${engine}: ${launch}: the name came from nowhere`);
        for (const [what, share] of Object.entries(LOCKUP.before))
          assert.ok(Math.abs(lockup[what] - share) < 0.01, `${engine}: ${launch}: ${what}`);
        return;
      }
      assert.fail(`${engine}: ${launch}: the name never came`);
    };

    const page = await this.page(context);
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.goto(`${url}/?preview=setup`);
    await follow(page, "flown in");
    // The same tab once more is a later launch: the ghost pops out of the air, still turning.
    await page.reload();
    await follow(page, "popped up");
    const skipped = await this.page(context);
    await skipped.goto(`${url}/?preview=setup`);
    await skipped
      .locator(".setup-skip-intro, .setup-shell:not([data-cinematic])")
      .first()
      .waitFor();
    await skipped.keyboard.press("Escape");
    await follow(skipped, "skipped");
    await context.close();
  }

  /* --------------------------------------------------------- the end of setup, into the window */

  /** Films every frame from now on: which ghosts are seen and where, and the sidebar's own logo. */
  film(page) {
    return page.evaluate(() => {
      const seen = (node) =>
        node?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ?? false;
      const film = { frames: [], next: 0 };
      window.ghostFilm = film;
      const look = () => {
        const ghosts = [];
        for (const who of ["setup-ghost", "ghost-left", "tour-ghost"]) {
          const node = document.querySelector(`.${who}`);
          if (!seen(node)) continue;
          const { left, top, width, height } = node.getBoundingClientRect();
          ghosts.push({
            who,
            flies: node.hasAttribute("data-flying"),
            x: left + width / 2,
            y: top + height / 2,
            size: width,
          });
        }
        film.frames.push({
          ghosts,
          logo: seen(document.querySelector(".chat-sidebar-footer-logo")),
        });
        film.next = requestAnimationFrame(look);
      };
      look();
    });
  }

  /** The film up to the next frame: the last one so far may be from before what was waited for. */
  cut(page) {
    return page.evaluate(
      () =>
        new Promise((done) => {
          const film = window.ghostFilm;
          const so = film.frames.length;
          const end = () => {
            if (film.frames.length === so) return requestAnimationFrame(end);
            cancelAnimationFrame(film.next);
            done(film.frames);
          };
          requestAnimationFrame(end);
        }),
    );
  }

  /** In every frame there is a ghost and no second one at home, and each goes on where the last stood. */
  unbroken(frames, what) {
    let last;
    for (const [index, { ghosts, logo }] of frames.entries()) {
      const say = (wrong) =>
        `${this.engine}: ${what}, frame ${index + 1} of ${frames.length}: ${wrong}`;
      const ghost = ghosts.at(-1);
      assert.ok(ghost, say("there is no ghost"));
      assert.equal(logo, false, say("the sidebar's logo is there before the ghost is home"));
      if (last && last.who !== ghost.who && !last.flies)
        for (const side of ["x", "y", "size"])
          assert.ok(
            Math.abs(ghost[side] - last[side]) < 2,
            say(`the ghost jumped: ${JSON.stringify({ last, ghost })}`),
          );
      last = ghost;
    }
    return new Set(frames.flatMap(({ ghosts }) => ghosts.map(({ who }) => who)));
  }

  async window() {
    const { engine } = this;
    const context = await this.profile({ reducedMotion: "no-preference" });
    // Every page is a first launch of its own: setup's fixture keeps its place in the tab.
    const start = async (flags, reducedMotion = "no-preference") => {
      const page = await this.page(context);
      await page.emulateMedia({ reducedMotion });
      await page.goto(`${url}/?preview=first-run&nochats${flags}`);
      await page.locator(".setup-skip-intro, .setup-shell:not([data-cinematic])").first().waitFor();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("[data-cinematic], [data-handoff]"));
      await this.ghost(page, "the greeting");
      return page;
    };
    const home = (page) =>
      page.locator(".chat-sidebar-footer-logo").evaluate((node) => {
        const { left, top, width, height } = node.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2, size: width };
      });

    // From the last page: the tour's offer takes the ghost over and asks once it is home.
    let page = await start("");
    const steps = page.getByRole("navigation", { name: "Setup steps" });
    await steps.getByRole("button", { name: "Extras, step 4 of 4" }).click();
    await page.getByRole("heading", { name: "Optional tools" }).waitFor();
    await this.ghost(page, "the last page");
    await this.film(page);
    await page.getByRole("button", { name: "Open Ghost", exact: true }).click();
    await page.getByTestId("tour-offer").waitFor();
    const offered = await this.cut(page);
    // A copy of it stands between the two, for the few frames the window needs to know what it has
    // to offer. A computer that draws few of them can miss it.
    assert.deepEqual(
      [...this.unbroken(offered, "from setup to the tour's offer")].filter(
        (who) => who !== "ghost-left",
      ),
      ["setup-ghost", "tour-ghost"],
    );
    const there = await home(page);
    for (const side of ["x", "y", "size"])
      assert.ok(
        Math.abs(offered.at(-1).ghosts.at(-1)[side] - there[side]) < 2,
        `${engine}: the ghost that asks stands on the sidebar's logo`,
      );
    // The start screen's own ghost has waited, and draws itself now.
    const art = page.getByTestId("launch-art");
    assert.notEqual(await art.getAttribute("data-after"), null, `${engine}: the drawing waits`);
    await page.waitForFunction(() => !document.querySelector(".launch-art [data-drawing]"));
    await this.picture(page, "first-minute");
    await page.close();

    // From the first page, in a profile with nothing to offer: it goes home by itself.
    page = await start("&toured");
    await this.film(page);
    await page.getByRole("button", { name: "Skip setup", exact: true }).click();
    await page.waitForFunction(() => window.ghostFilm.frames.at(-1).logo);
    const alone = await this.cut(page);
    const landed = alone.findIndex(({ logo }) => logo);
    assert.deepEqual(
      [...this.unbroken(alone.slice(0, landed), "from setup home")],
      ["setup-ghost", "ghost-left"],
    );
    assert.equal(alone[landed].ghosts.length, 0, `${engine}: home, it is the sidebar's logo`);
    assert.equal(await page.locator(".ghost-left").count(), 0);
    await page.close();

    // Under reduced motion nothing flies: the window is there, and so is the offer.
    page = await start("", "reduce");
    await this.film(page);
    await page.getByRole("button", { name: "Skip setup", exact: true }).click();
    await page.getByTestId("tour-offer").waitFor();
    const still = await this.cut(page);
    assert.ok(
      still.every(({ ghosts }) => ghosts.every(({ who, flies }) => who !== "ghost-left" && !flies)),
      `${engine}: under reduced motion no ghost flies`,
    );
    await context.close();
  }

  /* ----------------------------------------------------------------------- a project's defaults */

  async projects() {
    const { engine } = this;
    const context = await this.profile();
    const page = await this.page(context);
    // A project's defaults. No agent chosen: no model is asked for, and the line says what new
    // chats do. An agent that has listed its models offers them by name; one that has not
    // takes a typed ID and says why (owner, 1 December 2026: "when creating a project we need
    // polished UI"; the field used to be a bare "Default model ID" box).
    await page.goto(`${url}/?preview=new-project`);
    const project = page.getByRole("dialog", { name: "New project" });
    await project.waitFor();
    assert.equal(await project.getByTestId("project-default-model").count(), 0);
    await project
      .getByText("New chats in this project ask which agent to use.", { exact: true })
      .waitFor();
    // Create says why it is not there yet, once there is a name and no folder.
    assert.equal(await project.getByTestId("project-needs").count(), 0);
    await project.getByRole("textbox", { name: "Project name" }).fill("Orbit");
    assert.equal(
      await project.getByTestId("project-needs").textContent(),
      "Choose a folder or clone a repository to create the project.",
    );
    assert.equal(
      await project.getByRole("button", { name: "Create project", exact: true }).isDisabled(),
      true,
    );
    await choose(project.getByLabel("Default agent"), { label: "Codex" });
    const listedModel = project.getByTestId("project-default-model");
    await listedModel.waitFor();
    assert.equal(await listedModel.getAttribute("role"), "combobox");
    assert.deepEqual(await labels(listedModel), [
      "The agent's default",
      "GPT-5.5 Codex",
      "GPT-5.5",
    ]);
    await choose(listedModel, "gpt-5.5");
    assert.equal(await chosen(listedModel), "gpt-5.5");
    await project
      .getByText("New chats in this project start with Codex on this model.", { exact: true })
      .waitFor();
    await choose(project.getByLabel("Default agent"), { label: "Claude Code" });
    await project
      .getByText(
        "Claude Code lists its models once one of its chats has run. Until then, type a model's ID here, or leave it empty for Claude Code's default.",
        { exact: true },
      )
      .waitFor();
    // Changing the agent forgets the other agent's model.
    const typedModel = project.getByTestId("project-default-model");
    assert.equal(await typedModel.evaluate((node) => node.tagName), "INPUT");
    assert.equal(await typedModel.inputValue(), "");
    await this.accessible(page, "new project");
    // A saved model the agent no longer lists is kept in the list, not dropped.
    // An existing project is set on its page's Settings tab now, not in a dialog.
    await page.goto(`${url}/?preview=project-settings`);
    const saved = page.getByTestId("project-settings");
    // Until the agent's models arrive the field is a typed one: wait for the list itself.
    const savedModel = saved.locator('[data-testid="project-default-model"][role="combobox"]');
    await savedModel.waitFor();
    assert.equal(await chosen(savedModel), "gpt-5.5-codex");
    assert.equal(await saved.getByTestId("project-settings-save").isDisabled(), true);
    assert.deepEqual(this.errors, [], `${engine} page errors`);
    await context.close();
  }
}

try {
  if (!given) {
    const vite = resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js");
    server = spawn(
      process.execPath,
      [vite, "--host", "127.0.0.1", "--port", "1463", "--strictPort"],
      { cwd: app, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    for (const stream of [server.stdout, server.stderr])
      stream.on("data", (data) => {
        serverOutput = (serverOutput + data).slice(-8192);
      });
  }
  await mkdir(out, { recursive: true });
  await ready();
  for (const engine of values.engines.split(",")) {
    const browser = await { chromium, webkit }[engine].launch();
    try {
      const setup = new Setup(engine, browser);
      for (const part of PARTS) if (parts.includes(part)) await setup[part]();
      assert.deepEqual(setup.errors, [], `${engine} page errors`);
      if (parts.length < PARTS.length) {
        console.log(`${engine}: ${parts.join(", ")} passed`);
        continue;
      }
      console.log(
        `${engine}: setup persistence, restart/skip, storage retry without duplicate project, retired-step resume, centred layout, the look chosen by pointer and keyboard, one ghost on every page's perch, its drawing, flight and handover, one ghost in every frame until it is home at the sidebar's foot, clone by keyboard into a first project, Agents menu keyboard, one row per agent with its Connection setting, local demo, passive detection and accessibility passed`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server?.kill();
}
