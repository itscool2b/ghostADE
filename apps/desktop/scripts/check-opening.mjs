/**
 * Browser fixture evidence for the sidebar while the app opens (`?preview=opening`). No native
 * window and no database: the lists are invented and answer when the fixture says.
 *
 * The window's first frame shows the projects and chats the last launch kept, at rest, and the
 * database's own lists take their place without the rows that stay moving. With nothing kept the
 * sidebar draws placeholders, but never for a list that answers at once; a wait long enough to
 * notice is named in one quiet line, never as an error; a real fault stays an error with Retry.
 * The first chat that is opened after it (`?preview=tour&late`) is whole from its first frame, and so
 * is every dialog and every page over the window, which hold their place from then on.
 * Usage: node scripts/check-opening.mjs [--server URL] [--engines chromium,webkit] [--only dialogs]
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
import { fewAtOnce } from "./lanes.mjs";
import { painted } from "./painted.mjs";
import { patience } from "./patience.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: "chromium,webkit" },
    only: { type: "string" },
  },
});
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/opening-browser");
// The fixture suite hands its own server over in CHECK_URL; alone, this check starts one.
const given = values.server ?? process.env.CHECK_URL;
const url = given ?? "http://127.0.0.1:1463";
const require = createRequire(import.meta.url);
let server;
let serverOutput = "";
await mkdir(out, { recursive: true });

async function ready() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The preview server did not start.\n${serverOutput}`);
}

/**
 * The first chat a window opens has everything it holds in the first frame that draws it: the app
 * knows by then whether answers can be read aloud, and a saved draft that opens as fast as they do
 * is not said to be opening. Its pickers name the model from the start. All of them used to come a
 * moment later and push what was there aside. Asked before every frame, with answers as late as the
 * app's (src/dev/late.ts).
 */
async function firstChatIsWhole(page, what) {
  const row = () => page.getByTestId("chat-row").filter({ hasText: "Fix the checkout total" });
  const open = async (ms) => {
    await page.goto(`${url}/?preview=tour&late`);
    await row().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const seen = page.evaluate(
      (ms) =>
        new Promise((done) => {
          const frames = [];
          let first = 0;
          const look = (now) => {
            const footer = document.querySelector('[data-testid="turn-footer"]');
            const box = document.querySelector(".chat-composer");
            if (footer && box) {
              first ||= now;
              frames.push({
                after: Math.round(now - first),
                actions: [...footer.querySelectorAll("button")]
                  .map((one) => `${one.getAttribute("aria-label")} ${one.offsetLeft}`)
                  .join(", "),
                box: box.offsetHeight,
                pickers: [...document.querySelectorAll(".chat-pickers > *, .chat-pickers-end > *")]
                  .map(
                    (one) =>
                      `${one.textContent.trim().slice(0, 40)} ${one.getBoundingClientRect().left}`,
                  )
                  .join(", "),
                says: document.querySelector(".composer-context-pending")?.textContent ?? "",
              });
            }
            if (first && now - first > ms) done(frames);
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        }),
      ms,
    );
    await row().click();
    return seen;
  };
  const frames = await open(400);
  assert.match(frames[0].actions, /Read aloud/, what("the first frame of a chat has the speaker"));
  assert.match(frames[0].pickers, /·/, what("the first frame of a chat has the model's level"));
  for (const frame of frames) {
    const { after, ...held } = frame;
    const { after: _, ...first } = frames[0];
    assert.deepEqual(held, first, what(`a chat stands still, ${after} ms after it opened`));
  }
  assert.equal(frames[0].says, "", what("a draft that opens at once is not mentioned"));
}

/**
 * A draft that takes long enough to wonder about is said to be opening, and only then. The clock
 * stands still while it is looked at, and the draft is held back until that was seen: a slow
 * computer draws the chat itself in the time that any number here would give it.
 */
async function slowDraftIsMentioned(browser, what) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  patience(page, 12000);
  await page.clock.install();
  await page.goto(`${url}/?preview=tour&late=held&join=25`);
  const row = page.getByTestId("chat-row").filter({ hasText: "Fix the checkout total" });
  await row.waitFor();
  await page.clock.pauseAt(Date.now() + 60_000);
  await row.click();
  // The chat itself is waited for a moment, and then drawn without its draft.
  await page.clock.runFor(320);
  await page.locator(".chat-composer").waitFor();
  const says = page.locator(".composer-context-pending");
  await page.clock.runFor(200);
  assert.equal(await says.count(), 0, what("a draft is said to be opening before it is slow"));
  await page.clock.runFor(150);
  assert.equal(await says.textContent(), "Opening draft…", what("nothing says that it is slow"));
  await page.evaluate(() => window.lateAnswers.release());
  await page.clock.runFor(40);
  await says.waitFor({ state: "detached" });
  await context.close();
}

