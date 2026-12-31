/**
 * Browser fixture evidence for the sidebar while the app opens (`?preview=opening`). No native
 * window and no database: the lists are invented and answer when the fixture says.
 *
 * The window's first frame shows the projects and chats the last launch kept, at rest, and the
 * database's own lists take their place without the rows that stay moving. With nothing kept the
 * sidebar draws placeholders, but never for a list that answers at once; a wait long enough to
 * notice is named in one quiet line, never as an error; a real fault stays an error with Retry.
 * The first chat that is opened after it (`?preview=tour&late`) is whole from its first frame, and so
 * is every menu, every dialog and every page over the window, which hold their place from then on.
 * What a press would have to wait for is done before it: the code of a chat's view is read while no
 * chat is open, and a menu is drawn as the hand comes to its button.
 * Usage: node scripts/check-opening.mjs [--server URL] [--engines chromium,webkit] [--only dialogs]
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder from "./audit.mjs";
import { takeClock } from "./clock.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { fewAtOnce } from "./lanes.mjs";
import { painted } from "./painted.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
    only: { type: "string" },
  },
});
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/opening-browser");
const server = await previewServer(values.server);
const url = server.url;
await mkdir(out, { recursive: true });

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
  await takeClock(page);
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
    // Until `ms` after it was asked for, and a while after it was drawn: a slow computer comes to
    // that so late that there was nothing to look at yet (one of GitHub's Macs, 27 December 2026).
    await page.waitForFunction((ms) => {
      const shown = window.__frames.find(({ drawn }) => drawn)?.after;
      return window.__frames.at(-1)?.after > Math.max(ms, shown + 300);
    }, ms);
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
  const after = (tall) =>
    page.evaluate(async (tall) => {
      const body = document.querySelector("dialog[open] .g-dialog-body");
      const block = document.querySelector("[data-block]") ?? document.createElement("div");
      block.setAttribute("data-block", "");
      window.__frames.length = 0;
      block.style.height = `${tall}px`;
      if (!block.isConnected) body.prepend(block);
      await new Promise((next) => setTimeout(next, 700));
      return [...window.__frames];
    }, tall);
  /**
   * A step that is short for two frames, or one in which the computer stands still for `ms` between
   * them, longer than a dialog waits before it goes down (LULL_MS, dialogPlace.ts). It is counted in
   * frames, so that a slow computer gets the same step.
   */
  const short = (ms) =>
    page.evaluate(async (ms) => {
      const frame = () => new Promise(requestAnimationFrame);
      const block = document.querySelector("[data-block]");
      window.__frames.length = 0;
      block.style.height = "0px";
      await frame();
      await frame();
      if (ms) {
        for (const stop = performance.now() + ms; performance.now() < stop; );
        await frame();
        await frame();
      }
      block.style.height = "200px";
      await new Promise((next) => setTimeout(next, 500));
      return [...window.__frames];
    }, ms);
  const grown = await after(200);
  assert.deepEqual(
    [new Set(grown.map((one) => one.top)).size, grown.at(-1).top, grown.at(-1).height],
    [1, top, height + 200],
    what("a dialog that grows holds its top"),
  );
  // Until 27 December 2026 a computer that stood still for longer than the wait had the dialog
  // halfway down in its next frame, or in the one after that, and up again.
  for (const [name, ms] of [
    ["a step that is short for a moment", 0],
    ["a step that is short until a computer goes on", 160],
  ]) {
    await page.locator("dialog[open]:not([data-gliding])").waitFor();
    const heights = [...new Set((await short(ms)).map((one) => one.height))];
    assert.deepEqual(heights, [height + 200], what(`${name} moves nothing`));
  }
  const high = (await after(500)).at(-1);
  assert.deepEqual(
    [high.top, high.top + high.height],
    [900 - 16 - high.height, 900 - 16],
    what("a dialog goes up once there is no more room under it"),
  );
  await page.setViewportSize({ width: 960, height: 640 });
  const small = await after(0);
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
 * Every menu is whole and in its place in its first frame, opened by its button, by a key or by its
 * shortcut, the first time and again: what it holds is drawn only then (Popover.tsx). Until 28
 * December 2026 the model menu opened a row too low, and in the smallest window the one that says
 * where a chat works stood under its button for a frame, before it stood over it.
 */
