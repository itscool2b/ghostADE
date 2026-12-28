/**
 * Browser fixture evidence that panes slide (components/PaneRoom.tsx). What stands beside a pane that
 * opens, closes or folds starts exactly where it stood and ends where it stands; the pane comes in
 * from its edge; the browser's pane never travels, since its page is a window of its own that is laid
 * over its place; a chat held at its bottom stays held; nothing scrolls sideways meanwhile and nothing
 * is left on it afterwards; and all that moved, in a list that makes room too, still answers after a
 * dialog has been open in between. With reduced motion, or where the processor draws the window,
 * nothing moves at all. A scroll bar that takes room, as on Windows, moves nothing when it comes. And
 * the sidebar folds without a glimpse of the tips that say its rows' names in the rail.
 *
 * What is asked of the page is read as it is asked, not caught in a frame, so a slow machine sees what
 * a fast one does.
 * Usage: node scripts/check-panes.mjs [--server URL] [--engines chromium,webkit]
 */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";

const { values } = parseArgs({
  options: { server: { type: "string" }, engines: { type: "string", default: engineList() } },
});
const url = values.server ?? (await previewUrl());

/** Notes every part that is sent on its way, and where the browser's page stands in every frame. */
const watch = () => {
  window.__sent = [];
  window.__moved = new Set();
  window.__page = [];
  window.__sideways = 0;
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    if (options?.id === "room") {
      window.__moved.add(this);
      const [, x = "0", y = "0"] = /translate\((.+)px, (.+)px\)/.exec(frames[0].transform) ?? [];
      const now = this.getBoundingClientRect();
      window.__sent.push({
        part: this.getAttribute("class") ?? this.parentElement.className,
        x: Number(x),
        y: Number(y),
        left: now.left,
        top: now.top,
        seen: frames[0].opacity === undefined,
        fill: options.fill ?? "none",
      });
    }
    return animate.call(this, frames, options);
  };
  const look = () => {
    const page = document.querySelector(".browser-panel");
    if (page) window.__page.push(page.getBoundingClientRect().left);
    const log = document.querySelector(".chat-transcript");
    if (log && log.offsetHeight > log.clientHeight) window.__sideways += 1;
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};

const near = (one, other) => Math.abs(one - other) <= 1;

/**
 * A dialog of the app's kind opens and closes. Chromium keeps the style of what has moved until it
 * throws the animation away, and here it does so while the dialog is open: see lib/send.ts.
 */
const dialogComesAndGoes = (page) =>
  page.evaluate(async () => {
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const dialog = Object.assign(document.createElement("dialog"), {
      className: "g-root g-dialog",
      textContent: "Between two ways",
    });
    document.body.append(dialog);
    dialog.showModal();
    await wait(250);
    for (let round = 0; round < 3; round++) {
      window.gc?.();
      await wait(20);
    }
    dialog.close();
    await wait(100);
    dialog.remove();
  });

/** What has moved so far, is in view, and does not answer where it stands. */
const dead = (page) =>
  page.evaluate(() =>
    [...window.__moved]
      .filter((part) => {
        const { left, top, width, height } = part.getBoundingClientRect();
        const [x, y] = [left + width / 2, top + height / 2];
        if (!part.isConnected || !width || !height || !document.elementFromPoint(x, y))
          return false;
        if (getComputedStyle(part).pointerEvents === "none") return false;
        return !document.elementsFromPoint(x, y).some((at) => part.contains(at));
      })
      .map((part) => part.getAttribute("class") ?? part.textContent.slice(0, 40)),
  );