/**
 * Keeps, from before the page's own scripts run, how the dialog or the page over the window stood in
 * every frame as it was painted (painted.mjs), and every way a dialog was sent to another height.
 */
function recorded() {
  window.__frames = [];
  window.__ways = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    if (this.matches("dialog, .overlay-panel"))
      window.__ways.push(frames.map(({ height }) => height));
    return animate.call(this, frames, options);
  };
  // A page's own dialog fills the window, and the panel in it is what is seen.
  const opened = () =>
    document.querySelector(".overlay-panel") ?? document.querySelector("dialog[open]");
  // Counted from when it was asked for, as its own words are ("Reading…", .g-slow): a busy machine
  // needs a good deal longer to put it in, and longer still to draw its first frame of it.
  let first = 0;
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    first ||= performance.now();
    show.call(this);
  };
  return (now) => {
    const node = opened();
    if (!node) return;
    const foot = node.querySelector(".g-dialog-actions, footer");
    const edge = (part) => part.getBoundingClientRect().bottom;
    window.__frames.push({
      after: Math.round(now - first),
      drawn: node.closest("[data-waits]") === null,
      top: node.offsetTop,
      height: node.offsetHeight,
      // How far the held answers are from the dialog's edge.
      gap: foot && node.localName === "dialog" ? Math.abs(Math.round(edge(node) - edge(foot))) : 0,
      holds: node.querySelectorAll("*").length,
      says: [...node.querySelectorAll(".g-slow")]
        // A tab that is not shown says nothing, whatever its style is.
        .filter((line) => line.getClientRects().length && getComputedStyle(line).opacity !== "0")
        .map((line) => line.textContent.trim())
        .join(" "),
    });
  };
}

/** A computer so slow that it draws nothing for `ms` after a dialog was put in. */
function busy(ms) {
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    show.call(this);
    for (const until = performance.now() + ms; performance.now() < until; );
  };
}

/**
 * A dialog and a page over the window are drawn once, with what they open with, and hold their top
 * from then on. An answer that takes longer is said to be coming, and the dialog's foot glides to
 * where it needs to be, its answers with it. (Git workspace opened 184px high in the middle of the
 * window and jumped to 622 half a second later, its title and its close button 219px higher.)
 */