async function menusOpenWhole(browser, what) {
  const places = {
    "a chat": {
      at: "preview=tour&late",
      open: async (page) => {
        await page.getByTestId("chat-row").filter({ hasText: "Fix the checkout total" }).click();
        await page.locator('[data-testid="turn-footer"]').first().waitFor();
      },
      menus: 8,
    },
    "New chat": {
      at: "preview=new-worktree",
      open: (page) => page.locator(".new-chat-worktree-popover").waitFor(),
      menus: 3,
    },
    "the browser": { at: "preview=browser", only: ".browser-menu", menus: 1 },
    "the terminal": { at: "preview=terminal-panel", only: ".terminal-panel-shells", menus: 1 },
    "background tasks": { at: "preview=tasks-many", only: ".chat-task-overflow", menus: 1 },
    "the notices": { at: "preview=agent-updates&app-update=available", menus: 2 },
  };
  const recorded = () => {
    window.__menus = [];
    window.__begun = [];
    // A menu's way in as it begins, and the size it begins at. How far it has come by the first frame
    // says how busy the machine is: on one Mac it was over by then.
    const begins = ({ target, animationName }) => {
      if (animationName !== "ui-menu-in") return;
      const way = target.getAnimations().find((one) => one.animationName === animationName);
      const { a } = new DOMMatrixReadOnly(way.effect.getKeyframes()[0].transform);
      window.__begun.push(`${target.parentElement.open ? "open" : "closed"} at ${a.toFixed(2)}`);
    };
    document.addEventListener("animationstart", begins, true);
    return () => {
      for (const menu of document.querySelectorAll(".chat-popover[open]:not([data-closing])")) {
        const panel = menu.querySelector(":scope > .chat-popover-panel");
        const { transformOrigin, maxHeight } = getComputedStyle(panel);
        const place = [panel.offsetLeft, panel.offsetTop, panel.offsetWidth, panel.offsetHeight];
        const holds = panel.querySelectorAll("*").length;
        window.__menus.push(
          `${holds} parts at ${place.join(" ")}, at most ${maxHeight}, out of ${transformOrigin}`,
        );
      }
    };
  };
  await fewAtOnce(Object.entries(places), async ([name, { at, open, only = "", menus }]) => {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
    patience(page, 12000);
    await page.addInitScript({ content: painted(recorded) });
    await page.goto(`${url}/?${at}`);
    const summaries = page.locator(`.chat-popover${only} > summary`).filter({ visible: true });
    await open?.(page);
    // What a menu hangs on may still be read: an update that was found shows its button a moment later.
    await summaries
      .nth(menus - 1)
      .waitFor()
      .catch(() => {});
    const count = await summaries.count();
    assert.ok(count >= menus, what(`${name} has ${count} menus, not ${menus}`));
    for (let index = 0; index < count; index += 1) {
      const summary = summaries.nth(index);
      const keys = await summary.getAttribute("aria-keyshortcuts");
      const called = await summary.evaluate((one) => one.parentElement.className);
      const ways = {
        "by its button": () => summary.click(),
        again: () => summary.click(),
        "by a key": async () => {
          await summary.focus();
          await page.keyboard.press("Enter");
        },
        ...(keys && { "by its shortcut": () => page.keyboard.press("Control+.") }),
      };
      for (const [way, act] of Object.entries(ways)) {
        await page.evaluate(() => {
          window.__menus.length = 0;
          window.__begun.length = 0;
        });
        await act();
        await page.waitForFunction(() => window.__menus.length > 12);
        const states = [...new Set(await page.evaluate(() => window.__menus))];
        const opened = `${name}: ${called}, opened ${way},`;
        assert.equal(states.length, 1, what(`${opened} is drawn once, not ${states.join("; ")}`));
        assert.doesNotMatch(states[0], /^0 parts/, what(`${opened} holds something`));
        // Every time, and not only where the browser waits with it until the menu is open.
        const begun = await page.evaluate(() => window.__begun);
        assert.deepEqual(begun, ["open at 0.90"], what(`${opened} grows out of its button`));
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".chat-popover[open]"));
      }
    }
    await page.close();
  });
  // In a window too short for the whole model menu the menu scrolls, and its list in it. A wheel that
  // has the list at its end goes on with the menu, also in one that was only just drawn.
  const page = await browser.newPage({ viewport: { width: 960, height: 400 } });
  patience(page, 12000);
  await page.goto(`${url}/?preview=settled&agents=lineup`);
  const menu = page.locator(".chat-model-popover").first();
  await menu.locator(":scope > summary").click();
  await page.getByTestId("picker-more-models").click();
  const wheeled = await menu.evaluate((menu) => {
    const panel = menu.querySelector(":scope > .chat-popover-panel");
    const list = menu.querySelector(".chat-model-scroll");
    const turn = () => {
      const event = new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true });
      list.firstElementChild.dispatchEvent(event);
      return panel.scrollTop;
    };
    const [before, first] = [panel.scrollTop, turn()];
    list.scrollTop = list.scrollHeight;
    return {
      scrolls: panel.scrollHeight > panel.clientHeight && list.scrollHeight > list.clientHeight,
      inTheList: first - before,
      atItsEnd: turn() - first > 0,
    };
  });
  assert.deepEqual(
    wheeled,
    { scrolls: true, inTheList: 0, atItsEnd: true },
    what("a wheel at the end of the models goes on with the menu"),
  );
  await page.close();
}