async function inspect(engine, launcher) {
  const browser = await launcher.launch(
    engine === "chromium" ? { args: ["--js-flags=--expose-gc"] } : {},
  );
  /** Opens a preview; `act` presses something and says what moved for it. */
  const open = async (query, viewport, options = {}) => {
    const page = await browser.newPage({ viewport, ...options });
    patience(page, 12000);
    await page.addInitScript(watch);
    await page.goto(`${url}/?${query}`);
    await page.locator(".chat-dock").waitFor();
    // Everything that is there from the start has come in and settled.
    await page.waitForTimeout(600);
    const place = (selector) =>
      page
        .locator(selector)
        .first()
        .evaluate((part) => {
          const { left, top } = part.getBoundingClientRect();
          return { left, top };
        });
    const act = async (selector, parts, { still = false } = {}) => {
      const stood = {};
      for (const part of parts) stood[part] = await place(`.${part}`);
      const { left: dock } = await place(".chat-dock");
      await page.evaluate(() => {
        window.__sent = [];
        window.__page = [];
      });
      await page.locator(selector).first().click();
      // On a slow machine it has not begun yet. Where nothing moves, the chat has made room at once.
      if (still)
        await page.waitForFunction((stood) => {
          const now = document.querySelector(".chat-dock").getBoundingClientRect().left;
          return Math.abs(now - stood) > 1;
        }, dock);
      else await page.waitForFunction(() => window.__sent.length > 0);
      await page.waitForFunction(() => {
        const moving = document.getAnimations().some((animation) => animation.id === "room");
        return !moving && !document.querySelector("[data-gliding]");
      });
      await page.waitForTimeout(100);
      const seen = await page.evaluate(() => ({
        sent: window.__sent,
        page: [...new Set(window.__page.map(Math.round))],
        sideways: window.__sideways,
        left: document.querySelectorAll(
          '[data-gliding], [style*="--pane-rising"], [style*="will-change"]',
        ).length,
      }));
      assert.equal(seen.sideways, 0, `${engine} ${query}: the transcript scrolled sideways`);
      assert.equal(seen.left, 0, `${engine} ${query}: something of the way is left on the page`);
      const sent = (name) => seen.sent.find(({ part }) => part.split(" ").includes(name));
      for (const part of parts) {
        const way = sent(part);
        const stands = await place(`.${part}`);
        assert.ok(way, `${engine} ${query}: ${part} was simply there`);
        // It is measured in its new place, and starts where it stood.
        assert.ok(
          near(way.left, stands.left) &&
            near(way.left + way.x, stood[part].left) &&
            (way.y === 0 || near(way.top + way.y, stood[part].top)),
          `${engine} ${query}: ${part} stood at ${JSON.stringify(stood[part])}, was sent ${JSON.stringify(way)} and stands at ${JSON.stringify(stands)}`,
        );
      }
      return { ...seen, sent };
    };
    return { page, act };
  };

  try {
    // Changes opens: the column and the message box make room, and the pane comes in from the right.
    const wide = { width: 1280, height: 800 };
    const changes = 'button[aria-label="Changes"]';
    const fold = ".chat-sidebar-toggle";
    const column = ["chat-virtual-rows", "chat-dock"];
    const beside = await open("preview=settled&sidebar=busy", wide);
    const opened = await beside.act(changes, column);
    assert.ok(opened.sent("chat-dock").x > 90, `${engine}: the message box had somewhere to go`);
    assert.deepEqual(
      [opened.sent("changes-panel")?.x, opened.sent("changes-panel")?.seen],
      [24, false],
      `${engine}: Changes comes in from the right`,
    );
    assert.equal(opened.sent("changes-panel").fill, "none", `${engine}: and no way stays behind`);

    // The sidebar folds beside it: the chat's half goes, and the pane keeps its place.
    const sidebar = async () => (await beside.page.locator(".chat-sidebar").boundingBox()).width;
    const unfoldedWidth = await sidebar();
    const folded = await beside.act(fold, [...column, "chat-header-who", "chat-sidebar-toggle"]);
    // As far as the sidebar gives way: a folded one is wider on a Mac, and WebKit here counts as one.
    const way = unfoldedWidth - (await sidebar());
    assert.ok(way > 150, `${engine}: the sidebar folds by ${way}`);
    assert.ok(
      near(folded.sent("chat-header-who").x, way),
      `${engine}: the title goes ${folded.sent("chat-header-who").x} of ${way}`,
    );
    assert.equal(folded.sent("changes-panel"), undefined, `${engine}: the pane stays`);
    assert.equal(folded.sent("chat-rail")?.seen, false, `${engine}: the rail fades in`);
    const unfolded = await beside.act(fold, [...column, "chat-header-who", "chat-sidebar-toggle"]);
    assert.ok(near(unfolded.sent("chat-header-who").x, -way), `${engine}: and back`);
    assert.equal(unfolded.sent("chat-project-scroll")?.seen, false, `${engine}: the list fades in`);
    // Closing, the pane is gone at once and the column takes its room back.
    const closed = await beside.act(changes, column);
    assert.ok(closed.sent("chat-dock").x < -90, `${engine}: the message box goes back`);
    // A dialog between two ways, and all of it still answers: the chat, and the lists of the sidebar.
    await dialogComesAndGoes(beside.page);
    await beside.act(changes, column);
    await beside.act(changes, column);
    assert.deepEqual(await dead(beside.page), [], `${engine}: dead after a dialog and a pane`);
    const project = ".chat-project-fold >> nth=0";
    await beside.act(project, []);
    await dialogComesAndGoes(beside.page);
    await beside.act(project, []);
    assert.deepEqual(await dead(beside.page), [], `${engine}: dead after a dialog and a list`);
    await beside.page.close();

    // The browser's pane fades in where it stands, and its page is never seen anywhere else.
    const browsing = await open("preview=browser&share=0.5", { width: 1440, height: 800 });
    const toggle = ".chat-browser-toggle";
    if ((await browsing.page.locator(".browser-panel").count()) > 0) await browsing.act(toggle, []);
    const page = await browsing.act(toggle, ["chat-dock"]);
    assert.deepEqual(
      [page.sent("browser-panel")?.x, page.sent("browser-panel")?.seen],
      [0, false],
      `${engine}: the browser's pane only fades in`,
    );
    assert.equal(page.page.length, 1, `${engine}: the page travelled: ${page.page}`);
    await browsing.page.close();

    // The terminal comes up from below, and the message box and the words ride up on it. The chat is
    // longer than its view: held at its bottom before, it is held there after.
    const short = await open("preview=terminal-panel&tabs=2&height=280", {
      width: 1280,
      height: 620,
    });
    const held = () =>
      short.page
        .locator(".chat-transcript")
        .evaluate((log) => Math.abs(log.scrollHeight - log.clientHeight - log.scrollTop) < 2);
    const terminal = ".chat-terminal-toggle";
    const down = await short.act(terminal, column);
    assert.equal(down.sent("chat-dock").y, -280, `${engine}: the message box goes down`);
    assert.ok(await held(), `${engine}: the chat is held at its bottom without the terminal`);
    const up = await short.act(terminal, column);
    assert.equal(up.sent("terminal-panel").y, 280, `${engine}: the terminal comes up`);
    assert.equal(up.sent("chat-dock").y, 280, `${engine}: the message box rides on it`);
    assert.ok(await held(), `${engine}: and over it`);
    await short.page.close();

    // In a narrow window Changes lies over the chat, which stays, and comes in whole.
    const narrow = await open("preview=settled", { width: 1000, height: 700 });
    const over = await narrow.act(changes, []);
    const sheet = over.sent("changes-panel");
    assert.ok(sheet.seen && sheet.x > 300, `${engine}: the sheet is never seen through`);
    assert.equal(over.sent("chat-dock"), undefined, `${engine}: the chat stays under it`);
    await narrow.page.close();

    // Nothing moves with reduced motion, in the system or in Ghost, nor without a graphics card.
    for (const [how, options, set] of [
      ["the system's reduced motion", { reducedMotion: "reduce" }, null],
      ["Ghost's own", {}, ["motion", "reduced"]],
      ["the processor drawing", {}, ["paint", "cpu"]],
    ]) {
      const still = await open("preview=settled&sidebar=busy", wide, options);
      if (set)
        await still.page.evaluate(([name, value]) => {
          document.documentElement.dataset[name] = value;
        }, set);
      for (const press of [changes, fold]) {
        const { sent } = await still.act(press, [], { still: true });
        assert.equal(sent("chat-dock"), undefined, `${engine}: the message box moved under ${how}`);
      }
      assert.deepEqual(await still.page.evaluate(() => window.__sent), [], `${engine}: ${how}`);
      await still.page.close();
    }
    const folds = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    patience(folds, 12000);
    await folds.goto(`${url}/?preview=settled&sidebar=busy`);
    const collapse = folds.getByRole("button", { name: "Collapse sidebar", exact: true });
    await collapse.waitFor();
    const tips = await collapse.evaluate(async (button) => {
      const rows = document.querySelectorAll(".chat-sidebar [data-tip]");
      const seen = new Set();
      button.click();
      for (const end = performance.now() + 300; performance.now() < end; ) {
        await new Promise(requestAnimationFrame);
        for (const row of rows) {
          const { content, opacity } = getComputedStyle(row, "::after");
          if (!["none", '""'].includes(content) && Number(opacity) > 0) seen.add(row.dataset.tip);
        }
      }
      return [...seen];
    });
    assert.deepEqual(tips, [], `${engine}: tips are seen as the sidebar folds`);
    console.log(`${engine}: panes come in from their edge, and the chat makes room for them`);
  } finally {
    await browser.close();
  }
}