async function dialogsHoldTheirPlace(browser, what) {
  const fork = (page) => page.getByRole("button", { name: "Fork", exact: true }).first().click();
  const search = async (page) => {
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.keyboard.press("ControlOrMeta+k");
  };
  const cases = {
    "Git workspace": { at: "preview=git" },
    "Project tools": { at: "preview=project-tools" },
    "Delete all Ghost data": { at: "preview=delete-data-worktrees" },
    "a project's page": { at: "preview=project" },
    "a project's variables": { at: "preview=project&tab=variables" },
    Fork: { at: "preview=settled", open: fork },
    // The chats come before the commands: they pushed those down, and the box grew by them.
    Search: { at: "preview=settled", open: search },
  };
  // The longest a dialog waits begins with its first frame: a slow computer reaches that one late, and
  // used to draw the dialog without the answers that were there by then.
  const onSlow = (name) => [`${name}, on a slow computer,`, { ...cases[name], slow: 300 }];
  const opened = async ({ at, open, slow }, late, ms) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    patience(page, 12000);
    await page.addInitScript({ content: painted(recorded) });
    if (slow) await page.addInitScript(busy, slow);
    await page.goto(`${url}/?${at}&late${late}`);
    await open?.(page);
    await page.waitForFunction((ms) => (window.__frames.at(-1)?.after ?? 0) > ms, ms);
    const seen = await page.evaluate(() => ({ frames: window.__frames, ways: window.__ways }));
    return { page, context, ways: seen.ways, drawn: seen.frames.filter(({ drawn }) => drawn) };
  };
  const every = [
    ...Object.entries(cases),
    ...["Git workspace", "Delete all Ghost data", "a project's page", "Search"].map(onSlow),
  ];
  await fewAtOnce(every, async ([name, one]) => {
    const { context, drawn, ways } = await opened(one, "", 700);
    for (const { after, ...frame } of drawn) {
      const { after: _, ...first } = drawn[0];
      assert.deepEqual(
        frame,
        first,
        what(`${name} stands still, ${after} ms after it was asked for`),
      );
    }
    assert.equal(drawn[0].says, "", what(`${name} says nothing of answers that come at once`));
    assert.equal(drawn[0].gap, 0, what(`${name} has its answers on its edge`));
    assert.deepEqual(ways, [], what(`${name} opens at its height`));
    await context.close();
  });
  const waiting = ["Git workspace", "Delete all Ghost data", "Fork", "a project's page"];
  // A computer that draws no frame between a slow answer's words and the answer (CI's Macs, now and
  // then) shows them to nobody: there the answer takes longer.
  const waits = async (name) => {
    for (const late of [900, 3000, 9000]) {
      const seen = await opened(cases[name], `=${late}`, late + 800);
      if (late === 9000 || seen.drawn.some(({ says }) => says)) return seen;
      await seen.context.close();
    }
  };
  await fewAtOnce(waiting, async (name) => {
    const { context, drawn, ways, page } = await waits(name);
    const [first, last] = [drawn[0], drawn.at(-1)];
    assert.ok(first.height < last.height, what(`${name} is drawn before a slow answer`));
    assert.deepEqual(
      [...new Set(drawn.map(({ top }) => top))],
      [first.top],
      what(`${name} holds its top`),
    );
    const said = drawn.find(({ says }) => says)?.after;
    assert.ok(said >= 250, what(`${name} says that it waits once it is slow, not at ${said} ms`));
    assert.equal(last.says, "", what(`${name} no longer says so`));
    assert.deepEqual(
      ways,
      [[`${first.height}px`, `${last.height}px`]],
      what(`${name} glides to its height, once`),
    );
    const heights = drawn.map(({ height }) => height);
    assert.deepEqual(
      heights,
      heights.toSorted((a, b) => a - b),
      what(`${name} only grows`),
    );
    assert.equal(last.gap, 0, what(`${name} has its answers on its edge in the end`));
    assert.deepEqual(
      await page
        .locator(".g-dialog[open], .overlay-panel")
        .evaluate((node) => [node.style.height, node.style.willChange, node.dataset.gliding]),
      ["", "", undefined],
      what(`${name} leaves nothing of the way behind`),
    );
    await context.close();
  });
  // One in the middle of the window: what comes under its rows moves nothing above it, until there
  // is no more room under it, and a step that is short for a moment does not make it dip.
  const { context, page, drawn } = await opened(
    { at: "preview=chat-dialogs&dialog=export" },
    "",
    400,
  );
  const [{ top, height }] = drawn;
  assert.equal(Math.round(top + height / 2), 450, what("a dialog opens in the middle"));
  const after = (step) =>
    page.evaluate(
      ([step, ms]) =>
        new Promise((done) => {
          const body = document.querySelector("dialog[open] .g-dialog-body");
          const block = document.querySelector("[data-block]") ?? document.createElement("div");
          block.setAttribute("data-block", "");
          const set = (height) => {
            block.style.height = `${height}px`;
            if (!block.isConnected) body.prepend(block);
          };
          window.__frames.length = 0;
          const began = performance.now();
          set(step[0]);
          if (step[1] !== undefined)
            setTimeout(() => {
              set(step[1]);
              window.__moment = performance.now() - began;
            }, 30);
          setTimeout(() => done([...window.__frames]), ms);
        }),
      [step, 700],
    );
  /**
   * A step that is short for longer than that wait, on a computer that stands still in it. It stops
   * in the first frame in which the dialog's way down counts its time, however far apart they are.
   */
  const stopped = () =>
    page.evaluate(async () => {
      const dialog = document.querySelector("dialog[open]");
      const block = document.querySelector("[data-block]");
      window.__frames.length = 0;
      block.style.height = "0px";
      window.__moment = Number.NaN;
      for (let frame = 0; frame < 60 && !(window.__moment > 0); frame += 1) {
        await new Promise(requestAnimationFrame);
        const way = dialog.getAnimations().find(({ playState }) => playState === "running");
        window.__moment = Number(way?.currentTime);
      }
      const stop = performance.now();
      while (performance.now() - stop < 160);
      await new Promise((next) => setTimeout(next));
      block.style.height = "200px";
      await new Promise((next) => setTimeout(next, 500));
      return [...window.__frames];
    });
  const grown = await after([200]);
  assert.deepEqual(
    [new Set(grown.map((one) => one.top)).size, grown.at(-1).top, grown.at(-1).height],
    [1, top, height + 200],
    what("a dialog that grows holds its top"),
  );
  // The moment is shorter than a dialog waits before it goes down (LULL_MS, dialogPlace.ts). On a
  // busy computer, CI's Macs now and then, it can be longer: then it was none, and comes again. And
  // the first frame after that wait may come late: until 27 December 2026 the dialog was halfway
  // down in it, and went up again.
  for (const [name, step] of [
    ["a step that is short for a moment", () => after([0, 200])],
    ["a step that is short until a computer goes on", stopped],
  ]) {
    let short = [];
    for (let turn = 0, moment = Number.POSITIVE_INFINITY; !(moment <= 70); turn += 1) {
      assert.ok(turn < 12, what(`${name} is so for a moment, not for ${moment} ms`));
      await page.locator("dialog[open]:not([data-gliding])").waitFor();
      short = await step();
      moment = await page.evaluate(() => window.__moment);
    }
    const heights = [...new Set(short.map((one) => one.height))];
    assert.deepEqual(heights, [height + 200], what(`${name} moves nothing`));
  }
  const high = (await after([500])).at(-1);
  assert.deepEqual(
    [high.top, high.top + high.height],
    [900 - 16 - high.height, 900 - 16],
    what("a dialog goes up once there is no more room under it"),
  );
  await page.setViewportSize({ width: 960, height: 640 });
  const small = await after([0]);
  assert.ok(
    small.at(-1).top >= 16 && small.at(-1).top + small.at(-1).height <= 640 - 16,
    what("a dialog stays inside a window that becomes smaller"),
  );
  await context.close();
}