/**
 * A menu nobody came to holds nothing: a chat has nine of them, and one that opened drew them all.
 * The pointer or the keyboard that comes to its button has it drawn, still closed, before the press.
 */
async function menusAreDrawnAsTheHandComes(browser, what) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  patience(page, 12000);
  await page.goto(`${url}/?preview=settled`);
  const menus = page.locator(".chat-popover").filter({ visible: true });
  await menus.nth(2).waitFor();
  const held = () =>
    menus.evaluateAll((all) =>
      all.map((menu) => {
        const panel = menu.querySelector(":scope > .chat-popover-panel");
        return `${menu.open ? "open" : "closed"}, ${panel.childElementCount > 0 ? "drawn" : "empty"}`;
      }),
    );
  const nobody = await held();
  assert.deepEqual([...new Set(nobody)], ["closed, empty"], what("a menu nobody came to is drawn"));
  const ways = {
    "the pointer": (button) => button.hover(),
    "the keyboard": (button) => button.focus(),
  };
  for (const [index, [who, comes]] of Object.entries(ways).entries()) {
    await comes(menus.nth(index).locator(":scope > summary"));
    await page
      .waitForFunction(
        (index) =>
          [...document.querySelectorAll(".chat-popover")]
            .filter((menu) => menu.checkVisibility())
            .at(index)
            .querySelector(":scope > .chat-popover-panel").childElementCount > 0,
        index,
        { timeout: 5000 },
      )
      .catch(() => {});
    assert.deepEqual(
      await held(),
      nobody.map((state, one) => (one <= index ? "closed, drawn" : state)),
      what(`${who} that comes to a menu's button has that one drawn, and it stays closed`),
    );
  }
  await page.close();
}

/**
 * The code of a chat's view is read before the first chat is opened (viewAhead.tsx), or the press
 * would wait for it: a whole view is drawn once, out of the page, and nothing of it stays.
 */
async function viewIsReadAhead(browser, what) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  patience(page, 12000);
  const errors = [];
  uncaught(page, errors);
  page.on("console", (line) => line.type() === "error" && errors.push(line.text()));
  await page.addInitScript(() => {
    window.__ahead = [];
    const append = Node.prototype.appendChild;
    Node.prototype.appendChild = function (child) {
      const added = append.call(this, child);
      // A root of React's own that is not in the page. It is given what it holds in one piece.
      if (!this.isConnected && Object.keys(this).some((key) => key.startsWith("__reactContainer")))
        window.__ahead.push({
          root: this,
          view: child.matches('[data-testid="chat-view"]'),
          words: child.textContent,
          footer: child.querySelectorAll('[data-testid="turn-footer"]').length,
          box: child.querySelectorAll(".chat-composer").length,
          onThePage: document.querySelectorAll('[data-testid="chat-view"]').length,
        });
      return added;
    };
  });
  await page.goto(`${url}/?preview=tour`);
  const row = page.getByTestId("chat-row").filter({ hasText: "Fix the checkout total" });
  await row.waitFor();
  await page
    .waitForFunction(() => window.__ahead.length > 0, null, { timeout: 8000 })
    .catch(() => {});
  const ahead = () => page.evaluate(() => window.__ahead.map(({ root, ...said }) => said));
  const [first] = await ahead();
  assert.ok(first, what("a chat's view is read while no chat is open"));
  assert.match(first.words, /Hello[\s\S]*A word and code\./, what("it is read with a turn in it"));
  assert.deepEqual(
    { ...first, words: undefined },
    { view: true, words: undefined, footer: 1, box: 1, onThePage: 0 },
    what("the whole view is read, and none of it on the page"),
  );
  await page.waitForFunction(() => window.__ahead[0].root.childNodes.length === 0);
  await row.click();
  await page.locator('[data-testid="turn-footer"]').first().waitFor();
  assert.equal((await ahead()).length, 1, what("a chat's view is read ahead once"));
  assert.deepEqual(errors, [], what("reading a view ahead says nothing"));
  await page.close();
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
  await takeClock(page);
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
    await menusOpenWhole(browser, (text) => `${engine}: ${text}`);
    await menusAreDrawnAsTheHandComes(browser, (text) => `${engine}: ${text}`);
    await viewIsReadAhead(browser, (text) => `${engine}: ${text}`);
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
      assert.match(await fault.textContent(), /The disk is full, so Ghost paused saving\./);
      assert.equal(await skeleton.count(), 0);
      assert.equal(await note.count(), 0);
      await audit("fault");
      await page.screenshot({ path: resolve(out, `${engine}-fault-${theme}.png`) });
      await fault.getByRole("button", { name: "Retry", exact: true }).click();
      await row("Tidy the sidebar").waitFor();
      // The refreshed rows and the end of the failed read arrive separately.
      await fault.waitFor({ state: "detached" });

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
      `${engine}: the sidebar opens from kept lists, placeholders, a late answer and a fault, the first chat whole, and menus and dialogs whole and in their place`,
    );
  } finally {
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