/**
 * What scrolls keeps the room of its bar from the start (lib/scrollBar.ts): 12px on Windows, where
 * a chat's words went 8px to the left as it grew past its pane, and stood that far beside their
 * message box in every long one. Nor does its room push anything out at the side: setup's list of
 * agents had a second bar along its foot. Chromium hides its bars from a script unless it is told not
 * to.
 */
async function barsMoveNothing() {
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  const chat = "preview=settled&sidebar=busy";
  const cases = [
    { at: chat, scroller: ".chat-transcript", part: ".chat-virtual-row", level: ".chat-composer" },
    { at: chat, scroller: ".chat-project-scroll", part: '[data-testid="chat-row"]' },
    { at: "preview=project", scroller: ".overlay-page", part: ".overlay-page section" },
    { at: "preview=git", scroller: ".g-dialog-body", part: ".g-dialog-body > *" },
    { at: "preview=git", scroller: ".g-dialog-body", part: ".g-dialog-body footer > :last-child" },
    { at: "preview=settings", scroller: ".settings-sidebar nav", part: "nav button" },
  ];
  try {
    await Promise.all(
      cases.map(async ({ at, scroller, part, level }) => {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 420 },
          reducedMotion: "reduce",
        });
        patience(page, 12000);
        await page.goto(`${url}/?${at}&os=windows`);
        await page.locator(part).first().waitFor();
        /** Whether it scrolls, how wide its bar is, and from where to where the part's words go. */
        const stands = async (height, scrolls) => {
          await page.setViewportSize({ width: 1280, height });
          await page.waitForFunction(
            ([scroller, scrolls]) => {
              const { scrollHeight, clientHeight } = document.querySelector(scroller);
              return scrollHeight > clientHeight === scrolls;
            },
            [scroller, scrolls],
          );
          return page.evaluate(
            ([scroller, part, level]) => {
              const box = (selector) => {
                const node = document.querySelector(selector);
                const { left, right } = node.getBoundingClientRect();
                const { paddingLeft, paddingRight } = getComputedStyle(node);
                return [
                  left + Number.parseFloat(paddingLeft),
                  right - Number.parseFloat(paddingRight),
                ];
              };
              const { offsetWidth, clientWidth } = document.querySelector(scroller);
              return {
                bar: offsetWidth - clientWidth,
                part: box(part),
                level: level ? box(level) : null,
              };
            },
            [scroller, part, level],
          );
        };
        const low = await stands(420, true);
        const tall = await stands(8000, false);
        assert.equal(low.bar, 12, `${at}: ${scroller} has a bar that takes room`);
        assert.deepEqual(low.part, tall.part, `${at}: ${part} stands where it did without a bar`);
        if (level) assert.deepEqual(low.part, low.level, `${at}: ${part} is level with ${level}`);
        await page.close();
      }),
    );
    const setup = await browser.newPage({ viewport: { width: 1024, height: 675 } });
    patience(setup, 12000);
    await setup.goto(`${url}/?preview=setup&os=windows`);
    await setup.getByRole("button", { name: "Get started" }).click();
    await setup.getByRole("heading", { name: /^Found 3 agents/ }).waitFor();
    const agents = await setup.locator(".setup-scroll").evaluate(async (list) => {
      // The step's words come in from the side, which is no reason for a bar along the foot either.
      let foot = 0;
      for (const end = performance.now() + 900; performance.now() < end; ) {
        foot = Math.max(foot, list.offsetHeight - list.clientHeight);
        await new Promise(requestAnimationFrame);
      }
      const column = list.parentElement.getBoundingClientRect();
      const words = list.querySelector(".setup-agent-summary").getBoundingClientRect();
      return {
        foot,
        bar: list.offsetWidth - list.clientWidth,
        aside: list.scrollWidth - list.clientWidth,
        column: [column.left, column.right],
        words: [words.left, words.right],
      };
    });
    assert.equal(agents.bar, 12, "setup's agents have a bar that takes room");
    assert.equal(agents.foot, 0, "setup's agents have a bar along their foot as they come");
    assert.equal(agents.aside, 0, "setup's agents scroll sideways");
    assert.deepEqual(agents.words, agents.column, "setup's agents are as wide as their column");
    await setup.close();
    console.log("chromium: a scroll bar that takes room moves nothing when it comes");
  } finally {
    await browser.close();
  }
}

const launchers = { chromium, webkit };
await Promise.all(
  values.engines.split(",").map((engine) => {
    if (!launchers[engine]) throw new Error(`Unknown engine: ${engine}`);
    return inspect(engine, launchers[engine]);
  }),
);
if (values.engines.split(",").includes("chromium")) await barsMoveNothing();