/**
 * A tab chosen in a page over the window: what it shows is there in its first frame, and nothing in
 * it moves as the answers come. The worktrees a project kept came between its folders and its
 * removal, and the sheet of a Context file beside its list.
 */
async function tabsOpenWhole(browser, what) {
  const tabs = {
    "a project's settings": {
      at: "preview=project&kept",
      tab: "project-tab-settings",
      parts: ".project-settings > *",
      last: "Remove project",
    },
    "a Context file": {
      at: "preview=factory",
      tab: "project-tab-context",
      parts: ".factory-files, .factory-sheet",
      last: "Last written",
    },
  };
  const recorded = () => {
    window.__tab = [];
    return () => {
      const seen = [...document.querySelectorAll(window.__parts)].filter((one) => one.offsetHeight);
      const [first] = seen;
      if (!first) return;
      const from = first.getBoundingClientRect().top;
      window.__tab.push(
        seen
          .map((one) => one.getBoundingClientRect())
          .map(({ top, height }) => `${Math.round(top - from)} ${Math.round(height)}`)
          .join(", "),
      );
    };
  };
  await Promise.all(
    Object.entries(tabs).map(async ([name, { at, tab, parts, last }]) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      patience(page, 12000);
      await page.addInitScript((parts) => {
        window.__parts = parts;
      }, parts);
      await page.addInitScript({ content: painted(recorded) });
      await page.goto(`${url}/?${at}&late`);
      await page.locator(".overlay-panel").waitFor();
      await page.getByTestId(tab).click();
      await page.waitForFunction(() => window.__tab.length > 30);
      assert.match(await page.locator(".overlay-page").innerText(), new RegExp(last), what(name));
      const states = [...new Set(await page.evaluate(() => window.__tab))];
      assert.equal(states.length, 1, what(`${name} is drawn once, not as ${states.join("; ")}`));
      await page.close();
    }),
  );
}

/**
 * The history of a chat, and one step out of it that is slow to read: the list the person pressed
 * it in stands as it was until there is something in its place.
 */
async function listStandsUntilRead(browser, what) {
  const context = await browser.newContext({
    viewport: { width: 960, height: 640 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  patience(page, 12000);
  await page.goto(`${url}/?preview=history&late`);
  await page.getByLabel("Chat details and controls").first().click();
  await page.getByRole("button", { name: "Conversation history" }).click();
  const list = page.locator(".conversation-turns");
  await list.waitFor();
  const frames = await list.evaluate(async (list) => {
    const stands = () => (list.isConnected ? `stands at ${list.offsetTop}` : "gone");
    const seen = [stands()];
    window.lateAnswers.hold();
    [...list.querySelectorAll("button")].find((one) => one.textContent === "Fork here").click();
    const began = performance.now();
    while (performance.now() - began < 400) {
      await new Promise(requestAnimationFrame);
      if (stands() !== seen.at(-1)) seen.push(stands());
    }
    return seen;
  });
  assert.equal(frames.length, 1, what(`the history stands while a step is read: ${frames}`));
  await page.evaluate(() => window.lateAnswers.release());
  await list.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Review continuation" }).waitFor();
  await context.close();
}

/**
 * Search asks for its chats as it opens, and only for what is typed does it wait until the keys
 * pause. The page's clock stands meanwhile, so no slow computer has a say in it.
 */
async function searchAsksAtOnce(browser, what) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  patience(page, 12000);
  await page.clock.install();
  await page.goto(`${url}/?preview=settled`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.keyboard.press("ControlOrMeta+k");
  const drawn = page.locator("dialog[open]:not([data-waits])");
  await page.clock.runFor(40);
  await drawn
    .getByRole("option")
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  assert.equal(await drawn.count(), 1, what("Search waits before it asks for its chats"));
  const list = drawn.getByRole("listbox");
  assert.equal(
    await list.getAttribute("aria-busy"),
    "false",
    what("Search opens without an answer"),
  );
  await drawn.getByRole("combobox").fill("nothing is called this");
  await page.clock.runFor(40);
  assert.equal(await list.getAttribute("aria-busy"), "true", what("Search asks for every letter"));
  await page.clock.runFor(200);
  await drawn.locator('[aria-busy="false"]').waitFor();
  await context.close();
}

async function inspect(engine, launcher) {
  const browser = await launcher.launch();
  try {
    await dialogsHoldTheirPlace(browser, (text) => `${engine}: ${text}`);
    await searchAsksAtOnce(browser, (text) => `${engine}: ${text}`);
    await slowDraftIsMentioned(browser, (text) => `${engine}: ${text}`);
    await tabsOpenWhole(browser, (text) => `${engine}: ${text}`);
    await listStandsUntilRead(browser, (text) => `${engine}: ${text}`);
    if (values.only === "dialogs") return;
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        colorScheme: theme,
      });
      const page = await context.newPage();
      patience(page, 12000);
      // A row arrives in a moment (MakeRoom), which a slow machine looks past (GitHub's Macs, 1 and
      // 10 December 2026: an audit, a picture and a click come first there). Every row that is
      // ever asked to fade in is noted as it is asked, by the page, from before its own scripts
      // run. So is what the sidebar held when it was first there: its placeholders come 150 ms
      // later, which a slow machine needs only to look (GitHub's Macs, twice in December 2026).
      await page.addInitScript(() => {
        window.__arrived = new Set();
        window.__first = null;
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          if (options?.id === "room" && Array.isArray(frames) && frames[0]?.opacity === 0)
            window.__arrived.add(this.textContent ?? "");
          return animate.call(this, frames, options);
        };
        const note = () => {
          const section = document.querySelector(".chat-project-section");
          if (window.__first === null && section !== null)
            window.__first = {
              placeholders: document.querySelectorAll('[data-testid="chats-skeleton"]').length,
              empty: section.textContent.includes("will appear here"),
              busy: section.getAttribute("aria-busy"),
            };
        };
        new MutationObserver(note).observe(document, { subtree: true, childList: true });
      });
      const errors = [];
      uncaught(page, errors);
      const skeleton = page.getByTestId("chats-skeleton");
      const note = page.getByTestId("chats-opening");
      const fault = page.getByTestId("chats-error");
      const row = (title) => page.getByRole("button", { name: title, exact: false });
      const audit = async (what) =>
        assert.deepEqual(
          // The sidebar is what this fixture shows; the pane beside it is only the start picture.
          (await new AxeBuilder({ page }).include(".chat-sidebar").analyze()).violations,
          [],
          `${engine} ${theme} ${what}`,
        );

      // Nothing kept: placeholders after a beat, then the lists, and never a word of alarm.
      const answer = () => page.evaluate(() => window.lateAnswers.release());
      await page.goto(`${url}/?preview=opening&late=held`);
      await page.getByRole("heading", { name: "Projects" }).waitFor();
      const first = await page.evaluate(() => window.__first);
      assert.equal(first.placeholders, 0, "no placeholder on the first frame");
      assert.equal(first.empty, false, "not empty: not read yet");
      assert.equal(first.busy, "true", "the section says it is busy");
      await skeleton.waitFor();
      assert.equal(await skeleton.locator("li").count(), 6);
      assert.equal(await skeleton.getAttribute("aria-hidden"), "true");
      // Bars of the rows' own height, in ink, with no blur and no glow.
      const bar = await skeleton
        .locator("li")
        .first()
        .evaluate((item) => {
          const style = getComputedStyle(item, "::before");
          return {
            row: item.getBoundingClientRect().height,
            filter: style.filter,
            backdrop: style.backdropFilter ?? style.webkitBackdropFilter ?? "none",
            shadow: style.boxShadow,
            animation: style.animationName,
          };
        });
      assert.equal(bar.row, 30);
      assert.equal(bar.filter, "none");
      assert.equal(bar.backdrop, "none");
      assert.equal(bar.shadow, "none");
      assert.equal(bar.animation, "shimmer");
      assert.equal(await fault.count(), 0);
      assert.equal(await note.count(), 0, "a short wait is not mentioned");
      await audit("placeholders");
      await page.screenshot({ path: resolve(out, `${engine}-placeholders-${theme}.png`) });
      await answer();
      await row("Tidy the sidebar").waitFor();
      assert.equal(await skeleton.count(), 0, "the lists take the placeholders' place");
      assert.equal(await page.locator(".chat-projects[data-settled]").count(), 1);
      assert.equal(await page.locator(".chat-project-section[aria-busy]").count(), 0);
      assert.equal(await note.count(), 0);

      // A wait long enough to notice is named, quietly, and the name goes with the wait.
      await page.goto(`${url}/?preview=opening&late=held`);
      await note.waitFor();
      assert.equal(await note.textContent(), "Finishing the last session");
      assert.equal(await note.getAttribute("role"), "status");
      assert.equal(await fault.count(), 0, "starting is not a fault");
      await page.screenshot({ path: resolve(out, `${engine}-late-${theme}.png`) });
      await answer();
      await row("Tidy the sidebar").waitFor();
      assert.equal(await note.count(), 0);

      // Lists kept from the last launch: on the first frame, at rest, with no placeholder at all.
      await page.goto(`${url}/?preview=opening&kept&late=held`);
      await row("Fix the login flow").waitFor();
      assert.equal(await row("A chat deleted since").count(), 1);
      assert.equal(await row("Tidy the sidebar").count(), 0);
      // The chat that was working when the list was kept is not working now, and waits on no one.
      assert.equal(await page.getByRole("region", { name: "Needs you" }).count(), 0);
      assert.equal(await page.locator(".chat-project-section[aria-busy]").count(), 0);
      await audit("kept lists");
      await page.screenshot({ path: resolve(out, `${engine}-kept-${theme}.png`) });
      // A kept row can be opened before the database answers.
      await row("Ship the release notes").click();
      assert.equal(await page.evaluate(() => document.body.dataset.openedChat), "chat-notes");
      // Nor does the word about a long wait move one: until 27 December 2026 it came above them and
      // pushed all of them 48 px down. The folded sidebar has no room for it.
      const kept = await row("Fix the login flow").boundingBox();
      await note.waitFor();
      assert.equal(await skeleton.count(), 0, "kept lists never show placeholders");
      assert.deepEqual(
        await row("Fix the login flow").boundingBox(),
        kept,
        "a row stays where it is while the wait is mentioned",
      );
      const fold = (folded) =>
        page.locator(".chat-app").evaluate((app, folded) => {
          app.dataset.sidebarCollapsed = folded;
        }, folded);
      await fold(true);
      assert.equal(await note.isVisible(), false, "a folded sidebar mentions no wait");
      await fold(false);
      // The database's answer: the deleted chat leaves, the new one rises in, the rest stay put.
      await answer();
      await row("Tidy the sidebar").waitFor();
      assert.equal(await row("A chat deleted since").count(), 0);
      await page.waitForFunction(() => window.__arrived.size > 0);
      const arrived = await page.evaluate(() => [...window.__arrived]);
      assert.equal(arrived.length, 1, "only the new chat arrives");
      assert.match(arrived[0], /Tidy the sidebar/);
      assert.equal(await page.locator(".chat-projects[data-settled]").count(), 0);
      const after = await row("Fix the login flow").boundingBox();
      assert.deepEqual(after, kept, "a row that stays does not move");
      assert.equal(await note.count(), 0);

      // A real fault is an error with the way to read again; reading again clears it.
      await page.goto(`${url}/?preview=opening&fail&late=150`);
      await fault.waitFor();
      assert.match(await fault.textContent(), /The disk is full\./);
      assert.equal(await skeleton.count(), 0);
      assert.equal(await note.count(), 0);
      await audit("fault");
      await page.screenshot({ path: resolve(out, `${engine}-fault-${theme}.png`) });
      await fault.getByRole("button", { name: "Retry", exact: true }).click();
      await row("Tidy the sidebar").waitFor();
      assert.equal(await fault.count(), 0);

      if (theme === "light") await firstChatIsWhole(page, (text) => `${engine}: ${text}`);
      assert.deepEqual(errors, [], `${engine} ${theme} page errors`);
      await context.close();
    }

    // Reduced motion: the placeholders are still, and the lists take their place at once.
    const still = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const page = await still.newPage();
    patience(page, 12000);
    await page.goto(`${url}/?preview=opening&late=held`);
    const skeleton = page.getByTestId("chats-skeleton");
    await skeleton.waitFor();
    const motion = await skeleton
      .locator("li")
      .first()
      .evaluate((item) => getComputedStyle(item, "::before").animationDuration);
    assert.equal(motion, "0s", "no sheen with reduced motion");
    await page.evaluate(() => window.lateAnswers.release());
    await page.getByRole("button", { name: "Tidy the sidebar", exact: false }).waitFor();
    const settle = await page
      .locator(".chat-projects")
      .evaluate((list) => getComputedStyle(list).animationDuration);
    assert.equal(settle, "0s", "no fade with reduced motion");
    await still.close();
    console.log(
      `${engine}: the sidebar opens from kept lists, placeholders, a late answer and a fault, the first chat whole, and dialogs whole and in their place`,
    );
  } finally {
    await browser.close();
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
  await ready();
  for (const engine of values.engines.split(",")) {
    const launcher = { chromium, webkit }[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    await inspect(engine, launcher);
  }
} finally {
  server?.kill();
}
