/** Real browser checks against development-only protocol fixtures. No agent processes or prompts. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder, { settled } from "./audit.mjs";
import { choose } from "./choose.mjs";
import { takeClock } from "./clock.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { hideWindow } from "./hidden.mjs";
import { painted, paints } from "./painted.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

/**
 * Finished turns fold their work under "Worked for" (owner, 4 November 2026). Checks that reach
 * into a finished turn's tool calls open every fold in view first; none folded is a no-op.
 */
const openWork = async (page) => {
  const closed = page.locator('[data-testid="worked-for"][aria-expanded="false"]');
  for (let left = await closed.count(); left > 0; left -= 1) await closed.first().click();
};

/**
 * Types into a field and goes on before the page has had a moment: presses `key` in the same task,
 * or waits `ms` and says which of `rows` stand. From out here every key comes after the page has
 * settled, and what a list offers between a letter and its answer is never seen.
 */
const typeAtOnce = (field, text, { key, ms, rows }) =>
  field.evaluate(
    async (node, { text, key, ms, rows }) => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set.call(node, text);
      node.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
      if (key)
        node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      if (!rows) return null;
      await new Promise((done) => setTimeout(done, ms));
      return [...document.querySelectorAll(rows)].map((row) => row.textContent);
    },
    { text, key, ms, rows },
  );

/**
 * Opens Search, types and presses Enter before it is drawn, and types on where there is more. False
 * where it had been drawn by then.
 */
const enterAtOnce = (page, text, ...more) =>
  page.evaluate(
    async ([text, ...more]) => {
      const press = (node, key, held) =>
        node.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }),
        );
      press(document.activeElement ?? document.body, "k", { code: "KeyK", ctrlKey: true });
      const field = () => document.querySelector('.command-palette [role="combobox"]');
      while (!field()) await new Promise((done) => setTimeout(done));
      const type = async (words) => {
        const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        set.call(field(), words);
        field().dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
      };
      if (text) await type(text);
      const waits = field().closest("[data-waits]") !== null;
      press(field(), "Enter");
      for (const words of more) await type(words);
      return waits;
    },
    [text, ...more],
  );

/**
 * A reader's way to the top: their wheel, then the jump. Without the wheel a page of history that
 * is still settling (up to 200 ms, longer on a busy machine) puts its own reading position back.
 */
const toTop = (log) =>
  log.evaluate((node) => {
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
    node.scrollTop = 0;
  });

/**
 * Settings opens over the chats, which stay mounted behind it and hidden (App.tsx). What the first
 * frame after it shows: where the log stands, and the rows in view with the room between them.
 * `meanwhile` is an event sent to the fixture while they are hidden.
 */
const behindSettings = async (page, meanwhile) => {
  await page.evaluate(paints);
  return page.evaluate(async (meanwhile) => {
    const chats = document.getElementById("root").firstElementChild;
    const log = document.querySelector('[data-testid="transcript"]');
    const list = document.querySelector('[data-testid="virtual-transcript"]');
    const look = () => {
      const view = log.getBoundingClientRect();
      const rows = [...list.querySelectorAll("[data-row-key]")]
        .map((row) => ({ index: Number(row.dataset.index), box: row.getBoundingClientRect() }))
        .filter(({ box }) => box.bottom > view.top && box.top < view.bottom)
        .sort((a, b) => a.index - b.index);
      return {
        top: Math.round(log.scrollTop),
        below: Math.round(log.scrollHeight - log.clientHeight - log.scrollTop),
        rows: rows.map(({ index, box }) => [index, Math.round(box.top - view.top)]),
        room: rows
          .slice(1)
          .map(({ index, box }, at) =>
            index === rows[at].index + 1 ? Math.round(box.top - rows[at].box.bottom) : null,
          ),
        last: rows.at(-1)?.index === Number(list.dataset.rowCount) - 1,
      };
    };
    const left = look();
    chats.hidden = true;
    for (let frame = 0; frame < 3; frame++) await window.painted();
    if (meanwhile) {
      window.dispatchEvent(new CustomEvent(meanwhile));
      await new Promise((done) => setTimeout(done, 400));
    }
    chats.hidden = false;
    await window.painted();
    const first = look();
    await new Promise((done) => setTimeout(done, 400));
    return { left, first, later: look() };
  }, meanwhile);
};

/**
 * Until the chat has neither moved nor grown for `frames` frames; false after eight seconds of it. A
 * press goes into it only then: "Latest" can come up under the pointer between press and release,
 * faster than a hand would be, and takes the release.
 */
const rests = (page, frames = 12) =>
  page.getByTestId("transcript").evaluate(async (log, frames) => {
    const began = performance.now();
    let last = "";
    for (let still = 0; still < frames; still += 1) {
      if (performance.now() - began > 8000) return false;
      await new Promise(requestAnimationFrame);
      const now = `${log.scrollTop} ${log.scrollHeight}`;
      if (now !== last) still = 0;
      last = now;
    }
    return true;
  }, frames);

/**
 * How often the computer gave a page no frame for 150 ms, by the times of those it painted: GitHub's
 * Macs do now and then. What closes takes 180, and goes less than a pixel in the last twenty. Whoever
 * sees nothing of a way then asks for it once more, for nobody could have.
 */
const stops = (times) => times.filter((at, nth) => at - times[nth - 1] > 150).length;

/**
 * While `act` gives a row another height, the rows below go along (VirtualRows.tsx): in every
 * painted frame each stands eight pixels under the one before it, and under one that glides open or
 * closed by as much of the eight as it shows of itself, so that nothing jumps at either end. Gives
 * the heights the list goes through on its way, and how often the computer stopped meanwhile.
 */
async function rowsGoAlong(page, act, what) {
  const reading = () => {
    window.__astray = [];
    window.__heights = [];
    window.__times = [];
    return () => {
      window.__times.push(performance.now());
      window.__heights.push(
        document.querySelector('[data-testid="virtual-transcript"]').offsetHeight,
      );
      const rows = [...document.querySelectorAll("[data-row-key]")]
        .map((row) => ({ row, at: Number(row.dataset.index), box: row.getBoundingClientRect() }))
        .sort((a, b) => a.at - b.at);
      rows.forEach(({ at, box }, nth) => {
        const before = rows[nth - 1];
        if (before?.at !== at - 1) return;
        const { reveal, rowKey } = before.row.dataset;
        const clip = before.row.querySelector(".chat-reveal-clip");
        const glides = reveal === "open" || reveal === "close";
        const room = glides ? (8 * clip.clientHeight) / clip.scrollHeight : 8;
        const stands = box.top - before.box.bottom;
        if (Math.abs(stands - room) > 1) window.__astray.push([rowKey, Math.round(stands)]);
      });
    };
  };
  await page.evaluate(painted(reading));
  await act();
  await settled(page);
  await page.waitForTimeout(250);
  assert.deepEqual(
    await page.evaluate(() => window.__astray),
    [],
    `${what}: a painted frame has the rows below somewhere else`,
  );
  const heights = await page.evaluate(() => window.__heights);
  const ends = [heights[0], heights.at(-1)];
  assert.notEqual(ends[0], ends[1], `${what}: the list is as high as before`);
  return {
    between: new Set(heights.filter((at) => at > Math.min(...ends) && at < Math.max(...ends))),
    stopped: stops(await page.evaluate(() => window.__times)),
  };
}

/**
 * Whatever changes a row's height, gliding or at once. The chat fits its window here, and what
 * opens in it leaves the person's message where it was: until 24 December 2026 the list then took
 * itself to be scrolled, and the message was gone.
 */
async function rowsMakeRoom(page) {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const calm = reducedMotion === "reduce";
    await page.emulateMedia({ colorScheme: "light", reducedMotion });
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await openWork(page);
    const stretch = page.getByTestId("tool-group").last();
    await stretch.click();
    const call = page.locator('[data-test-kind="tool"] summary').last();
    const thought = page.getByTestId("thought-toggle").last();
    const work = page.getByTestId("worked-for").last();
    await call.waitFor();
    await settled(page);
    for (const [what, part] of [
      ["a call's output opens", call],
      ["a call's output closes", call],
      ["reasoning opens", thought],
      ["reasoning closes", thought],
      ["a stretch of calls closes", stretch],
      ["a stretch of calls opens", stretch],
      ["a turn's work closes", work],
      ["a turn's work opens", work],
    ]) {
      const name = `${what}, motion ${reducedMotion}`;
      let seen = await rowsGoAlong(page, () => part.click(), name);
      for (let turn = 0; turn < 5 && !calm && !seen.between.size && seen.stopped; turn += 1) {
        console.log(`${name}: the computer stood still meanwhile, once more`);
        await rowsGoAlong(page, () => part.click(), `${name}, and back`);
        seen = await rowsGoAlong(page, () => part.click(), name);
      }
      assert.equal(seen.between.size > 0, !calm, `${name}: it goes by ${[...seen.between]}`);
      assert.ok(
        await page.locator('.chat-segment[data-item="user"]').isVisible(),
        `${what}: the person's message above it is gone`,
      );
      assert.equal(
        await page.getByTestId("sticky-prompt").count(),
        0,
        `${what}: a chat that does not scroll says where its message is`,
      );
    }
  }
  await page.goto(`${url}/?preview=diff`);
  await openWork(page);
  await page.getByTestId("tool-group").click();
  await rests(page);
  for (const name of ["Show 26 more lines", "Show fewer lines"])
    await rowsGoAlong(page, () => page.getByRole("button", { name, exact: true }).click(), name);
}

/** Before the page's own scripts: what a ResizeObserver tells can wait, as it does for a frame. */
function sizesMayWait() {
  const Observer = window.ResizeObserver;
  window.__sizes = null;
  window.ResizeObserver = class extends Observer {
    constructor(tell) {
      super((entries, observer) => {
        const sizes = window.__sizes;
        if (!sizes) return tell(entries, observer);
        // A delayed frame measures each row once. Replaying intermediate heights after the
        // last frame would make the result depend on how many frames the machine painted.
        if (!sizes.has(observer)) sizes.set(observer, { tell, rows: new Map() });
        const { rows } = sizes.get(observer);
        for (const entry of entries) rows.set(entry.target, entry);
      });
    }
    unobserve(target) {
      window.__sizes?.get(this)?.rows.delete(target);
      super.unobserve(target);
    }
    disconnect() {
      window.__sizes?.delete(this);
      super.disconnect();
    }
  };
}

/**
 * In the page: after the next press no frame is given for 600 ms, as on a computer that stands
 * still, and timers run on. "on its way" that is from the fourth frame on, and the page's timeline
 * stands still as well, as it does between two frames. "at its end" it is once nothing glides any
 * more, and what the rows have grown by since the fourth frame is not told yet.
 */
function framesComeLate(when) {
  const { requestAnimationFrame: ask, cancelAnimationFrame: take } = window;
  const held = new Map();
  let holds = false;
  window.__framesHeld = true;
  window.requestAnimationFrame = (callback) => {
    const id = ask((time) => {
      if (holds) held.set(id, callback);
      else callback(time);
    });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    held.delete(id);
    take(id);
  };
  const goOn = () => {
    delete document.timeline.currentTime;
    Object.assign(window, { requestAnimationFrame: ask, cancelAnimationFrame: take });
    holds = false;
    for (const callback of held.values()) ask(callback);
    // The rows are measured after all of them.
    ask(() => {
      const sizes = window.__sizes;
      window.__sizes = null;
      for (const [observer, { tell, rows }] of sizes ?? []) {
        const entries = [...rows.values()].filter(({ target }) => target.isConnected);
        if (entries.length) tell(entries, observer);
      }
      window.__framesHeld = false;
    });
  };
  const stop = () => {
    const now = document.timeline.currentTime;
    if (when === "on its way")
      Object.defineProperty(document.timeline, "currentTime", {
        configurable: true,
        get: () => now,
      });
    holds = true;
    setTimeout(goOn, 600);
  };
  const glides = () => document.querySelector('[data-testid="transcript"] [data-reveal]') !== null;
  const over = new MutationObserver(() => {
    if (glides()) return;
    over.disconnect();
    stop();
  });
  const fourth = () => {
    if (when === "on its way") return stop();
    window.__sizes = new Map();
    // On a busy machine the last reveal can already have ended by the fourth frame.
    if (!glides()) return stop();
    over.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-reveal"],
    });
  };
  const after = (frames) => ask(() => (frames > 1 ? after(frames - 1) : fourth()));
  addEventListener("click", () => after(4), { once: true, capture: true });
}

/**
 * What is opened in a chat opens under the line that was pressed (lib/chat/opening.ts), read in
 * every painted frame at the end of a chat. The line stays where it is while there is room under
 * it. For something longer it goes up, one way and no further than a quarter of the pane. Closing
 * brings back the same view, and the chat follows its end again. Until 26 December 2026 a chat that
 * stood at its end stayed there, and the line went up and away.
 */
async function pressedLineStays(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  await page.setViewportSize({ width: 960, height: 640 });
  const reading = () => {
    window.__stands = [];
    window.__pressed = null;
    document.addEventListener(
      "click",
      ({ target }) => {
        window.__pressed = target.closest("[data-row-key]");
      },
      true,
    );
    // By its row: "Show 26 more lines" goes down with the lines it shows.
    return () => {
      const log = document.querySelector('[data-testid="transcript"]');
      if (!log?.clientHeight || !window.__pressed?.isConnected) return;
      window.__stands.push({
        at: performance.now(),
        line: window.__pressed.getBoundingClientRect().top,
        below: log.scrollHeight - log.clientHeight - log.scrollTop,
        latest: document.querySelector('[data-testid="jump-latest"]') !== null,
      });
    };
  };
  await page.addInitScript(sizesMayWait);
  await page.addInitScript({ content: painted(reading) });
  const log = page.getByTestId("transcript");
  const end = async () => {
    await log.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await rests(page);
  };
  const below = () =>
    log.evaluate((node) => Math.round(node.scrollHeight - node.clientHeight - node.scrollTop));
  /** How deep in the pane a line stands: 0 is its top, 1 its foot. Its prompt's own line is in it. */
  const depth = async ({ line }) => {
    const pane = await page.locator(".chat-transcript-shell").boundingBox();
    return (line - pane.y) / pane.height;
  };
  /** With `late` its frames are held back for a while (framesComeLate). */
  const film = async (line, late = null) => {
    if (late) await page.evaluate(framesComeLate, late);
    const box = await line.boundingBox();
    const from = await line.evaluate(
      (node) => node.closest("[data-row-key]").getBoundingClientRect().top,
    );
    await page.evaluate(() => {
      window.__stands.length = 0;
      window.__pressed = null;
    });
    await page.mouse.click(box.x + 24, box.y + box.height / 2);
    await settled(page);
    if (late) await page.waitForFunction(() => window.__framesHeld === false);
    // It has come to rest by then, for the list as well (REST_MS in VirtualRows.tsx).
    await page.waitForTimeout(600);
    await rests(page);
    const stands = await page.evaluate(() => [...window.__stands]);
    assert.ok(stands.length > 5, "the line that was pressed is gone");
    return [{ line: from }, ...stands];
  };
  /** How far the line went, and how far against its way or in one frame. */
  const way = (stands) => {
    const steps = stands.slice(1).map(({ line }, at) => line - stands[at].line);
    const went = stands.at(-1).line - stands[0].line;
    return {
      went: Math.round(went),
      back: Math.round(
        Math.max(
          0,
          ...steps.map((step) => (went === 0 ? Math.abs(step) : -Math.sign(went) * step)),
        ),
      ),
    };
  };
  /** The agent writes on: another turn, or one more call and a few words in the one it works on. */
  const writes = (turn, works = false) =>
    page.evaluate(
      async ([turn, works]) => {
        const { ev } = await import("/src/lib/chat/testing.ts");
        const lines = Array.from({ length: works ? 5 : 12 }, () => "The agent goes on.");
        const call = { kind: "read", title: "Read src/App.tsx", status: "completed" };
        const words = ev.message(`${turn}-answer`, lines.join("\n\n"));
        const detail = works
          ? [ev.message(`${turn}-so-far`, "One more."), ev.toolCall(`${turn}-call`, call), words]
          : [ev.turnStarted(turn), ev.user(`${turn}-user`, "Go on."), words, ev.turnEnded(turn)];
        window.dispatchEvent(new CustomEvent("ghost-preview-events", { detail }));
      },
      [turn, works],
    );
  const fold = page.getByTestId("worked-for").last();
  const stretch = page.getByTestId("tool-group").last();
  // Without motion the list goes along in one step, whatever is opened: one part and a long one.
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const calm = reducedMotion === "reduce";
    await page.emulateMedia({ colorScheme: "light", reducedMotion });
    const what = (part) => `${engine}, motion ${reducedMotion}: ${part}`;

    // A chat's last turn, part by part. All of it finds its place under the line.
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    const parts = [
      ["a turn's work", fold],
      ["a stretch of calls", stretch],
      ["a call", page.locator('[data-test-kind="tool"] summary').last()],
      ["a thought", page.getByTestId("thought-toggle").last()],
    ];
    for (const [part, line] of parts.slice(0, calm ? 1 : undefined)) {
      await end();
      const opens = await film(line);
      assert.deepEqual(way(opens), { went: 0, back: 0 }, what(`${part} opens and moves its line`));
      const closes = await film(line);
      assert.deepEqual(
        way(closes),
        { went: 0, back: 0 },
        what(`${part} closes and moves its line`),
      );
      const { below, latest } = closes.at(-1);
      assert.deepEqual([Math.round(below), latest], [0, false], what(`${part} closes: its end`));
      // What is inside is next.
      if (line === fold || line === stretch) await line.click();
      await settled(page);
    }

    // More than the pane holds: up to a quarter of it, and back.
    const long = [
      ["outcomes", "a long turn", fold, []],
      [
        "diff",
        "a long change",
        page.getByRole("button", { name: /^Show .* lines$/ }),
        [fold, stretch],
      ],
    ];
    for (const [mode, part, line, inside] of long.slice(0, calm ? 1 : undefined)) {
      await page.goto(`${url}/?preview=${mode}`);
      await page.locator('[data-test-phase="live"]').waitFor();
      for (const over of inside) if (await over.count()) await over.click();
      await settled(page);
      await end();
      const opens = await film(line);
      const up = way(opens);
      assert.ok(up.went < -40 && up.back <= 1, what(`${part} goes ${JSON.stringify(up)}`));
      // Only once it has come to rest does the chat say that its end is elsewhere.
      if (mode === "diff")
        assert.ok(!opens.some(({ latest }) => latest), what(`${part} brings up Latest on its way`));
      else {
        const ends = await depth(opens.at(-1));
        assert.ok(
          Math.abs(ends - 0.25) < 0.01,
          what(`${part} has its line at ${ends} of the pane`),
        );
      }
      const down = way(await film(line));
      assert.deepEqual(
        [down.went, down.back <= 1],
        [-up.went, true],
        what(`${part} closes to another view: ${JSON.stringify(down)}`),
      );
      if (calm || mode === "diff") continue;
      // A slow computer is busy with it, or with something else on the way: the list still goes
      // along to its end, and glides there once there is something to see.
      for (const when of ["as it is pressed", "on the way"]) {
        let places;
        let turns = 5;
        do {
          await page.evaluate((onTheWay) => {
            const busy = () => {
              const until = performance.now() + 700;
              while (performance.now() < until);
            };
            // Between two frames, once one that was painted has shown the line on its way.
            const goes = () => {
              const [first, ...later] = window.__stands;
              if (later.some(({ line }) => Math.abs(line - first.line) > 1)) setTimeout(busy);
              else requestAnimationFrame(goes);
            };
            addEventListener("click", onTheWay ? goes : busy, { once: true });
          }, when === "on the way");
          const late = await film(line);
          assert.equal(way(late).went, up.went, what(`${part}, busy ${when}, goes another way`));
          places = new Set(late.map(({ line }) => Math.round(line)));
          // Its own stop is among the frames only where one was painted before it.
          const own = when === "on the way" ? 1 : 0;
          const more = stops(late.slice(1).map(({ at }) => at)) > own;
          turns = places.size < 3 && more ? turns - 1 : 0;
          if (turns)
            console.log(what(`${part}, busy ${when}: it stood still by itself, once more`));
          await film(line);
        } while (turns > 0);
        assert.ok(places.size > 2, what(`${part}, busy ${when}, jumps: ${[...places]}`));
      }
      // Until 27 December 2026 the timer that says "it is open" could come before the last step, or
      // before the rows that came into view had their height: the list stood wherever that was.
      for (const when of ["on its way", "at its end"]) {
        const held = way(await film(line, when));
        assert.equal(held.went, up.went, what(`${part} stops short when its frames wait ${when}`));
        await film(line);
      }
    }
    if (calm) continue;

    // The agent writes on: whoever has something open reads that, whoever closed it follows again.
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await end();
    const reads = await film(fold);
    await writes("later");
    await rests(page);
    const later = await page.evaluate(() => window.__stands.at(-1));
    assert.equal(
      Math.round(later.line - reads[0].line),
      0,
      what("new words carry an open part away"),
    );
    assert.equal(later.latest, true, what("new words under an open part have no way to them"));
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await end();
    await film(fold);
    await film(fold);
    await writes("later");
    await rests(page);
    assert.equal(
      await below(),
      0,
      what("a part that was opened and closed leaves the chat's end behind"),
    );

    // Their own words take them to the end: whoever has only opened something, and whoever reads
    // further up.
    for (const [mode, from] of [
      ["settled", "under an open part"],
      ["outcomes", "from further up"],
    ]) {
      await page.goto(`${url}/?preview=${mode}`);
      await page.locator('[data-test-phase="live"]').waitFor();
      await end();
      await film(fold);
      if (mode === "outcomes") {
        await page.getByTestId("transcript").evaluate((log) => log.scrollTo(0, 0));
        await page.locator(".chat-latest").waitFor();
        await rests(page);
        assert.ok((await below()) > 200, what("the reader is not further up"));
      }
      const box = page.getByTestId("composer-input");
      await box.fill("One more thing.");
      await box.press("Enter");
      await page.getByText("No prompt was sent to an agent.", { exact: false }).waitFor();
      await rests(page);
      assert.equal(await below(), 0, what(`a message sent ${from} is out of sight`));
    }

    // An agent at work, whose end is followed past the stretch it is in.
    await page.goto(`${url}/?preview=working-long`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await end();
    const runs = await film(stretch);
    const stays = await depth(runs.at(-1));
    assert.ok(stays > 0.24, what(`a running stretch has its line at ${stays} of the pane`));
    assert.equal(Math.round(runs.at(-1).below), 0, what("a running stretch leaves the end behind"));
    // And past something small, whatever was written after it.
    await page.goto(`${url}/?preview=working-long`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await writes("works", true);
    await end();
    const small = await film(stretch);
    assert.ok(way(small).went < -10, what("a running turn's one call moves nothing"));
    assert.equal(Math.round(small.at(-1).below), 0, what("one call leaves the end behind"));
  }
  await page.close();
}

/**
 * A long chat as it opens (`?preview=questions`, 272 rows): what every frame shows of it until it
 * has come to rest. It stands at its end from its first frame on, with that end drawn. The list
 * once took itself to stand at 0 and wrote that over the end: a blank frame here, and in the
 * WebKitGTK of a Linux desktop the chat stayed at its first message (24 December 2026).
 */
async function longChatOpens(context, engine) {
  for (const [width, height] of [
    [960, 640],
    [1440, 900],
  ]) {
    const page = await context.newPage();
    if (engine === "chromium") await withoutCache(page);
    await page.setViewportSize({ width, height });
    const opening = () => {
      const seen = [];
      window.__opening = seen;
      return () => {
        const log = document.querySelector('[data-testid="transcript"]');
        if (!log?.clientHeight) return;
        const view = log.getBoundingClientRect();
        const rows = [...log.querySelectorAll("[data-row-key]")]
          .map((row) => ({ index: Number(row.dataset.index), box: row.getBoundingClientRect() }))
          .filter(({ box }) => box.bottom > view.top && box.top < view.bottom);
        const list = log.querySelector('[data-testid="virtual-transcript"]');
        seen.push({
          below: Math.round(log.scrollHeight - log.clientHeight - log.scrollTop),
          rows: rows.map(({ index }) => index).sort((a, b) => a - b),
          count: Number(list?.dataset.rowCount),
        });
      };
    };
    await page.addInitScript({ content: painted(opening) });
    await page.goto(`${url}/?preview=questions`);
    await page.waitForFunction(() => window.__opening.length > 30);
    const frames = await page.evaluate(() => window.__opening);
    const astray = frames.findIndex(
      ({ below, rows, count }) => below > 1 || count < 100 || rows.at(-1) !== count - 1,
    );
    assert.equal(
      astray,
      -1,
      `${engine} ${width}x${height}: frame ${astray} of a chat that opens is not at its end: ${JSON.stringify(frames[astray])}`,
    );
    await page.close();
  }
}

/**
 * One chat makes way for the next in one step (useOpenChat.ts): in no painted frame does the pane
 * stand empty, not at a change of chat and not between New chat and the chat it makes, however long
 * the core takes to answer. The row is the chosen one at once, and whoever was writing goes on
 * writing in the chat that came. Until 25 December 2026 the pane was empty for as long as the
 * answer took: two or three frames, and a quarter of a second on a slow Mac.
 */
async function chatsTakeTurns(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  const reading = () => {
    window.__pane = [];
    // Whether a frame is painted after the press: Command alone is none.
    window.__pressed = false;
    window.addEventListener("click", () => (window.__pressed = true), true);
    window.addEventListener(
      "keydown",
      ({ key }) => (window.__pressed ||= !/^(Control|Meta|Shift|Alt)$/.test(key)),
      true,
    );
    return () => {
      const main = document.querySelector(".chat-main");
      if (!main) return;
      const form = main.querySelector('[data-testid="new-chat"]');
      const chat = main.querySelector('[data-testid="chat-view"]');
      const shown = [];
      if (form?.getClientRects().length) shown.push("New chat");
      if (chat?.querySelector(".chat-header")) shown.push(chat.dataset.testChatId);
      else if (chat) {
        const words = chat.querySelector(".chat-centered");
        const seen = Number(words && getComputedStyle(words).opacity) === 1;
        shown.push(seen ? words.textContent : "nothing");
      }
      const row = document.querySelector('[data-testid="chat-row"][aria-current="true"]');
      const box = form?.querySelector('[data-testid="new-chat-message"]');
      const send = form?.querySelector('[data-testid="new-chat-create"]');
      const field = document.activeElement;
      const frame = {
        shown: shown.join(" and ") || "nothing",
        row: row?.dataset.testChatId ?? "none",
        words: box?.value,
        send: send?.getAttribute("aria-label"),
        // What does not fit into the disc runs out of it.
        spills: send ? send.scrollWidth - send.offsetWidth : 0,
        keyboard: field === document.body ? "nothing" : (field?.dataset.testid ?? field?.tagName),
        pressed: window.__pressed,
      };
      const last = window.__pane.at(-1);
      if (JSON.stringify(frame) !== JSON.stringify(last)) window.__pane.push(frame);
    };
  };
  await page.addInitScript({ content: painted(reading) });
  const composer = page.getByTestId("composer-input");
  const said = "Opening the chat…";
  const to = async (chat, act) => {
    await page.evaluate(() => {
      window.__pane.length = 0;
      window.__pressed = false;
    });
    await act();
    await page
      .locator(`[data-testid="chat-view"][data-test-chat-id="${chat}"] .chat-header`)
      .waitFor();
    await page.waitForTimeout(200);
    return page.evaluate(() => [...window.__pane]);
  };
  const steps = (frames, key) =>
    frames.map((frame) => frame[key]).filter((one, at, all) => one !== all[at - 1]);

  // The core answers after a tenth of a second, and then after longer than a chat is waited for.
  for (const late of [100, 700]) {
    const what = (words) => `${engine}, answers after ${late} ms: ${words}`;
    const between = late > 300 ? [said] : [];
    await page.goto(`${url}/?preview=tour&open&late=${late}`);
    await page.locator('[data-test-chat-id="tour-checkout"] .chat-header').waitFor();
    // Something else had the keyboard once: it is not to have it back while the box is on its way.
    await page.locator('[data-testid="chat-row"][data-test-chat-id="tour-guide"]').focus();
    await composer.click();
    for (const [chat, before, act, keyboard] of [
      ["tour-search", "tour-checkout", () => page.keyboard.press("ControlOrMeta+2"), true],
      [
        "tour-guide",
        "tour-search",
        () => page.locator('[data-testid="chat-row"][data-test-chat-id="tour-guide"]').click(),
        false,
      ],
    ]) {
      const frames = await to(chat, act);
      const shown = steps(frames, "shown");
      if (shown[0] !== before) shown.unshift(before);
      assert.deepEqual(shown, [before, ...between, chat], what(`the pane on the way to ${chat}`));
      // From the first frame on: a slow computer may have painted none before the answer.
      const pressed = frames.filter((frame) => frame.pressed);
      assert.ok(
        pressed.length > 0 && pressed.every((frame) => frame.row === chat),
        what(`the row of ${chat} is not the chosen one until it is there`),
      );
      if (keyboard) {
        // A chat that is slow to answer has its message box long after its view.
        await page
          .waitForFunction(() => window.__pane.at(-1)?.keyboard === "composer-input")
          .catch(() => undefined);
        const now = await page.evaluate(() => window.__pane.map((frame) => frame.keyboard));
        assert.equal(now.at(-1), "composer-input", what("the keyboard is left behind"));
        assert.deepEqual(
          now.filter((at) => at !== "composer-input" && at !== "typing-ahead"),
          [],
          what("the keyboard is elsewhere on the way"),
        );
      }
    }
    // What was asked for last is what opens, whichever answers first.
    await to("tour-checkout", async () => {
      await page.keyboard.press("ControlOrMeta+2");
      await page.keyboard.press("ControlOrMeta+1");
    });
    await page.waitForTimeout(late + 200);
    const last = await page.evaluate(() => window.__pane.at(-1));
    assert.deepEqual(
      [last.shown, last.row],
      ["tour-checkout", "tour-checkout"],
      what("two chats asked for in a hurry"),
    );
    // One that was only passed by is left again: nobody would ever leave it later.
    await page.waitForFunction(() => window.tourFixture.joined().length === 1);
    const joined = await page.evaluate(() => window.tourFixture.joined());
    assert.deepEqual(joined, ["tour-checkout"], what("the chats that are still joined"));
  }

  // New chat stays as it was sent until the chat it made is there, and its Send says that it starts.
  await page.goto(`${url}/?preview=tour&late=400`);
  await page.getByTestId("new-chat-button").click();
  await choose(page.getByLabel("Project folder", { exact: true }), "shop-folder");
  const words = "Add a refund button";
  await page.getByTestId("new-chat-message").fill(words);
  await page.locator('[data-testid="new-chat-create"]:not([disabled])').waitFor();
  const frames = await to("tour-made-1", () => page.keyboard.press("Enter"));
  assert.deepEqual(
    steps(frames, "shown"),
    ["New chat", "tour-made-1"],
    `${engine}: the pane between New chat and its chat`,
  );
  const before = frames.filter(({ shown }) => shown === "New chat");
  assert.deepEqual(
    [...new Set(before.map((frame) => frame.words))],
    [words],
    `${engine}: the words sent`,
  );
  assert.deepEqual(
    steps(before, "send").slice(-1),
    ["Starting…"],
    `${engine}: New chat's Send as its chat starts`,
  );
  assert.ok(
    before.every(({ spills }) => spills <= 0),
    `${engine}: New chat's Send has more in it than fits`,
  );
  const keyboard = steps(frames, "keyboard");
  assert.equal(keyboard.at(-1), "composer-input", `${engine}: the keyboard in the chat made`);
  assert.ok(
    !keyboard.includes("nothing"),
    `${engine}: the keyboard is nowhere on the way to the chat made: ${keyboard}`,
  );
  await page.close();
}

/**
 * A chat's header is whole from its first frame: the browser, the device, the game in the chat's
 * folder and Run are asked for before the chat is drawn (ahead.ts). Until 25 December 2026 the first
 * chat of a session drew its header and then moved it along for Browser, and a worktree's chat did
 * so for Run at every opening.
 */
async function headerIsWhole(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  const reading = () => {
    window.__header = [];
    return () => {
      const view = document.querySelector('[data-testid="chat-view"]');
      const controls = view?.querySelector(".chat-header-controls");
      if (!controls) return;
      // The More menu's own are in it, not beside it.
      const names = [...controls.querySelectorAll("button")]
        .filter((button) => button.closest("details") === null)
        .map((button) => button.getAttribute("aria-label") ?? button.textContent);
      const frame = `${view.dataset.testChatId}: ${names.join(", ")}`;
      if (window.__header.at(-1) !== frame) window.__header.push(frame);
    };
  };
  await page.addInitScript({ content: painted(reading) });
  await page.goto(`${url}/?preview=tour&run&late=100`);
  const row = (chat) => page.locator(`[data-testid="chat-row"][data-test-chat-id="${chat}"]`);
  await row("tour-checkout").waitFor();
  // The window has been there for a moment, as it has for whoever presses a chat.
  await page.waitForTimeout(400);
  const chats = ["tour-checkout", "tour-search", "tour-checkout"];
  for (const chat of chats) {
    await row(chat).click();
    await page.locator(`[data-test-chat-id="${chat}"] .chat-header`).waitFor();
    await page.waitForTimeout(400);
  }
  const names = "Chat, Terminal, Side chat, Browser, Device, Game, Terminal panel, Run, Changes";
  assert.deepEqual(
    await page.evaluate(() => window.__header),
    chats.map((chat) => `${chat}: ${names}`),
    `${engine}: what a chat's header offers, from its first frame on`,
  );
  await page.close();
}

/**
 * The title, the folder and what the chat is doing share the header at every width a window or a
 * pane beside it leaves them, with all the controls the app has. The status is whole; under 240
 * pixels its mark says it alone. The folder is read or gone, never a sliver of its first letter, and
 * the title is cut only without it. Until 26 December 2026 a long title cut "Working" in every
 * window under about 1100 pixels, and "Waiting on you" beside a browser.
 */
async function headerHasRoom(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  await page.setViewportSize({ width: 1600, height: 700 });
  const starting = { status: "starting", detail: "Starting Claude Code" };
  const long = "Continuation saved. The next prompt includes its visible handoff.";
  for (const [preview, session] of [
    ["working-long"],
    ["permission"],
    ["settled"],
    ["settled", starting],
    ["settled", { status: "stopped", detail: long }],
  ]) {
    await page.goto(`${url}/?preview=${preview}`);
    await page.locator('[data-test-phase="live"]').waitFor();
    if (session) {
      await page.evaluate(async (session) => {
        const { ev } = await import("/src/lib/chat/testing.ts");
        dispatchEvent(new CustomEvent("ghost-preview-events", { detail: [ev.session(session)] }));
      }, session);
      await page.locator(`.chat-status:has-text("${session.detail}")`).waitFor();
    }
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const wrong = await page.evaluate(() => {
      const [header, controls, who, title, folder, status] = [
        ".chat-header",
        ".chat-header-controls",
        ".chat-header-who",
        ".chat-header-title",
        ".chat-header-folder",
        ".chat-status",
      ].map((part) => document.querySelector(part));
      controls.style.minWidth = "324px";
      const quiet = status.hasAttribute("data-quiet");
      const pill = Number.parseFloat(getComputedStyle(status).marginLeft);
      const cut = (part) => part.scrollWidth > part.clientWidth + 1;
      // A reason may end in dots. What the chat is doing may not.
      const [word, reason] = status.querySelectorAll(".chat-status-word, .chat-status-detail");
      const cutStatus = () =>
        reason
          ? word.getBoundingClientRect().right > status.getBoundingClientRect().right + 0.6
          : cut(status);
      const wrong = [];
      for (const words of ["Fix it", "Make the sidebar easier to scan", "A long title. ".repeat(9)])
        for (const name of ["api", "auracode", "auracode \u00b7 a-worktree-with-a-long-name"]) {
          title.textContent = words;
          folder.textContent = name;
          const range = document.createRange();
          range.selectNodeContents(folder);
          for (let width = 1200; width >= 450; width -= 5) {
            header.style.width = `${width}px`;
            const [w, t, f, s] = [who, title, folder, status].map((part) =>
              part.getBoundingClientRect(),
            );
            const read = f.top < t.bottom - 4;
            const titleCut = cut(title) && t.width < 419.5;
            const own = range.getBoundingClientRect().width;
            const says = [
              read && f.width < Math.min(40, own) - 0.6 && "sliver",
              read && f.width > own + 0.6 && "a folder wider than its name",
              !read && f.top < w.bottom && "the folder under its line",
              read && titleCut && "title cut beside its folder",
              read && Math.abs(f.left - t.right - 8) > 0.6 && "folder off its title",
              !quiet && Math.abs(s.left - (read ? f : t).right - 8 - pill) > 0.6 && "status off",
              !quiet && (cutStatus() || s.right > w.right + 0.6) && w.width > 110 && "status cut",
              t.width < Math.min(60, w.width / 4) - 0.6 && words.length > 9 && "no title",
            ].filter(Boolean);
            if (says.length) wrong.push(`${words.slice(0, 9)}, ${name} at ${width}: ${says}`);
          }
        }
      return wrong;
    });
    assert.deepEqual(
      wrong.slice(0, 5),
      [],
      `${engine}, ${preview}${session ? `, ${session.detail}` : ""}: ${wrong.length} headers`,
    );
  }

  // Gone, the folder is still reached with the keyboard. It is there to be seen then, the title
  // gives way to it, and the line never scrolls away under them.
  await page.goto(`${url}/?preview=tour&open`);
  await page.locator(".chat-header-project").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  await page.evaluate(() => {
    document.querySelector(".chat-header-controls").style.minWidth = "324px";
    document.querySelector(".chat-header-title").textContent = "A long title. ".repeat(9);
    document.querySelector(".chat-header").style.width = "700px";
  });
  const line = () =>
    page.evaluate(() => {
      const [title, folder, who] = ["title", "project", "who"].map((part) =>
        document.querySelector(`.chat-header-${part}`),
      );
      return {
        scrolled: who.scrollTop,
        title: title.getBoundingClientRect().top,
        folder: folder.getBoundingClientRect().top - title.getBoundingClientRect().top,
        cut: folder.scrollWidth > folder.clientWidth + 1,
      };
    });
  const gone = await line();
  assert.ok(gone.folder > 20, `${engine}: the folder had room beside a long title: ${gone.folder}`);
  await page.keyboard.press("Shift");
  await page.locator(".chat-header-project").evaluate((folder) => folder.focus());
  assert.deepEqual(
    await line(),
    { scrolled: 0, title: gone.title, folder: 0, cut: false },
    `${engine}: the folder that has the keyboard is out of sight`,
  );
  // Whole means every point of it, at every width: by the least of one too few it ends in dots. One
  // too long for the line gives way to what the chat says it is doing.
  const lacking = await page.evaluate(() => {
    const part = (name) => document.querySelector(`.chat-${name}`);
    const [header, who, title, about, folder, status] = [
      "header",
      "header-who",
      "header-title",
      "header-about",
      "header-project",
      "status",
    ].map(part);
    const range = document.createRange();
    const place = (one) => one.getBoundingClientRect();
    const short = folder.textContent;
    const wrong = [];
    for (const name of [short, "auracode \u00b7 a-worktree-with-a-rather-long-name-of-its-own"])
      for (const reason of ["", " \u00b7 The next prompt includes its visible handoff."]) {
        folder.textContent = name;
        range.selectNodeContents(folder);
        about.toggleAttribute("data-detail", reason !== "");
        status.toggleAttribute("data-quiet", false);
        status.innerHTML = `<span class="chat-status-word">Stopping the turn</span>${
          reason && `<span class="chat-status-detail">${reason}</span>`
        }`;
        const word = status.firstElementChild;
        for (let width = 1100; width >= 480; width -= 3) {
          header.style.width = `${width}px`;
          const own = place(range).width;
          const has = place(folder).width;
          const rest = place(title).width > 0.5 && name === short;
          // No window and no pane leaves it less than 250.
          if (place(who).width < 200) break;
          const says = [
            rest && has < own - 0.02 && `the folder has ${has} of ${own}`,
            has < 39.4 && has < own - 0.02 && "a sliver of the folder",
            Math.abs(place(folder).top - place(title).top) > 4 && "the folder on another line",
            (place(word).right > place(status).right + 0.6 ||
              place(status).right > place(who).right + 0.6) &&
              "the status is cut",
          ].filter(Boolean);
          if (says.length)
            wrong.push(`${name}${reason && ", with a reason,"} at ${width}: ${says}`);
        }
      }
    folder.textContent = short;
    about.toggleAttribute("data-detail", false);
    status.toggleAttribute("data-quiet", true);
    header.style.width = "700px";
    return wrong;
  });
  assert.deepEqual(
    lacking.slice(0, 5),
    [],
    `${engine}: ${lacking.length} headers with the keyboard`,
  );
  // On to the next control, as Tab does: what only loses the keyboard is given it back.
  await page.evaluate(() => document.querySelector(".chat-header-controls button").focus());
  assert.deepEqual(await line(), gone, `${engine}: the header is another once the keyboard went`);
  await page.close();
}

/**
 * What is pressed while a chat is on its way is for that chat (keysAhead.ts): the one still in the
 * pane sends nothing, stops nothing and is not written in any more, a shortcut is the next one's,
 * and what is typed stands in the message box that comes, behind what its draft held. Until 25
 * December 2026 Enter, straight after Ctrl+2, sent the other chat's half-written message.
 */
async function keysGoAhead(browser, engine) {
  const context = await profile(browser);
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  await takeClock(page);
  const composer = page.getByTestId("composer-input");
  const what = (words) => `${engine}, a chat on its way: ${words}`;
  const row = (chat) => page.locator(`[data-testid="chat-row"][data-test-chat-id="${chat}"]`);
  const now = () =>
    page.evaluate(() => {
      const chosen = document.querySelector('[data-testid="chat-row"][aria-current="true"]');
      const form = document.querySelector('[data-testid="new-chat"]');
      return {
        pane: form?.getClientRects().length
          ? "New chat"
          : document.querySelector('[data-testid="chat-view"]')?.dataset.testChatId,
        row: chosen?.dataset.testChatId,
        keyboard: document.activeElement?.dataset.testid,
      };
    });
  const there = async (chat) => {
    await page.locator(`[data-test-chat-id="${chat}"] .chat-header`).waitFor();
    await page.waitForFunction(
      () => document.activeElement?.dataset.testid === "composer-input",
      undefined,
    );
  };
  /**
   * The page's clock stands from here: the chat asked for is on its way for as long as a slow machine
   * takes to press what comes next, and not for the third of a second the app gives it.
   */
  const stand = async () => page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5000);
  /** The first chat, open and with the keyboard, whose answers take most of what the app waits. */
  const opened = async (query = "") => {
    await page.goto(`${url}/?preview=tour&open&late=280${query}`);
    await page.locator('[data-test-chat-id="tour-checkout"] .chat-header').waitFor();
    await composer.click();
  };
  /**
   * The second chat is asked for from the first, whose message box holds a thought, and `act` is
   * done before it is there.
   */
  const onItsWay = async (query, act) => {
    await opened(query);
    await page.keyboard.press("ControlOrMeta+2");
    await there("tour-search");
    await composer.fill("In search: ");
    await page.keyboard.press("ControlOrMeta+1");
    await there("tour-checkout");
    await composer.fill("half a thought");
    await stand();
    await page.keyboard.press("ControlOrMeta+2");
    await act();
    const after = await now();
    assert.equal(after.pane, "tour-checkout", what("the one before it stands until then"));
    await page.clock.resume();
    return after;
  };
  const acts = () => page.evaluate(() => window.tourFixture.acts());

  const waiting = await onItsWay("", async () => {
    await page.keyboard.press("Enter");
    await page.keyboard.type("soon");
    await page.keyboard.press("Backspace");
  });
  assert.equal(waiting.row, "tour-search", what("its row"));
  await there("tour-search");
  assert.equal(await composer.inputValue(), "In search: soo", what("what was typed is its own"));
  await page.keyboard.press("ControlOrMeta+1");
  await there("tour-checkout");
  assert.equal(await composer.inputValue(), "half a thought", what("the other's thought"));
  assert.equal((await acts()).sent, 0, what("Enter sent the other chat's message"));

  await onItsWay("&working", () => page.keyboard.press("Escape"));
  await there("tour-search");
  await page.waitForTimeout(200);
  assert.equal((await acts()).stopped, 0, what("Escape stopped the other chat's turn"));

  // An input method's Enter takes its word and its Escape drops it. A Mac tells of both once the word
  // is over, and only their number says whose they were.
  await page.keyboard.press("ControlOrMeta+1");
  await there("tour-checkout");
  for (const key of ["Enter", "Escape"])
    await composer.evaluate((field, key) => {
      const press = { key, keyCode: 229, bubbles: true, cancelable: true };
      field.dispatchEvent(new KeyboardEvent("keydown", press));
    }, key);
  await page.waitForTimeout(200);
  const { sent, stopped } = await acts();
  assert.deepEqual([sent, stopped], [0, 0], what("an input method's keys sent or stopped"));

  // Out of Search, which gives the keyboard back to the message box it was opened from.
  await onItsWay("", async () => {
    await page.keyboard.press("ControlOrMeta+1");
    await page.clock.resume();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search and commands" }).fill("catalog");
    await page.getByRole("option", { name: "Add search to the catalog" }).waitFor();
    await stand();
    await page.keyboard.press("Enter");
    await page.keyboard.type("found");
  });
  await there("tour-search");
  assert.equal(await composer.inputValue(), "In search: found", what("typed behind Search"));

  // Asked for back in time, the first chat goes on as if nothing had been.
  await onItsWay("", async () => {
    await page.keyboard.press("x");
    await page.keyboard.press("ControlOrMeta+1");
  });
  await page.keyboard.type("!");
  await page.waitForTimeout(500);
  assert.deepEqual(
    await now(),
    { pane: "tour-checkout", row: "tour-checkout", keyboard: "composer-input" },
    what("left for the one before it"),
  );
  assert.equal(await composer.inputValue(), "half a thought!", what("the thought goes on"));

  // Find, a shortcut of the pane's: it opens in the chat that comes, which comes at once for it.
  const seen = () =>
    page.evaluate(() => {
      const view = document.querySelector('[data-testid="chat-view"]');
      return [view.dataset.testChatId, view.contains(document.activeElement)];
    });
  await opened();
  await stand();
  await page.keyboard.press("ControlOrMeta+2");
  assert.equal((await now()).pane, "tour-checkout", what("the one before it stands until Find"));
  await page.keyboard.press("ControlOrMeta+f");
  assert.equal((await seen())[0], "tour-search", what("Find brings it at once"));
  await page.clock.resume();
  await page.getByTestId("find-bar").waitFor();
  assert.deepEqual(await seen(), ["tour-search", true], what("Find is open in it"));

  // A double click opens a chat as one click does: joined twice, the second join ended the first.
  const joined = async (chat, act) => {
    const from = (await page.evaluate(() => window.tourFixture.joins())).length;
    await act(row(chat));
    await page.locator(`[data-test-chat-id="${chat}"] .chat-header`).waitFor();
    await page.waitForTimeout(500);
    const joins = await page.evaluate(() => window.tourFixture.joins());
    return joins.slice(from).filter((id) => id === chat).length;
  };
  const once = await joined("tour-guide", (one) => one.click());
  assert.equal(await joined("tour-search", (one) => one.dblclick()), once, what("joined again"));

  // A chat that New chat made is in the list from the start, and what the core says of it before it
  // is open is not undone by its opening. What is typed after Send goes into its message box.
  await page.goto(`${url}/?preview=tour&late&starting`);
  await page.getByTestId("new-chat-button").click();
  await choose(page.getByLabel("Project folder", { exact: true }), "shop-folder");
  await page.getByTestId("new-chat-message").fill("Add a refund button");
  await page.locator('[data-testid="new-chat-create"]:not([disabled])').waitFor();
  await page.evaluate(() => window.lateAnswers.hold());
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.tourFixture.acts().created === 1);
  await row("tour-made-1").waitFor();
  await page.keyboard.type("Then test it.");
  await page.evaluate(() =>
    window.tourFixture.tell({
      chat_id: "tour-made-1",
      status: "ready",
      needs_attention: false,
      title: null,
      updated_at: Date.now(),
    }),
  );
  const made = await now();
  assert.deepEqual([made.pane, made.row], ["New chat", "tour-made-1"], what("the one made"));
  await page.evaluate(() => window.lateAnswers.release());
  await there("tour-made-1");
  // The fixture sends nothing, so the first message comes back into the box, above it.
  assert.match(await composer.inputValue(), /(^|\n)Then test it\.$/, what("typed after Send"));
  assert.equal(
    await row("tour-made-1").getAttribute("data-test-status"),
    "ready",
    what("its agent was ready before it was open"),
  );
  await context.close();
}

/**
 * A chat that is slow to answer has its view long before its message box, and one that cannot be
 * opened has none. The keyboard waits in a field nobody sees meanwhile (TypingAhead.tsx), where a
 * whole sentence is written as anywhere else. It is in the draft of the chat it was written for,
 * wherever the pane has gone since, and the keyboard is in the message box when that comes. Until
 * 25 December 2026 what was typed for a chat that took over 300 ms was lost, and then an accent, a
 * second line and a paste were, and the first space of a sentence pressed Retry.
 */
async function wordsWaitForTheirChat(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  const box = page.getByTestId("composer-input");
  const what = (words) => `${engine}, a chat with no message box yet: ${words}`;
  const pane = () =>
    page.evaluate(() => {
      const view = document.querySelector('[data-testid="chat-view"]');
      return { phase: view?.dataset.testPhase, keyboard: document.activeElement?.dataset.testid };
    });
  /** The chat's message box has the keyboard, behind `text`. */
  const written = async (chat, text, words) => {
    await page.locator(`[data-test-chat-id="${chat}"] .chat-header`).waitFor();
    await page.waitForFunction(
      () => document.activeElement?.matches('[data-testid="composer-input"]:enabled'),
      undefined,
    );
    assert.deepEqual(
      await box.evaluate((node) => [node.value, node.selectionStart]),
      [text, text.length],
      what(words),
    );
  };
  /** The first chat, with a word in its message box. Each chat takes most of a second to answer. */
  const first = async (query = "", join = "&join=900") => {
    await page.goto(`${url}/?preview=tour&open&late${join}${query}`);
    await page.locator('[data-test-chat-id="tour-checkout"] .chat-header').waitFor();
    await box.click();
    await page.keyboard.type("First");
  };
  const answers = (what) => page.evaluate((what) => window.lateAnswers[what](), what);
  /** `type` in the second chat's view, which has no message box until its answer is let go. */
  const early = async (type) => {
    await first("", "");
    await answers("hold");
    await page.keyboard.press("ControlOrMeta+2");
    await page.keyboard.type("one");
    const slow = '[data-test-chat-id="tour-search"][data-test-phase="attaching"]';
    await page.locator(slow).waitFor();
    await type();
    const waits = { phase: "attaching", keyboard: "typing-ahead" };
    assert.deepEqual(await pane(), waits, what("the keyboard waits"));
    await answers("release");
  };

  await early(async () => {
    await page.keyboard.type(" twos");
    await page.keyboard.press("Backspace");
  });
  await written("tour-search", "one two", "what was typed on the way and in its empty view");
  await page.keyboard.type("!");
  await answers("hold");
  await page.keyboard.press("ControlOrMeta+3");
  await page.keyboard.type("later");
  await page.keyboard.press("ControlOrMeta+1");
  await answers("release");
  await written("tour-checkout", "First", "the one it began in");
  await page.keyboard.press("ControlOrMeta+3");
  await written("tour-guide", "later", "one that was passed by");
  await page.keyboard.press("ControlOrMeta+2");
  await written("tour-search", "one two!", "the slow one again");

  // Everything a text field knows: a letter that is no key, a second line, a word taken back, and a
  // paste, whose file the message box takes up.
  await early(async () => {
    await page.keyboard.insertText("é");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("two tree");
    await page.keyboard.press(
      process.platform === "darwin" ? "Alt+Backspace" : "Control+Backspace",
    );
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([new Uint8Array(4)], "screen.png", { type: "image/png" }));
      const paste = { bubbles: true, cancelable: true, clipboardData };
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", paste));
    });
    await page.keyboard.type("three");
  });
  await written("tour-search", "oneé\ntwo three", "an accent, a second line, a word taken back");
  await page.getByRole("button", { name: /^View / }).waitFor();

  // Search, opened and closed again while the chat comes, gives the keyboard back to it.
  await early(async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    await page.keyboard.type(" two");
  });
  await written("tour-search", "one two", "Search closed over it");

  // A word that an input method still composes is not torn from it when the message box comes.
  if (engine === "chromium") {
    const system = await context.newCDPSession(page);
    const compose = (text) =>
      system.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await early(() => compose("か"));
    await page.locator('[data-test-chat-id="tour-search"][data-test-phase="live"]').waitFor();
    await page.waitForTimeout(300);
    assert.equal((await pane()).keyboard, "typing-ahead", what("a word half composed"));
    await compose("かん");
    await system.send("Input.insertText", { text: "漢" });
    await written("tour-search", "one漢", "a composed word");
    await system.detach();
  }

  // One that cannot be opened. The sentence goes on, spaces and all, and Enter presses Retry, which
  // wears the ring. From there the keyboard goes to the message box, of this chat or of the next.
  const refused = async (query, words) => {
    await first(query);
    await page.keyboard.press("ControlOrMeta+2");
    await page.keyboard.type("kept");
    await page.locator('[data-test-chat-id="tour-search"]').getByText(words).waitFor();
    await page.keyboard.type(" as it is");
    await ringed(`after "${words}"`);
  };
  const ringed = async (words) => {
    assert.equal((await pane()).keyboard, "typing-ahead", what(`the keyboard ${words}`));
    const { outlineStyle, outlineWidth } = await page
      .locator("[data-typing-again]", { hasText: "Retry" })
      .evaluate((button) => {
        const { outlineStyle, outlineWidth } = getComputedStyle(button);
        return { outlineStyle, outlineWidth };
      });
    assert.deepEqual([outlineStyle, outlineWidth], ["solid", "2px"], what(`Retry's ring ${words}`));
  };
  await refused("&closed=tour-search", "This chat could not be read.");
  await page.keyboard.press("Enter");
  await written("tour-search", "kept as it is", "after Retry");
  await refused("&closed=tour-search", "This chat could not be read.");
  await page.keyboard.press("ControlOrMeta+1");
  await written("tour-checkout", "First", "from Retry to another chat");
  // Before the first word a space presses it, as on any button, and Tab goes to it.
  await first("&closed=tour-search");
  await page.keyboard.press("ControlOrMeta+2");
  await page.getByTestId("chat-reattach").waitFor();
  await page.keyboard.press("Tab");
  assert.equal((await pane()).keyboard, "chat-reattach", what("Tab to Retry"));
  await first("&closed=tour-search");
  await page.keyboard.press("ControlOrMeta+2");
  await page.getByTestId("chat-reattach").waitFor();
  await page.keyboard.press("Space");
  await written("tour-search", "", "a space on Retry");
  // Its draft is refused twice: Retry keeps the ring, and Enter presses it once more.
  await refused("&unread=tour-search", "Could not open the saved draft. The file is in use.");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await ringed("after a Retry that did not help");
  await page.keyboard.press("Enter");
  await written("tour-search", "kept as it is", "after Retry for the draft");

  // In a terminal a letter can be the answer to what stands there, which nobody has seen yet: none
  // is kept for it. Its way back to the chat ends in the message box.
  const terminal = "auracode.chat-interface.tour-search";
  await page.evaluate((name) => localStorage.setItem(name, "terminal"), terminal);
  await first();
  await page.keyboard.press("ControlOrMeta+2");
  await page.keyboard.type("yes");
  await page.getByRole("button", { name: "Back to Chat" }).click();
  await written("tour-search", "", "letters for a terminal");
  await page.evaluate((name) => localStorage.removeItem(name), terminal);
  await page.close();
}

/**
 * A reader's ways through a long chat (`?preview=history`, 500 turns): Home and End arrive after one
 * press, a page key goes a page, and no painted frame misses the rows of a part of the pane. Until
 * 25 December 2026 a key's smooth scroll ended where a row it passed was higher than had been
 * thought, and every jump showed an empty pane first.
 */
async function longChatMoves(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  await page.setViewportSize({ width: 1280, height: 860 });
  const reading = () => {
    window.__frames = [];
    let stood = new Map();
    return () => {
      const log = document.querySelector('[data-testid="transcript"]');
      if (!log?.clientHeight) return;
      const view = log.getBoundingClientRect();
      const rows = [...log.querySelectorAll("[data-row-key]")]
        .map((row) => ({ key: row.dataset.rowKey, box: row.getBoundingClientRect() }))
        .filter(({ box }) => box.bottom > view.top && box.top < view.bottom)
        .sort((a, b) => a.box.top - b.box.top);
      // The highest part of the pane no row covers, and how far the words went since the last frame.
      let bare = 0;
      let down = view.top;
      for (const { box } of rows) {
        bare = Math.max(bare, box.top - down);
        down = Math.max(down, box.bottom);
      }
      const known = rows.find(({ key }) => stood.has(key));
      window.__frames.push({
        above: log.scrollTop,
        below: log.scrollHeight - log.clientHeight - log.scrollTop,
        bare: Math.round(Math.max(bare, view.bottom - down)),
        words: known ? Math.round(known.box.top - stood.get(known.key)) : 0,
      });
      stood = new Map(rows.map(({ key, box }) => [key, box.top]));
    };
  };
  await page.addInitScript({ content: painted(reading) });
  /** Every frame from `act` until the chat has stood still for a third of a second. */
  const film = async (what, act) => {
    await page.evaluate(() => {
      window.__frames.length = 0;
    });
    await act();
    await page.waitForFunction(() => {
      const last = window.__frames.slice(-20);
      return last.length === 20 && last.every(({ above }) => above === last[0].above);
    });
    const frames = await page.evaluate(() => [...window.__frames]);
    // The most there is without a row: the room before the first one, with "Load earlier" in it.
    const empty = frames.findIndex(({ bare }) => bare > 120);
    assert.equal(
      empty,
      -1,
      `${engine}, ${what}: frame ${empty} of ${frames.length} has ${frames[empty]?.bare}px without a row`,
    );
    return frames;
  };
  const arrives = async (what, act, side) => {
    const frames = await film(what, act);
    const left = Math.round(frames.at(-1)[side]);
    assert.ok(left <= 1, `${engine}: ${what} stops ${left}px on its way`);
  };
  const log = page.getByTestId("transcript");
  const latest = page.getByTestId("jump-latest");

  await page.goto(`${url}/?preview=history`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await film("a chat that opened", () => {});
  // With the keyboard on it a chat still follows: nothing in it has moved for that.
  await page.keyboard.press("Shift");
  await log.focus();
  await page.waitForTimeout(100);
  assert.equal(
    await latest.count(),
    0,
    `${engine}: a chat with the keyboard on it lets go of its end`,
  );
  await arrives("Home", () => page.keyboard.press("Home"), "above");
  await arrives("End", () => page.keyboard.press("End"), "below");
  assert.equal(await latest.count(), 0, `${engine}: End does not follow the chat again`);
  await arrives("Home once more", () => page.keyboard.press("Home"), "above");
  await arrives("Latest", () => latest.click(), "below");
  assert.equal(await latest.count(), 0, `${engine}: Latest does not follow the chat again`);
  await arrives("Command with an arrow up", () => page.keyboard.press("Meta+ArrowUp"), "above");
  await arrives("Command with an arrow down", () => page.keyboard.press("Meta+ArrowDown"), "below");
  const height = await log.evaluate((node) => node.clientHeight);
  for (const [key, way] of [
    ["PageUp", 1],
    ["PageUp", 1],
    ["PageUp", 1],
    ["PageDown", -1],
  ]) {
    const frames = await film(key, () => page.keyboard.press(key));
    const steps = frames.map(({ words }) => words * way);
    const went = steps.reduce((sum, step) => sum + step, 0);
    assert.ok(went > height * 0.7, `${engine}: ${key} goes ${went}px of ${height}`);
    // Not by the prompt's own line either, which comes and goes over the chat: its room would stop
    // the scroll on its way, so it waits for the end.
    const back = -Math.min(...steps);
    assert.ok(back <= 2, `${engine}: ${key} takes the words back by ${back}px in a frame`);
  }

  // A jump asked for while the browser still scrolls for a key arrives in full too, in one step at
  // the end of that scroll, and the chat follows its end again. Chromium adds what is left of a
  // key's way to any place written meanwhile: End stopped most of a page short.
  const to = (jump) => (jump === "Latest" ? latest.click() : page.keyboard.press(jump));
  for (const [key, way, jump, side] of [
    ["PageUp", 1, "End", "below"],
    ["PageUp", 1, "Latest", "below"],
    ["PageDown", -1, "Home", "above"],
  ])
    for (const wait of [0, 40, 90]) {
      const what = `${jump}, ${wait} ms after ${key}`;
      await arrives(
        `the way back before ${what}`,
        () => to(jump === "Home" ? "Home" : "End"),
        side,
      );
      const frames = await film(what, async () => {
        await page.keyboard.press(key);
        await page.waitForTimeout(wait);
        await to(jump);
      });
      const left = Math.round(frames.at(-1)[side]);
      assert.ok(left <= 1, `${engine}: ${what}, stops ${left}px on its way`);
      const there = frames.findLastIndex((frame) => frame[side] > 1) + 1;
      const back = -Math.min(0, ...frames.slice(0, there).map(({ words }) => words * way));
      assert.ok(
        back <= 2,
        `${engine}: ${what}, takes the words back by ${back}px before it is there`,
      );
      if (side === "below")
        assert.equal(await latest.count(), 0, `${engine}: ${what}, does not follow the chat again`);
    }
  // What the reader does next has the last word, and goes on from the place they had asked for: a
  // page or a line from the end, in one step with the jump that waited. Until 25 December 2026 the
  // jump was made and the key left to the browser, whose scroll the jump then ended on a slow Mac.
  for (const [keys, side, least, most] of [
    [["PageDown", "Home", "PageDown"], "above", height * 0.7, height],
    [["PageUp", "End", "ArrowUp"], "below", 39, 41],
    [["PageUp", "End", "PageUp"], "below", height * 0.7, height],
  ]) {
    const what = `${keys.join(", ")} in a hurry`;
    await arrives(
      `the way before ${what}`,
      () => to(keys[1] === "Home" ? "End" : "Home"),
      {
        above: "below",
        below: "above",
      }[side],
    );
    const frames = await film(what, async () => {
      for (const key of keys) await page.keyboard.press(key);
    });
    const left = Math.round(frames.at(-1)[side]);
    assert.ok(left >= least && left <= most, `${engine}: ${what}, stands ${left}px from the end`);
    assert.ok(
      frames.every((frame) => frame[side] > 1),
      `${engine}: ${what}, shows the end on its way`,
    );
  }
  await latest.waitFor();

  // The words a prompt's own line leads back to, from the end of a turn of a thousand calls.
  await page.goto(`${url}/?preview=large-turn`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await openWork(page);
  await page.getByTestId("tool-group").click();
  await log.focus();
  await arrives("End of a long turn", () => page.keyboard.press("End"), "below");
  const line = page.getByTestId("sticky-prompt");
  const { above } = (await film("a prompt's line", () => line.click())).at(-1);
  assert.ok(above <= 24, `${engine}: a prompt's line leads to ${above}px after its prompt`);
  await film("into a long turn", () => page.keyboard.press("PageDown"));
  const again = await film("a prompt's line right after PageDown", async () => {
    await page.keyboard.press("PageDown");
    await line.click();
  });
  assert.ok(
    again.at(-1).above <= 24,
    `${engine}: a prompt's line leads to ${again.at(-1).above}px after its prompt, right after a key`,
  );

  // Find's next match is one step, a long answer's row and its words in the same frame. What the
  // wheel has moved a moment before is over, and nothing to wait for.
  await page.goto(`${url}/?preview=history`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.evaluate(async () => {
    const { ev } = await import("/src/lib/chat/testing.ts");
    const lines = Array.from({ length: 160 }, (_, at) => (at === 140 ? "The needle." : "A line."));
    const detail = ["one", "two"].flatMap((turn) => [
      ev.turnStarted(turn),
      ev.user(`${turn}-user`, "Go on."),
      ev.message(`${turn}-answer`, lines.join("\n\n")),
      ev.turnEnded(turn),
    ]);
    window.dispatchEvent(new CustomEvent("ghost-preview-events", { detail }));
  });
  await page.keyboard.press("Control+f");
  const field = page.getByTestId("find-bar").getByRole("textbox", { name: "Find in chat" });
  await film("the first match", () => field.fill("needle"));
  await log.hover();
  for (const which of ["the next match", "and the one after it"]) {
    await film("a turn of the wheel", () => page.mouse.wheel(0, -60));
    const frames = await film(which, () => page.keyboard.press("Enter"));
    const steps = frames.filter(({ words }) => words !== 0).length;
    assert.equal(steps, 0, `${engine}: ${which} comes in ${steps + 1} steps`);
  }

  // What is inside keeps its keys: a field, and a part that has a scroll of its own. WebKit on a
  // Mac has no use for Home in a field: the caret stays where it is, and so does the chat.
  await page.goto(`${url}/?preview=history-question`);
  const answer = page.getByTestId("question-input");
  await answer.fill("An answer");
  const stood = await log.evaluate((node) => node.scrollTop);
  await page.keyboard.press("Home");
  await page.keyboard.type("Not ");
  assert.equal(
    await answer.inputValue(),
    engine === "webkit" && process.platform === "darwin" ? "An answerNot " : "Not An answer",
    `${engine}: Home leaves a field`,
  );
  assert.equal(await log.evaluate((node) => node.scrollTop), stood, `${engine}: a field's Home`);
  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto(`${url}/?preview=diff`);
  await openWork(page);
  await page.getByTestId("tool-group").click();
  await rests(page);
  // From the chat's end, where "Latest" does not stand over the button: it came up between its press
  // and its release once.
  await arrives("the end of a chat with a change", () => log.press("End"), "below");
  await page.getByRole("button", { name: "Show 26 more lines", exact: true }).click();
  await page.getByRole("button", { name: "Show fewer lines", exact: true }).waitFor();
  await rests(page);
  const lines = log.locator(".chat-diff-scroll").first();
  await arrives("the start of a chat with a change", () => log.press("Home"), "above");
  // The keyboard on it brings it into view, and the chat then stays where that took it.
  await film("a change with the keyboard on it", () => lines.focus());
  const held = await log.evaluate((node) => node.scrollTop);
  await film("a change's own End", () => page.keyboard.press("End"));
  assert.deepEqual(
    [
      await lines.evaluate((part) => part.scrollHeight - part.clientHeight - part.scrollTop < 2),
      await log.evaluate((node) => node.scrollTop),
    ],
    [true, held],
    `${engine}: End in a change is not the change's own`,
  );
  await arrives("End at a change's end", () => page.keyboard.press("End"), "below");
  await page.close();
}

/**
 * A chat that is all in view has nowhere to go and nothing to come back to, so no key brings up
 * "Latest", nor does the wheel or a press beside its words.
 */
async function chatInView(context, engine) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${url}/?preview=settled`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.evaluate(paints);
  const log = page.getByTestId("transcript");
  assert.equal(await log.evaluate((node) => node.scrollHeight - node.clientHeight), 0);
  await log.focus();
  const keys = ["PageUp", "PageDown", "ArrowUp", "Space", "Shift+Space", "Home", "End", "Tab"];
  for (const [what, act] of [
    ...keys.map((key) => [key, () => page.keyboard.press(key)]),
    ["the wheel", () => log.dispatchEvent("wheel", { deltaY: -100 })],
    ["a press beside its words", () => log.dispatchEvent("pointerdown", { button: 0 })],
  ]) {
    await act();
    await page.evaluate(async () => {
      for (let frame = 0; frame < 3; frame++) await window.painted();
    });
    assert.equal(
      await page.getByTestId("jump-latest").count(),
      0,
      `${engine}: ${what} offers the way to the end of a chat that is all in view`,
    );
  }
  await page.close();
}

/**
 * On a Mac the chat asks for its place again until the system answers (`lib/askAgain.ts`), and there
 * a place asked for ends the scroll a key has just begun. So nothing is asked for from the moment its
 * reader moves it. The answer never comes here, as on a Mac that is busy, and the chat grows by a
 * line at a time: there is always one more ask.
 */
/**
 * The ring of a chat the keyboard is on goes all the way round, over what scrolls through its edge:
 * drawn by the scroller itself it lay under a sent message and under a card.
 */
async function ringIsWhole(context, engine) {
  const page = await context.newPage();
  await page.goto(`${url}/?preview=history`);
  await page.locator('[data-test-phase="live"]').waitFor();
  const log = page.getByTestId("transcript");
  await page.keyboard.press("Shift");
  await log.focus();
  await log.evaluate((node) => {
    const { top } = node.getBoundingClientRect();
    const sent = [...node.querySelectorAll(".chat-user")]
      .map((message) => message.getBoundingClientRect())
      .filter((box) => box.top < top && box.height > 0)
      .at(-1);
    if (!sent) throw new Error("no sent message above the chat's edge");
    node.scrollTop += sent.top + sent.height / 2 - top;
  });
  await page.waitForTimeout(400);
  const clip = await log.boundingBox();
  const shot = (await page.screenshot({ clip })).toString("base64");
  const sides = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const { width, height } = image;
    const pen = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d");
    pen.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--g-focus");
    pen.fillRect(0, 0, 1, 1);
    const ring = pen.getImageData(0, 0, 1, 1).data;
    pen.drawImage(image, 0, 0);
    /** How much of a line of dots is in the ring's colour, or in the soft shadow of Latest on it. */
    const share = (...box) => {
      const { data } = pen.getImageData(...box);
      let same = 0;
      for (let at = 0; at < data.length; at += 4)
        if ([0, 1, 2].every((part) => Math.abs(data[at + part] - ring[part]) <= 30)) same += 4;
      return Math.round((same / data.length) * 100);
    };
    return {
      top: share(0, 1, width, 1),
      right: share(width - 2, 0, 1, height),
      bottom: share(0, height - 2, width, 1),
      left: share(1, 0, 1, height),
    };
  }, shot);
  assert.ok(
    Object.values(sides).every((share) => share >= 99),
    `${engine}: the ring round a chat, in hundredths of each side: ${JSON.stringify(sides)}`,
  );
  await page.close();
}

async function readerGoesFirst(context, engine) {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.addEventListener("scrollend", (event) => event.stopImmediatePropagation(), true);
  });
  const log = page.getByTestId("transcript");
  /** Counts how often the page writes the log's place, which is how it asks for one again. */
  const count = () =>
    log.evaluate((node) => {
      const place = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      window.__asked = 0;
      Object.defineProperty(node, "scrollTop", {
        get: () => place.get.call(node),
        set: (value) => {
          window.__asked += 1;
          place.set.call(node, value);
        },
      });
    });
  await page.goto(`${url}/?preview=thinking&os=macos`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.evaluate(async () => {
    const { ev } = await import("/src/lib/chat/testing.ts");
    const say = (events) =>
      window.dispatchEvent(new CustomEvent("ghost-preview-events", { detail: events }));
    window.__write = (lines) =>
      say([ev.message("written-answer", "And one more.\n\n".repeat(lines))]);
    say([ev.turnEnded("next"), ev.turnStarted("written"), ev.user("written-user", "Write on.")]);
    window.__write(80);
    window.__rests = false;
    window.__lines = 0;
    window.setInterval(() => {
      if (window.__rests) return;
      window.__write(1);
      window.__lines += 1;
    }, 50);
  });
  await count();
  await page.evaluate(() => {
    // Last of all that hear of it: what is written from here on is written after the reader.
    for (const name of ["keydown", "wheel", "touchmove", "pointerdown"])
      window.addEventListener(name, () => {
        window.__asked = 0;
      });
  });
  /**
   * The reader lets go, and moves nothing yet, in the frame in which a picture in the last row has
   * loaded: the list hears of its height before anything is rendered for the reader's press. Until
   * 25 December 2026 it then went along by that height, and on a Mac asked for the place again.
   */
  const letsGo = async (what, type, init) => {
    const went = await log.evaluate(
      (node, [type, init]) =>
        new Promise((done) => {
          // By the words on the screen: rows above them that turn out higher move the place as well.
          const words = () =>
            -node.querySelector('[data-row-key*="written-answer"]').getBoundingClientRect().top;
          requestAnimationFrame(() => {
            const Kind = { wheel: WheelEvent, pointerdown: PointerEvent }[type] ?? Event;
            const stood = words();
            node.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, ...init }));
            const last = [...node.querySelectorAll("[data-row-key]")].at(-1).firstElementChild;
            last.style.paddingBottom = `${last.clientHeight + 60}px`;
            setTimeout(() => done(words() - stood), 200);
          });
        }),
      [type, init],
    );
    // By one it may: WebKit can answer an ask with its first step, a pixel beside the place.
    assert.ok(Math.abs(went) <= 1, `${engine}: the chat goes on by ${went}px after ${what}`);
  };
  /**
   * The same behind a stretch that came all at once, a list or some code. Its row then reached past
   * the end of the list before it was measured, and what the list went too far by it still owed.
   * Until 25 December 2026 the reader who let go paid it, with every line written after that.
   */
  const letsGoBehindALot = async (what, type, init) => {
    const grown = await log.evaluate(async (node) => {
      window.__rests = true;
      const high = node.scrollHeight;
      window.__write(20);
      // The browser says where it stands in the frame after, WebKit in the one after that.
      for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
      return node.scrollHeight - high;
    });
    assert.ok(grown > 600, `${engine}: twenty lines come at once, ${grown}px of them`);
    await letsGo(`${what} behind a long stretch`, type, init);
    await page.evaluate(() => {
      window.__rests = false;
    });
  };
  const latest = page.getByTestId("jump-latest");
  /**
   * Whoever follows the end is owed nothing either: what the list owes is a place from before. As
   * the view gets lower (the terminal comes up under it) there is room for that place, and until
   * 29 December 2026 the chat went there, 248px above its end. The list drops it as soon as it
   * hears that it has moved, which the real windows of macOS and Linux tell it late.
   */
  const staysInALowerView = async () => {
    const far = await log.evaluate(async (node) => {
      const frames = async (count) => {
        for (let frame = 0; frame < count; frame += 1) await new Promise(requestAnimationFrame);
      };
      const late = (event) => event.target === node && event.stopImmediatePropagation();
      window.__rests = true;
      // Told where it stands between the lines and their measure, the list counts them twice.
      window.__write(3);
      requestAnimationFrame(() => node.dispatchEvent(new Event("scroll")));
      await frames(5);
      window.addEventListener("scroll", late, true);
      node.style.marginBottom = "280px";
      await frames(5);
      const far = node.scrollHeight - node.scrollTop - node.clientHeight;
      window.removeEventListener("scroll", late, true);
      node.style.removeProperty("margin-bottom");
      await frames(5);
      window.__rests = false;
      return far;
    });
    assert.ok(far <= 1, `${engine}: the chat stands ${far}px from its end in a lower view`);
  };
  await log.press("End");
  await latest.waitFor({ state: "detached" });
  await staysInALowerView();
  for (const [what, act] of [
    ["an arrow key", () => page.keyboard.press("ArrowUp")],
    ["a page key", () => page.keyboard.press("PageUp")],
    ["the wheel", () => letsGo("the wheel", "wheel", { deltaY: -1 })],
    ["a finger", () => letsGo("a finger", "touchmove", {})],
    ["the scroll bar", () => letsGo("the scroll bar", "pointerdown", { button: 0 })],
    ["the wheel", () => letsGoBehindALot("the wheel", "wheel", { deltaY: -1 })],
    ["a finger", () => letsGoBehindALot("a finger", "touchmove", {})],
    ["the scroll bar", () => letsGoBehindALot("the scroll bar", "pointerdown", { button: 0 })],
  ]) {
    await log.press("End");
    await latest.waitFor({ state: "detached" });
    await page.waitForFunction(() => window.__asked > 4);
    await act();
    // Five lines while the reader is away. On a busy Mac a quarter second can end
    // before WebKit has run the interval or drawn the way back to the end.
    const since = await page.evaluate(() => window.__lines);
    await page.waitForFunction((from) => window.__lines >= from + 5, since);
    await latest.waitFor({ state: "visible" });
    assert.equal(
      await page.evaluate(() => window.__asked),
      0,
      `${engine}: the chat asks for its old place after ${what}`,
    );
    assert.equal(await latest.count(), 1, `${engine}: the chat holds its end after ${what}`);
  }
  // An End pressed just before goes along with the key, and holds nobody either: the answer grows
  // by a line twenty times a second, and the chat stands.
  await log.press("End");
  await latest.waitFor({ state: "detached" });
  for (const key of ["PageUp", "End", "ArrowUp"]) await page.keyboard.press(key);
  const stands = await log.evaluate(async (node) => {
    let since = performance.now();
    for (let last = -1, began = since; performance.now() - began < 5000; ) {
      await new Promise(requestAnimationFrame);
      if (node.scrollTop !== last) since = performance.now();
      else if (performance.now() - since > 400) return true;
      last = node.scrollTop;
    }
    return false;
  });
  assert.ok(stands, `${engine}: the chat holds its end after PageUp, End and an arrow key`);
  assert.equal(
    await latest.count(),
    1,
    `${engine}: no way back after PageUp, End and an arrow key`,
  );

  // The list puts itself right as rows come up that are higher or lower than was thought. While its
  // reader moves it, it asks for none of that again: each ask would hold them back.
  for (const [what, name, move] of [
    ["the wheel", "wheel", () => page.mouse.wheel(0, -200)],
    [
      "a finger",
      "touchmove",
      () =>
        log.evaluate((node) => {
          node.dispatchEvent(new Event("touchmove", { bubbles: true }));
          node.scrollBy(0, -200);
        }),
    ],
    // One press, and the bar goes along with the hand: nothing but the press tells of the reader.
    [
      "the scroll bar",
      "scroll",
      (turn) =>
        log.evaluate((node, turn) => {
          if (turn === 0)
            node.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
          node.scrollBy(0, -200);
        }, turn),
    ],
  ]) {
    await page.goto(`${url}/?preview=history&os=macos`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await count();
    // Nobody answers here, so it asks thirty times for the place it opened at. Those are over first.
    await page.evaluate(async () => {
      for (let still = 0, last = -1; still < 12; still += 1) {
        await new Promise(requestAnimationFrame);
        if (window.__asked !== last) still = 0;
        last = window.__asked;
      }
      window.__asked = 0;
    });
    await log.evaluate((node, name) => {
      const scrollTo = node.scrollTo.bind(node);
      window.__righted = 0;
      window.__held = 0;
      node.scrollTo = (...place) => {
        window.__righted += 1;
        scrollTo(...place);
      };
      let moved = Number.NEGATIVE_INFINITY;
      let before = 0;
      const note = () => {
        // A quarter of a second after the last of it the chat may ask again.
        if (performance.now() - moved < 200) window.__held += window.__asked - before;
        before = window.__asked;
      };
      const reader = () => {
        note();
        moved = performance.now();
      };
      window.addEventListener(name, reader, true);
      const look = () => {
        note();
        requestAnimationFrame(look);
      };
      look();
    }, name);
    await log.hover();
    for (let turn = 0; turn < 12; turn++) {
      await move(turn);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(300);
    const { righted, held } = await page.evaluate(() => ({
      righted: window.__righted,
      held: window.__held,
    }));
    assert.ok(righted > 5, `${engine}: ${what} meets no row of another height (${righted})`);
    assert.equal(held, 0, `${engine}: the chat holds ${what} back`);
  }
  await page.close();
}

// `[--server URL] [--engines chromium,webkit] [--part 1|2|3]`: each engine and each part is a check of
// its own in browser-checks.mjs, so that several machines can share them. Part 1 is how a chat opens,
// moves and finds; part 2 is every state of a chat, read for its accessibility; part 3 works through
// what is in one. Without `--part`, all three run.
const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
    part: { type: "string" },
  },
});
if (values.part !== undefined && !["1", "2", "3"].includes(values.part))
  throw new Error(`--part is 1, 2 or 3, not ${values.part}`);
const runs = (part) => values.part === undefined || values.part === part;
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/chat-browser");
const server = await previewServer(values.server);
const url = server.url;
await mkdir(out, { recursive: true });

/** The queue's waits (`?preview=queue-*`): the words its head says and the actions it offers. */
const QUEUE_CASES = [
  { mode: "queue-starting", reason: "starting", text: "Starting Claude Code", action: null },
  {
    mode: "queue-working",
    reason: "working",
    text: "Claude Code is still working",
    action: "Send now",
  },
  {
    mode: "queue-finishing",
    reason: "finishing_turn",
    text: "Waiting for Claude Code to finish its turn",
    action: "Send now",
  },
  {
    mode: "queue-answer",
    reason: "needs_answer",
    text: "Answer the permission request first",
    action: null,
  },
  {
    mode: "queue-held",
    reason: "held",
    text: "Held after a restart",
    action: ["Send it now", "Discard", "Send all"],
  },
  {
    mode: "queue-failed",
    reason: "start_failed",
    text: "Claude Code could not start",
    action: "Retry",
  },
  {
    mode: "queue-missing",
    reason: "folder_missing",
    text: "This worktree's folder is missing",
    action: "Recreate folder",
  },
];

async function workingLifecycle(page, engine, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await page.goto(`${url}/?preview=thinking&strict`);
  const line = page.getByTestId("working-line");
  await line.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await line.count(), 1, `${engine}/${theme}: duplicate working lines`);
  assert.equal(await line.locator('[role="status"]').textContent(), "Claude Code is working");
  const initial = await line.getAttribute("data-test-verb");
  await page.waitForFunction(
    (before) => document.querySelector('[data-testid="working-line"]')?.dataset.testVerb !== before,
    initial,
    { timeout: 4500 },
  );
  assert.match((await line.locator(".chat-working-time").textContent()) ?? "", /^[1-9]\d* s$/);
  assert.equal(await line.locator(".chat-working-words").getAttribute("aria-hidden"), "true");

  // A hidden document stops choosing new words. Bringing it back starts one fresh interval.
  await hideWindow(page, true);
  const paused = await line.getAttribute("data-test-verb");
  await page.waitForTimeout(3600);
  assert.equal(await line.getAttribute("data-test-verb"), paused, "hidden working words rotate");
  await hideWindow(page, false);

  const step = (name) =>
    page.evaluate(
      (detail) =>
        window.dispatchEvent(new CustomEvent("auracode-preview-working-step", { detail })),
      name,
    );
  // The reader can follow the newest words without extra rows shifting the chat.
  await step("think");
  const disclosure = line.getByRole("button", { name: "Reasoning", exact: true });
  await disclosure.waitFor();
  assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
  assert.equal(await page.getByTestId("working-reasoning").isVisible(), false);
  await disclosure.click();
  await page
    .getByTestId("working-reasoning")
    .getByText("Weighing the narrow layout", { exact: true })
    .waitFor();
  assert.equal(await line.getAttribute("data-hidden"), null, "reasoning hid the working line");
  const thoughts = page.locator('[data-test-turn-id="next"] [data-test-kind="thought"]');
  assert.equal(await thoughts.count(), 0, "reasoning took a row of its own");
  await step("tools");
  const group = page.getByTestId("tool-group").last();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="tool-group"]')]
      .at(-1)
      ?.textContent.includes("searching for 1 pattern"),
  );
  assert.match((await group.textContent()) ?? "", /Reading 1 file and searching for 1 pattern/);
  assert.equal(
    await group.getAttribute("data-test-count"),
    "2",
    "a wordless thought split a tool stretch",
  );
  assert.equal(await line.count(), 1, "tools duplicated the working line");
  assert.equal(
    await page.getByTestId("working-reasoning").count(),
    0,
    "done reasoning stayed live",
  );
  // The reasoning around the calls is part of their stretch: none shows while it is closed.
  assert.equal(await thoughts.count(), 0, "reasoning showed outside its stretch");
  await group.focus();
  await rowsGoAlong(page, () => page.keyboard.press("Enter"), "a stretch opens in Strict Mode");
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator('[data-test-turn-id="next"] [data-test-kind="tool"]').count(), 2);
  // Opened, the stretch lists its reasoning that has words, in order; the wordless blink has none.
  assert.deepEqual(
    (await thoughts.getByTestId("thought-toggle").allTextContents()).map((text) => text.trim()),
    ["Thought for 2 s", "Thought for 3 s"],
  );
  const reasoning = thoughts.first();
  assert.equal(await reasoning.getByTestId("thought-body").isVisible(), false);
  await reasoning.getByTestId("thought-toggle").click();
  await reasoning
    .getByTestId("thought-body")
    .getByText(/sidebar truncates long titles/)
    .waitFor();
  await reasoning.getByTestId("thought-toggle").click();
  await page.waitForFunction(
    () =>
      !document.querySelector('[data-test-turn-id="next"] [data-test-kind="thought"] details')
        ?.open,
  );
  await group.focus();
  await page.keyboard.press("Space");
  await settled(page);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-test-turn-id="next"] [data-test-kind="tool"]').length === 0,
  );
  assert.equal(await group.getAttribute("aria-expanded"), "false");
  assert.equal(await thoughts.count(), 0, "closing the stretch left its reasoning");

  // OS preference and application overrides both stop all working-line motion immediately.
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="working-line"]')?.hasAttribute("data-still"),
  );
  const still = await line.getAttribute("data-test-verb");
  await page.waitForTimeout(3600);
  assert.equal(await line.getAttribute("data-test-verb"), still, "reduced-motion words rotate");
  assert.equal(await line.locator(".chat-working-sheen").count(), 0);
  assert.equal(
    await line.evaluate(
      (node) =>
        node.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length,
    ),
    0,
  );
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  // Vite serves the module at /@fs/ followed by its path without a leading slash, so a POSIX path
  // must not add a second one: "/@fs//Users/..." would load a separate copy the app never reads.
  const motionPath = resolve(app, "../../packages/ui/src/motion.ts").replaceAll("\\", "/");
  const motionModule = `/@fs/${motionPath.replace(/^\/+/, "")}`;
  for (const preference of ["reduced", "off"]) {
    await page.evaluate(
      async ({ path, preference }) => {
        const { setMotionPreference } = await import(path);
        setMotionPreference(preference);
      },
      { path: motionModule, preference },
    );
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="working-line"]')?.hasAttribute("data-still"),
    );
    assert.equal(await line.locator(".chat-working-sheen").count(), 0);
    assert.equal(
      await line.evaluate(
        (node) =>
          node.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length,
      ),
      0,
    );
  }
  await page.evaluate(
    async (path) => (await import(path)).setMotionPreference("full"),
    motionModule,
  );

  await line.evaluate((node) => {
    window.__workingFooterRow = node.closest("[data-row-key]");
  });
  await step("text");
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="working-line"]')?.hasAttribute("data-hidden"),
  );
  await step("rest");
  await page.waitForTimeout(100);
  assert.equal(
    await line.getAttribute("data-hidden"),
    "",
    "working line returned before text rested",
  );
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="working-line"]')?.hasAttribute("data-hidden"),
  );
  await step("finish");
  await line.waitFor({ state: "detached" });
  const footer = page.locator('[data-test-turn-id="next"] [data-testid="turn-footer"]');
  await footer.waitFor();
  assert.equal(
    await footer.evaluate((node) => node.closest("[data-row-key]") === window.__workingFooterRow),
    true,
    "footer remounted the working row",
  );
  // The ended turn's reasoning folds with its calls under Worked for.
  assert.equal(await page.locator('[data-test-kind="thought"]').count(), 0);
  await settled(page);
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  assert.deepEqual(scan.violations, [], `${engine}/${theme}: live-turn accessibility`);
}

/**
 * What a call shows besides its output (missing features A), each kind drawn as what it is
 * (owner, 9 December 2026): Claude's to-do list as the turn's plan and as its call's own list, a
 * read as its file's numbered lines, a search as its matches marked and its files, a web search's
 * links in place of their JSON, a page as its address, its question and its words, an MCP call's
 * input and JSON reply set out over lines, an edit's line counts and its file shown once, a long
 * command on its own lines with what it is for under it, a compacted conversation as a notice,
 * and Compact conversation where the agent lists /compact.
 */
async function toolDetails(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${url}/?preview=tool-details`);
  await page
    .getByText("Claude Code compacted the conversation from 153k tokens", { exact: false })
    .waitFor();
  for (const entry of [
    "Search for open sidebar bugs",
    "Fix the scroll position bug",
    "Run the sidebar tests",
  ])
    await page.getByText(entry, { exact: true }).first().waitFor();
  await page.getByTestId("tool-group").filter({ hasText: "browsed 2 pages" }).click();
  const call = (name) =>
    page.locator(".chat-tool").filter({ has: page.locator(".chat-tool-head", { hasText: name }) });
  await page.evaluate(() => {
    for (const summary of document.querySelectorAll(".chat-tool-head")) {
      const details = summary.parentElement;
      if (details && !details.open) summary.click();
    }
  });
  const search = call("Searched the web");
  const links = search.getByTestId("tool-links").getByRole("link");
  assert.deepEqual(
    await links.evaluateAll((nodes) =>
      nodes.map((node) => [node.textContent, node.getAttribute("href")]),
    ),
    [
      [
        "Element: scrollIntoView() method",
        "https://developer.mozilla.org/en-US/docs/Web/API/Element/scrollIntoView",
      ],
      [
        "Keeping the selected item visible [React]",
        "https://react.dev/learn/manipulating-the-dom-with-refs",
      ],
    ],
  );
  assert.doesNotMatch(await search.getByTestId("tool-text").textContent(), /Links:/);
  const mcp = call("search_issues");
  const input = mcp.getByTestId("tool-input");
  assert.match(await input.textContent(), /queryis:open label:sidebar/);
  assert.match(await input.textContent(), /limit5/);
  assert.match(await mcp.getByTestId("tool-text").textContent(), /\{\n {2}"total_count": 2,/);
  assert.equal((await call("Edited").locator(".chat-tool-delta").textContent()).trim(), "+2 −1");
  assert.match(await call("Ran").getByTestId("tool-input").textContent(), /vitest run \\\n/);
  // What the command is for, under its line (its title here is the command itself).
  await call("Ran").locator("[data-caption] dd", { hasText: "Run the sidebar tests" }).waitFor();
  // Each opened call is a row of its own, and the virtual list keeps only the rows near the view:
  // from the foot of the transcript, climb until the latest call by that name is drawn, then open it.
  // (The first turn has a "Read Sidebar.tsx" of its own, higher up.)
  const reveal = async (name) => {
    await page.evaluate(() => {
      const transcript = document.querySelector('[data-testid="transcript"]');
      transcript.scrollTop = transcript.scrollHeight;
    });
    await page.waitForFunction((name) => {
      const transcript = document.querySelector('[data-testid="transcript"]');
      const head = [...document.querySelectorAll(".chat-tool-head")].findLast((node) =>
        node.textContent.includes(name),
      );
      if (!head) {
        transcript.scrollTop -= transcript.clientHeight / 2;
        return false;
      }
      // Scrolling can replace this virtual row. Find it again on the next
      // frame and only finish once the open summary is inside the scrollport.
      const bounds = transcript.getBoundingClientRect();
      const box = head.getBoundingClientRect();
      if (box.top < bounds.top || box.bottom > bounds.bottom) {
        head.scrollIntoView({ block: "center" });
        return false;
      }
      if (head.parentElement?.open) return true;
      head.click();
      return false;
    }, name);
    return call(name).last();
  };
  // The to-do update opens onto the list it set, not onto "No output".
  const todo = await reveal("Updated the to-do list");
  await todo.getByRole("list", { name: "To-do list" }).waitFor();
  assert.deepEqual(
    await todo.getByRole("list", { name: "To-do list" }).getByRole("listitem").allInnerTexts(),
    ["Search for open sidebar bugs", "Fix the scroll position bug", "Run the sidebar tests"],
  );
  assert.equal(await todo.getByText("No output", { exact: false }).count(), 0);
  // The read: its file once, its range, and its lines by their own numbers.
  const read = await reveal("Read Sidebar.tsx");
  const listing = read.getByTestId("file-listing");
  await listing.getByText("Lines 18–26", { exact: true }).waitFor();
  assert.deepEqual(
    (await listing.locator(".chat-diff-number").allInnerTexts()).map(Number),
    [18, 19, 20, 21, 22, 23, 24, 25, 26],
  );
  assert.match(await listing.locator(".chat-diff-code").first().textContent(), /^export function/);
  assert.equal(await read.getByTestId("tool-locations").count(), 0);
  // The search: where, how many, its files, the matched text marked.
  const grep = await reveal("Searched for scrollIntoView");
  assert.equal(
    (await grep.locator(".chat-tool-count").textContent()).trim(),
    "3 matches in 2 files",
  );
  assert.match(
    await grep.locator(".chat-tool-scope").textContent(),
    /in src\/components · \*\.tsx/,
  );
  assert.deepEqual(
    [...new Set(await grep.locator(".chat-tool-mark").allInnerTexts())],
    ["scrollIntoView"],
  );
  assert.equal(await grep.locator(".chat-tool-mark").count(), 3);
  assert.equal(await (await reveal("Found")).locator(".chat-tool-files li").count(), 3);
  // The page: its address opens it, its question and its words under it.
  const page_ = await reveal("Fetched");
  assert.equal(
    await page_.locator("a.chat-tool-address").getAttribute("href"),
    "https://developer.mozilla.org/en-US/docs/Web/API/Element/scrollIntoView",
  );
  await page_.getByText("What does block: nearest do, and does it move focus?").waitFor();
  assert.match(await page_.getByTestId("tool-text").textContent(), /scrolls only as far as needed/);
  await page.locator('summary[aria-label="Chat details and controls"]').click();
  await page.getByTestId("chat-compact").waitFor();
  await page.keyboard.press("Escape");
  await settled(page);
  assert.deepEqual(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze()
    ).violations.map((violation) => violation.id),
    [],
    `tool details, ${theme}`,
  );
}
/**
 * Code colours, math and a diagram in one answer (missing features A): highlight.js's colours as
 * elements, KaTeX's inline and display math, and a Mermaid drawing with its code a click away.
 */
/**
 * Rewind where the turn has no auracode checkpoint (Automatic checkpoints off) but the agent keeps
 * its own (Claude's file rewind): its preview lists the files, the confirmation restores them and
 * goes on to the message's Edit, and the next preview finds nothing left to restore.
 */
async function nativeRewind(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${url}/?preview=settled&native-rewind`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.locator(".chat-user-wrap").first().hover();
  await page.getByRole("button", { name: "Rewind to before this message" }).first().click();
  const section = page.getByRole("region", { name: /^Restore with / });
  await section
    .getByText("kept a copy of each file its edit tools changed", { exact: false })
    .waitFor();
  assert.deepEqual(
    await section
      .getByRole("list", { name: "Files to restore" })
      .getByRole("listitem")
      .allInnerTexts(),
    ["src/components/Sidebar.tsx", "src/styles.css"],
  );
  await page.getByText("2 files to restore", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Stop session to revert" }).count(), 0);
  await page.getByRole("button", { name: "Review restore" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("lines change back.", { exact: false }).waitFor();
  assert.ok(
    await dialog
      .getByRole("checkbox", { name: "Then edit this message to continue from there" })
      .isChecked(),
    "native restore did not offer its Edit",
  );
  await settled(page);
  const scan = await new AxeBuilder({ page })
    .include("dialog[open]")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(scan.violations, [], `${theme} native restore accessibility`);
  await page.screenshot({ path: resolve(out, `native-rewind-${theme}.png`) });
  await dialog.getByRole("button", { name: "Restore 2 files", exact: true }).click();
  await page.getByRole("button", { name: "Review edited prompt", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByText("Restored 2 files.", { exact: true }).waitFor();
  await section.getByText("has changed no files since this message", { exact: false }).waitFor();
  await page.getByText("Nothing to restore", { exact: true }).waitFor();
}

/**
 * Review in Changes (missing features C): comments on a diff's lines, by keyboard and pointer, kept
 * while the panel closes, then sent as one message; and asking the agent to review the changes.
 */
async function reviewComments(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${url}/?preview=settled`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.getByRole("table", { name: "File line changes" }).waitFor();
  const bar = page.getByTestId("changes-review");
  await bar.getByText("Comment on any line", { exact: true }).waitFor();
  const focused = () =>
    page.evaluate(
      () =>
        `${document.activeElement?.tagName}:${document.activeElement?.getAttribute("aria-label")}`,
    );
  const lines = page.getByRole("region", { name: "Line changes for src/components/Sidebar.tsx" });
  // One comment button takes Tab, the first changed line's; the arrows move between lines. WebKit
  // on macOS tabs between text fields only, as Safari does by default; Option+Tab reaches buttons.
  await lines.focus();
  const webkitOnMac =
    process.platform === "darwin" && page.context().browser()?.browserType().name() === "webkit";
  await page.keyboard.press(webkitOnMac ? "Alt+Tab" : "Tab");
  assert.equal(await focused(), "BUTTON:Comment on removed line 2");
  for (const key of ["ArrowDown", "ArrowDown", "ArrowDown"]) await page.keyboard.press(key);
  assert.equal(await focused(), "BUTTON:Comment on line 4");
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "TEXTAREA:Comment on line 4", "the editor did not take focus");
  await page.keyboard.type("Keep the active chat in view.");
  await page.keyboard.press("Enter");
  await page.getByTestId("diff-comment").first().waitFor();
  assert.equal(await focused(), "BUTTON:Comment on line 4", "focus did not return to the line");
  // Esc closes only the editor, never the panel.
  await page.getByRole("button", { name: "Comment on removed line 2" }).click();
  await page.getByRole("textbox", { name: "Comment on removed line 2" }).fill("Why did this go?");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".changes-panel").count(), 1, "Esc closed the panel");
  assert.equal(await focused(), "BUTTON:Comment on removed line 2");
  await page.getByRole("button", { name: "Comment on removed line 2" }).click();
  await page.getByRole("textbox", { name: "Comment on removed line 2" }).fill("Why did this go?");
  await page.getByRole("button", { name: "Add comment", exact: true }).click();
  await bar.getByText("2 comments", { exact: true }).waitFor();
  // A comment stays inside the visible width, however long its file's lines.
  const view = await lines.boundingBox();
  for (const box of await page.getByTestId("diff-comment").all()) {
    const edge = await box.boundingBox();
    assert.ok(edge && view && edge.x + edge.width <= view.x + view.width + 1, "comment overflows");
  }
  await page.getByRole("button", { name: "Comment on line 3", exact: true }).click();
  await settled(page);
  const scan = await new AxeBuilder({ page })
    .include(".changes-panel")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(scan.violations, [], `${theme} review comments accessibility`);
  await page.screenshot({ path: resolve(out, `review-comments-${theme}.png`) });
  await page.keyboard.press("Escape");
  // The comments wait while the panel is closed.
  await page.getByRole("button", { name: "Close Changes" }).click();
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.getByRole("table", { name: "File line changes" }).waitFor();
  assert.equal(await page.getByTestId("diff-comment").count(), 2, "comments were lost");
  await page.getByRole("button", { name: "Delete the comment on removed line 2" }).click();
  assert.equal(await page.getByTestId("diff-comment").count(), 1);
  assert.equal(await focused(), "BUTTON:Comment on removed line 2");
  await bar.getByRole("button", { name: "Send comment", exact: true }).click();
  await bar.getByText("Comment sent.", { exact: true }).waitFor();
  assert.equal(await page.getByTestId("diff-comment").count(), 0, "sent comments stayed");
  const prompts = page.getByTestId("prompt-text");
  assert.equal(
    await prompts.last().textContent(),
    "Please address this comment on your changes:\n\nsrc/components/Sidebar.tsx:4\n> <ChatList keepActiveVisible />\nKeep the active chat in view.",
  );
  await bar.getByRole("button", { name: /^Ask .+ to review$/ }).click();
  await bar.getByText("Review requested.", { exact: true }).waitFor();
  const request = await prompts.last().textContent();
  assert.ok(
    request?.startsWith(
      "Review the changes from your last turn.\n\nThe files that changed:\n- src/components/Sidebar.tsx\n- src/styles.css\n",
    ),
    `review request: ${request}`,
  );
  // A comment on a file put back goes with it: the changes it was about no longer exist.
  await page.locator(".changes-file-list button", { hasText: "src/styles.css" }).click();
  await page.getByRole("region", { name: "Line changes for src/styles.css" }).waitFor();
  await page.getByRole("button", { name: "Comment on line 2", exact: true }).click();
  await page.getByRole("textbox", { name: "Comment on line 2", exact: true }).fill("Keep 240px.");
  await page.keyboard.press("Enter");
  await bar.getByText("1 comment", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: "Select src/styles.css for revert" }).check();
  await page.getByRole("button", { name: "Stop session to revert" }).click();
  await page.getByRole("button", { name: "Review revert" }).click();
  await page.getByRole("button", { name: "Revert 1 file", exact: true }).click();
  await page.getByText("Reverted 1 file.", { exact: true }).waitFor();
  await bar.getByText("Comment on any line", { exact: true }).waitFor();
  // While a request waits for its answer, nothing is sent: the comments wait, and the bar says why.
  await page.goto(`${url}/?preview=permission`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.getByRole("table", { name: "File line changes" }).waitFor();
  await bar.getByText(/^Answer .+'s request first$/).waitFor();
  assert.ok(await bar.getByRole("button", { name: /^Ask .+ to review$/ }).isDisabled());
  await page.getByRole("button", { name: "Comment on line 4", exact: true }).click();
  await page.getByRole("textbox", { name: "Comment on line 4", exact: true }).fill("Later.");
  await page.keyboard.press("Enter");
  assert.ok(await bar.getByRole("button", { name: "Send comment", exact: true }).isDisabled());
}

/**
 * One change reverted on its own (missing features C): Changes folds what did not change, keeps
 * every revert behind Stop while the session runs, and a change's Revert puts back only its
 * lines, moving a later line's comment with them.
 */
async function hunkRevert(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${url}/?preview=settled`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.locator(".changes-file-list button", { hasText: "src/styles.css" }).click();
  const lines = page.getByRole("region", { name: "Line changes for src/styles.css" });
  await lines.waitFor();
  // Each change shows with three lines around it; the nine unchanged lines between them fold.
  assert.equal(await lines.locator(".chat-diff-line").count(), 15);
  const unfold = lines.getByRole("button", { name: "Show 9 unchanged lines" });
  await unfold.waitFor();
  const reverts = lines.getByRole("button", { name: /^Revert the change at line/ });
  assert.equal(await reverts.count(), 0, "a live session offered a revert");
  await page.getByRole("button", { name: "Comment on line 21", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Comment on line 21", exact: true })
    .fill("Close the block.");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Stop session to revert" }).click();
  await lines.getByRole("button", { name: "Revert the change at line 2" }).waitFor();
  assert.equal(await reverts.count(), 2);
  // The fold carried the next change's Revert; opened, that change gets its own band.
  await unfold.click();
  assert.equal(await lines.locator(".chat-diff-line").count(), 24);
  assert.equal(await reverts.count(), 2);
  await lines.getByRole("button", { name: "Revert the change at line 19" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("lines change back.", { exact: false }).waitFor();
  assert.equal(await dialog.locator(".chat-diff-totals").textContent(), "+2 −1");
  await settled(page);
  const scan = await new AxeBuilder({ page })
    .include("dialog[open]")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(scan.violations, [], `${theme} hunk revert accessibility`);
  await page.screenshot({ path: resolve(out, `hunk-revert-${theme}.png`) });
  await dialog.getByRole("button", { name: "Revert change", exact: true }).click();
  await page.getByText("Reverted the change in src/styles.css.", { exact: true }).waitFor();
  // The other change stays, and the comment below the reverted one moved up with its line.
  await lines.getByRole("button", { name: "Revert the change at line 2" }).waitFor();
  assert.equal(await reverts.count(), 1);
  assert.equal(
    await page
      .getByTestId("diff-comment")
      .evaluate(
        (node) =>
          node.closest("tr")?.previousElementSibling?.querySelector('[data-side="new"]')
            ?.textContent,
      ),
    "20",
  );
  await settled(page);
  const panel = await new AxeBuilder({ page })
    .include(".changes-panel")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(panel.violations, [], `${theme} folded changes accessibility`);
  await page.screenshot({ path: resolve(out, `hunk-reverted-${theme}.png`) });
}

/**
 * Find in chat (missing features D): Ctrl+F opens a bar over the transcript that counts the
 * query in messages and answers, steps through the matches with Enter and Shift+Enter, highlights
 * them, and brings a match in a row the virtual list had not rendered into view, as one under the
 * fold of a long prompt or out of a code block's view.
 */
async function findInChat(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${url}/?preview=settled`);
  // The transcript, not just the phase: the chat's record can arrive a moment after it.
  await page.getByTestId("prompt-text").first().waitFor();
  await page.keyboard.press("Control+f");
  const bar = page.getByTestId("find-bar");
  await bar.waitFor();
  const field = bar.getByRole("textbox", { name: "Find in chat" });
  assert.ok(await field.evaluate((node) => node === document.activeElement), "find took no focus");
  const count = page.getByTestId("find-count");
  const highlights = () =>
    page.evaluate(() => [
      CSS.highlights.get("chat-find")?.size ?? 0,
      CSS.highlights.get("chat-find-current")?.size ?? 0,
    ]);
  // The prompt and the answer, its code included; the tool output saying "chat" is not searched.
  await page.keyboard.type("chat");
  await count.getByText("1 of 5", { exact: true }).waitFor();
  assert.deepEqual(await highlights(), [5, 1]);
  // Marked is what is seen in its colour: a rule an engine does not hand down marks nothing.
  /** How much of a found or chosen range is drawn on a colour at this moment, in hundredths. */
  const share = async (token, range) => {
    const clip = await page.evaluate((from) => {
      const { x, y, width, height } = window[from]().getBoundingClientRect();
      return { x, y, width, height };
    }, range);
    const shot = (await page.screenshot({ clip })).toString("base64");
    return page.evaluate(
      async ([png, name]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const { width, height } = image;
        const pen = Object.assign(document.createElement("canvas"), { width, height }).getContext(
          "2d",
        );
        // On what lies under it: the colour of what is chosen lets that through.
        pen.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--g-bg");
        pen.fillRect(0, 0, 1, 1);
        pen.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name);
        pen.fillRect(0, 0, 1, 1);
        const wanted = pen.getImageData(0, 0, 1, 1).data;
        pen.drawImage(image, 0, 0);
        const { data } = pen.getImageData(0, 0, width, height);
        let same = 0;
        for (let at = 0; at < data.length; at += 4)
          if ([0, 1, 2].every((part) => Math.abs(data[at + part] - wanted[part]) <= 14)) same += 4;
        return Math.round((same / data.length) * 100);
      },
      [shot, token],
    );
  };
  /** The same, once it is drawn: WebKit marks what was just chosen a frame after it was. */
  const drawnOn = async (token, range, least) => {
    let drawn = await share(token, range);
    for (let tries = 0; drawn <= least && tries < 40; tries++) {
      await page.waitForTimeout(50);
      drawn = await share(token, range);
    }
    return drawn > least;
  };
  await page.keyboard.press("Enter");
  await count.getByText("2 of 5", { exact: true }).waitFor();
  // Never the first match: it stands in the shadow of the bar, which dims it.
  await page.evaluate(() => {
    const inOrder = (a, b) => a.compareBoundaryPoints(Range.START_TO_START, b);
    window.foundNow = () => [...CSS.highlights.get("chat-find-current")][0];
    window.foundToo = () => [...CSS.highlights.get("chat-find")].sort(inOrder).at(-1);
    window.chosen = () => getSelection().getRangeAt(0);
  });
  await settled(page);
  assert.ok(await drawnOn("--g-accent-line", "foundNow", 40), `${theme}: the match find is at`);
  assert.ok(await drawnOn("--g-selection", "foundToo", 40), `${theme}: the other matches`);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Enter");
  await count.getByText("5 of 5", { exact: true }).waitFor();
  await bar.getByRole("button", { name: "Next match" }).click();
  await count.getByText("1 of 5", { exact: true }).waitFor();
  await settled(page);
  const scan = await new AxeBuilder({ page })
    .include("[data-testid=find-bar]")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(scan.violations, [], `${theme} find bar accessibility`);
  await page.screenshot({ path: resolve(out, `find-in-chat-${theme}.png`) });
  await field.fill("no such words");
  await count.getByText("No results", { exact: true }).waitFor();
  assert.ok(await bar.getByRole("button", { name: "Next match" }).isDisabled());
  assert.deepEqual(await highlights(), [0, 0]);
  // Ctrl+F again keeps the bar and selects the query; Esc closes it and its highlights.
  await page.keyboard.press("Control+f");
  assert.equal(
    await field.evaluate((node) => node.selectionEnd - node.selectionStart),
    "no such words".length,
  );
  await field.fill("chat");
  await count.getByText("1 of 5", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await bar.waitFor({ state: "detached" });
  assert.deepEqual(await highlights(), [0, 0]);
  // What the reader marks themselves, deep in an answer.
  await page.evaluate(() => {
    const words = document.querySelector(".answer p");
    getSelection().selectAllChildren(words);
  });
  await settled(page);
  assert.ok(await drawnOn("--g-selection", "chosen", 25), `${theme}: words that are selected`);
  await page.evaluate(() => getSelection().removeAllRanges());
  // In a long history the match's row is not rendered until find brings it into view.
  await page.goto(`${url}/?preview=history`);
  await page.locator('[data-test-turn-id="history-499"]').first().waitFor();
  await page.keyboard.press("Control+f");
  await field.waitFor();
  // Turn 259 is loaded (the first page holds 250 to 499) but far above the rendered rows.
  assert.equal(await page.locator('[data-test-turn-id="history-259"]').count(), 0);
  await page.keyboard.type("review 260:");
  await count.getByText("1 of 1", { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const range = [...(CSS.highlights.get("chat-find-current") ?? [])][0];
    const view = document.querySelector("[data-testid=transcript]")?.getBoundingClientRect();
    if (!range || !view) return false;
    const box = range.getBoundingClientRect();
    return box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
  });
  /** The match find is at can be read: the part that holds its words is what lies there. */
  const read = async (what) => {
    const lies = () =>
      page.evaluate(() => {
        const range = [...(CSS.highlights.get("chat-find-current") ?? [])][0];
        if (!range) return false;
        const box = range.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const words = range.commonAncestorContainer;
        return !!at && (words.nodeType === Node.TEXT_NODE ? words.parentNode : words).contains(at);
      });
    for (let tries = 0; !(await lies()); tries++) {
      assert.ok(tries < 40, `find is at a match nobody can read ${what}`);
      await page.waitForTimeout(50);
    }
  };
  // Ten lines of a long prompt show. A match among them leaves it folded, one further down opens it.
  await page.goto(`${url}/?preview=long-prompt`);
  const prompt = page.locator(".chat-user");
  await page.getByRole("button", { name: "Show all", exact: true }).waitFor();
  await page.keyboard.press("Control+f");
  await field.fill("requirement");
  await count.getByText("1 of 30", { exact: true }).waitFor();
  await read("in the lines that show");
  assert.equal(
    await prompt.getAttribute("data-folded"),
    "true",
    "a match in view opens its prompt",
  );
  await page.keyboard.press("Shift+Enter");
  await count.getByText("30 of 30", { exact: true }).waitFor();
  await read("under a prompt's fold");
  assert.equal(await prompt.getAttribute("data-folded"), "false");
  // A code block goes to a match at the end of a line it cuts off, and to one in a line further down.
  await page.setViewportSize({ width: 700, height: 640 });
  await page.goto(`${url}/?preview=rich-answer`);
  await page.locator(".answer pre").first().waitFor();
  await page.addStyleTag({ content: ".chat-app .answer pre { max-height: 60px }" });
  await page.keyboard.press("Control+f");
  await field.fill("): void {");
  await count.getByText("1 of 1", { exact: true }).waitFor();
  await read("to the side of its code block");
  await field.fill("preventscroll");
  await count.getByText("1 of 1", { exact: true }).waitFor();
  await read("under what its code block shows");
  await page.setViewportSize({ width: 960, height: 640 });
}

/**
 * Find shows a match from the first frame it is asked for, and is done then: an answer that is still
 * being written brings nothing back that the reader has folded or scrolled away meanwhile.
 */
async function findInALiveChat(context, engine) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${url}/?preview=thinking`);
  await page.locator('[data-test-phase="live"]').waitFor();
  await page.evaluate(paints);
  await page.evaluate(async () => {
    const { ev } = await import("/src/lib/chat/testing.ts");
    window.say = (make) =>
      window.dispatchEvent(new CustomEvent("ghost-preview-events", { detail: make(ev) }));
  });
  // The end of a chat: a long prompt, which shows its first ten lines, and a short answer under it.
  await page.evaluate(() => {
    const line = (_, at) => `Requirement ${at + 1}: ${at === 14 ? "the needle" : "a line"}.`;
    window.say((ev) => [
      ev.turnEnded("next"),
      ev.turnStarted("asked"),
      ev.user("asked-user", Array.from({ length: 60 }, line).join("\n")),
      ev.message("asked-answer", "Done."),
      ev.messageDone("asked-answer"),
      ev.turnEnded("asked"),
    ]);
  });
  const prompt = page.locator(".chat-user").last();
  await prompt.getByRole("button", { name: "Show all", exact: true }).waitFor();
  await settled(page);
  await page.keyboard.press("Control+f");
  const field = page.getByTestId("find-bar").getByRole("textbox", { name: "Find in chat" });
  await field.waitFor();
  await page.evaluate(() => {
    const log = document.querySelector('[data-testid="transcript"]');
    const prompt = [...document.querySelectorAll(".chat-user")].at(-1);
    window.shown = [];
    const look = async () => {
      while (window.shown.length < 20) {
        await window.painted();
        if (prompt.dataset.folded === "true") continue;
        const view = log.getBoundingClientRect();
        const match = [...(CSS.highlights?.get("chat-find-current") ?? [])][0];
        const words = match?.getBoundingClientRect();
        window.shown.push(!!words && words.top >= view.top && words.bottom <= view.bottom);
      }
    };
    void look();
  });
  await field.fill("needle");
  await page.waitForFunction(() => window.shown.length === 20);
  assert.deepEqual(
    [...new Set(await page.evaluate(() => window.shown))],
    [true],
    `${engine}: a match under a fold at the chat's end is out of view for a frame`,
  );
  // The next answer comes a few words at a time.
  await page.evaluate(() => {
    const code = `const first = call(${"argument, ".repeat(40)}haystack, ${"argument, ".repeat(40)});`;
    window.say((ev) => [
      ev.turnStarted("written"),
      ev.user("written-user", "And the call?"),
      ev.message("written-answer", `Here it is:\n\n\`\`\`ts\n${code}\n\`\`\`\n\nIt goes on. `),
    ]);
    window.setInterval(() => window.say((ev) => [ev.message("written-answer", "And on. ")]), 50);
  });
  const stays = async (read, first, what) => {
    assert.deepEqual(await read(), first, `${engine}: ${what}`);
    await page.waitForTimeout(400);
    assert.deepEqual(await read(), first, `${engine}: ${what}, and an answer brought it back`);
  };
  const asked = page.locator(".chat-user").filter({ hasText: "the needle" });
  await asked.getByRole("button", { name: "Show less", exact: true }).click();
  await stays(() => asked.getAttribute("data-folded"), "true", "a prompt is folded again");
  await field.fill("haystack");
  const block = page.locator(".answer pre").last();
  await page.waitForFunction(() => [...document.querySelectorAll(".answer pre")].at(-1).scrollLeft);
  await block.evaluate((part) => {
    part.scrollLeft = 0;
  });
  await stays(() => block.evaluate((part) => part.scrollLeft), 0, "code is scrolled to its start");
  await page.close();
}

/**
 * WebKit before 17.2 (macOS 13, and 14 until December) draws no highlights: two sheets over the rows
 * are cut to the words' boxes there, and go where the words go. What hides the words hides them too.
 */
async function findWithoutHighlights(context, engine) {
  const page = await context.newPage();
  if (engine === "chromium") await withoutCache(page);
  await page.addInitScript(() => {
    delete window.Highlight;
    Object.defineProperty(CSS, "highlights", { value: undefined, configurable: true });
  });
  await page.goto(`${url}/?preview=settled`);
  await page.getByTestId("prompt-text").first().waitFor();
  const find = async (words, count) => {
    await page.keyboard.press("Control+f");
    await page.getByTestId("find-bar").getByRole("textbox", { name: "Find in chat" }).fill(words);
    await page.getByTestId("find-count").getByText(count, { exact: true }).waitFor();
  };
  await find("chat", "1 of 5");
  /** Where the shown match's sheet lies, where its word does, and how many boxes the others have. */
  const marks = () =>
    page.evaluate(() => {
      const [every, shown] = document.querySelectorAll(".chat-find-sheet");
      const words = document.querySelector("[data-testid=prompt-text]");
      const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.toLowerCase().indexOf("chat");
        if (at < 0) continue;
        range.setStart(node, at);
        range.setEnd(node, at + 4);
        break;
      }
      const box = (one) => {
        const { left, top, width, height } = one.getBoundingClientRect();
        return [left, top, width, height].map(Math.round);
      };
      return {
        shown: shown && box(shown),
        word: box(range),
        others: every?.style.clipPath.match(/M/g)?.length ?? 0,
      };
    });
  const lies = async (what) => {
    // The frame that draws them again comes after the one that moved the words.
    await page.waitForFunction(
      () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
    const { shown, word, others } = await marks();
    assert.deepEqual(shown, word, `${engine}: find's mark lies on its word ${what}`);
    assert.equal(others, 4, `${engine}: the other matches are marked ${what}`);
  };
  await lies("once it is found");
  await page.setViewportSize({ width: 1000, height: 700 });
  await lies("in a narrower window");
  await page.keyboard.press("Escape");
  await page.getByTestId("find-bar").waitFor({ state: "detached" });
  assert.equal(await page.locator(".chat-find-sheet").count(), 0);
  // A match far up in a long chat is brought into view, words and mark.
  await page.goto(`${url}/?preview=history`);
  await page.locator('[data-test-turn-id="history-499"]').first().waitFor();
  await find("review 260:", "1 of 1");
  await page.waitForFunction(() => {
    const box = document.querySelector(".chat-find-sheet[data-shown]")?.getBoundingClientRect();
    const view = document.querySelector("[data-testid=transcript]")?.getBoundingClientRect();
    return box && view && box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
  });
  /** Every sheet that is drawn, and what `room` shows of the first `word` in it, or null. */
  const seen = (selector, word) =>
    page.evaluate(
      async ([selector, word]) => {
        await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)));
        const room = [...document.querySelectorAll(selector)].find((part) =>
          part.textContent.includes(word),
        );
        const { left, top, right, bottom } = room.getBoundingClientRect();
        const walker = document.createTreeWalker(room, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.data.indexOf(word);
          if (at < 0) continue;
          range.setStart(node, at);
          range.setEnd(node, at + word.length);
          break;
        }
        const box = range.getBoundingClientRect();
        const cut = [
          Math.max(left, box.left),
          Math.max(top, box.top),
          Math.min(right, box.right),
          Math.min(bottom, box.bottom),
        ].map(Math.round);
        const sheets = [...document.querySelectorAll(".chat-find-sheet:not([hidden])")];
        return {
          room: [left, top, right, bottom].map(Math.round),
          word: cut[2] > cut[0] && cut[3] > cut[1] ? cut : null,
          drawn: sheets.map((one) => {
            const at = one.getBoundingClientRect();
            return [at.left, at.top, at.right, at.bottom].map(Math.round);
          }),
        };
      },
      [selector, word],
    );
  const within = ([left, top, right, bottom], room) =>
    left >= room[0] - 1 && top >= room[1] - 1 && right <= room[2] + 1 && bottom <= room[3] + 1;
  await page.goto(`${url}/?preview=long-prompt`);
  await page.getByRole("button", { name: "Show all", exact: true }).waitFor();
  await find("requirement", "1 of 30");
  const folded = await seen(".chat-user-text", "Requirement");
  assert.equal(folded.drawn.length, 2);
  for (const sheet of folded.drawn)
    assert.ok(within(sheet, folded.room), `${engine}: words under a prompt's fold are marked`);
  await page.setViewportSize({ width: 480, height: 640 });
  await page.goto(`${url}/?preview=rich-answer`);
  await page.locator(".answer pre").first().waitFor();
  await find("preventscroll", "1 of 1");
  const code = page.locator(".answer pre").first();
  /** Its diagrams come late and make room for themselves, which moves the words and then the marks. */
  const settles = () =>
    page.waitForFunction(async () => {
      const rows = document.querySelector(".chat-virtual-rows");
      const height = rows.scrollHeight;
      for (let frame = 0; frame < 20; frame++) await new Promise(requestAnimationFrame);
      const diagrams = [...document.querySelectorAll(".mermaid-block")];
      const come = (one) => one.querySelector(".mermaid-diagram svg, .mermaid-problem") !== null;
      return diagrams.every(come) && rows.scrollHeight === height;
    });
  const scrolls = async (when) => {
    await settles();
    for (const left of [0, 60, 120, 400]) {
      await code.evaluate((part, to) => {
        part.scrollLeft = to;
      }, left);
      const { word, drawn: marks } = await seen(".answer pre", "preventScroll");
      assert.deepEqual(marks, word ? [word] : [], `${engine}: a mark stays as its code ${when}`);
    }
  };
  await scrolls("scrolls");
  // The words of an answer that is written can come with every frame: the marks are drawn all the
  // same (GitHub's Mac, 26 December 2026: each change put the frame that draws them off again).
  await page
    .locator(".answer")
    .first()
    .evaluate((answer) => {
      const words = answer.appendChild(document.createElement("p"));
      const more = (now) => {
        words.textContent = `${Math.round(now)} ms`;
        requestAnimationFrame(more);
      };
      requestAnimationFrame(more);
    });
  await scrolls("scrolls while words come in");
  await page.close();
}

/**
 * File names an agent wrote open in the person's editor, at their line (missing features D):
 * inline code, prose and Markdown links in the answer, the changed-files card, a tool's location
 * and a diff's Open. The fixture records each open in `window.fileOpens` instead of starting one.
 */
async function fileLinks(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(`${url}/?preview=file-links`);
  const answer = page.locator("[data-answer]").filter({ hasText: "The jump came from" });
  await answer.waitFor();
  const links = answer.getByTestId("file-link");
  await links.first().waitFor();
  assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((node) => node.dataset.file)), [
    "src/components/Sidebar.tsx",
    "src/styles.css",
    "src/components/ChatView.tsx",
    "src/components/Sidebar.tsx",
    "src/removed.ts",
  ]);
  // Names that are not the chat's files stay as written.
  for (const text of ["console.log", "src/missing.ts"])
    assert.equal(await answer.locator("code", { hasText: text }).count(), 1, text);
  assert.equal(await answer.getByRole("button", { name: /1\.2\.3/ }).count(), 0);
  const opens = () => page.evaluate(() => window.fileOpens ?? []);
  const note = page.getByTestId("file-note");
  // What it says floats over the chat: the message box and the words above it stay where they are.
  const places = async () => [
    await answer.boundingBox(),
    await page.locator(".chat-composer").boundingBox(),
  ];
  await links.nth(0).hover();
  const before = await places();
  await links.nth(0).click();
  await note.getByText("Opened src/components/Sidebar.tsx in Cursor.", { exact: true }).waitFor();
  assert.deepEqual(await places(), before, "the note about a file moved the chat");
  assert.equal(
    await links.nth(0).getAttribute("title"),
    "Open src/components/Sidebar.tsx, line 18, in Cursor",
  );
  // The keyboard reaches them as buttons.
  await links.nth(1).focus();
  await page.keyboard.press("Enter");
  await links.nth(2).click();
  await links.nth(3).click();
  assert.deepEqual((await opens()).slice(0, 4), [
    { reference: "src/components/Sidebar.tsx", line: 18, column: null },
    { reference: "src/styles.css", line: 4, column: null },
    { reference: "src/components/ChatView.tsx", line: 120, column: null },
    { reference: "src/components/Sidebar.tsx", line: null, column: null },
  ]);
  // A file gone since the check says so, as an alert.
  await links.nth(4).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "This file is not in the chat's folder." })
    .waitFor();
  // The changed-files card names the file the turn edited, and its step's diff opens it at the
  // line the agent named: the file shows once, in the diff's head, never again above it.
  const card = page.getByTestId("changed-files").last();
  await card.getByTestId("file-link").click();
  // Open only the final turn's single edit. Expanding unrelated work at the same
  // time can move the target outside the virtual list before its diff mounts.
  const work = page.getByTestId("worked-for").last();
  if ((await work.getAttribute("aria-expanded")) === "false") await work.click();
  const edit = page.getByTestId("tool-group").filter({ hasText: "src/styles.css" });
  if ((await edit.getAttribute("aria-expanded")) === "false") await edit.click();
  const location = page
    .locator(".chat-tool")
    .getByRole("button", { name: "Open src/styles.css, line 4, in Cursor", exact: true });
  try {
    await location.waitFor({ timeout: 10000 });
  } catch (failure) {
    const engine = page.context().browser()?.browserType().name() ?? "browser";
    await page.screenshot({ path: resolve(out, `${engine}-file-links-failure-${theme}.png`) });
    throw failure;
  }
  assert.equal(
    await page.locator(".chat-tool").getByTestId("tool-locations").count(),
    0,
    "the edited file was listed again above its diff",
  );
  await location.click();
  assert.deepEqual((await opens()).slice(5), [
    { reference: "src/styles.css", line: null, column: null },
    { reference: "src/styles.css", line: 4, column: null },
  ]);
  // In Changes the line numbers are the file's own, so Open goes to the first change.
  await card.getByRole("button", { name: "Review", exact: true }).click();
  await page.locator(".changes-file-list button", { hasText: "src/styles.css" }).click();
  await page
    .locator(".changes-panel")
    .getByRole("region", { name: "Line changes for src/styles.css" })
    .waitFor();
  await page
    .locator(".changes-panel")
    .getByRole("button", { name: "Open src/styles.css, line 2, in Cursor", exact: true })
    .click();
  assert.deepEqual((await opens()).at(-1), { reference: "src/styles.css", line: 2, column: null });
  await settled(page);
  const scan = await new AxeBuilder({ page })
    .include("[data-testid=transcript]")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(scan.violations, [], `${theme} file links accessibility`);
  await page.screenshot({ path: resolve(out, `file-links-${theme}.png`) });

  // Many changed files keep one row: whole names that fit, the rest as "N more", Review beside.
  await page.goto(`${url}/?preview=file-links&changed=7`);
  const many = page.getByTestId("changed-files").last();
  await many.waitFor();
  await many.scrollIntoViewIfNeeded();
  const row = await many.evaluate((node) => {
    const top = (selector) => node.querySelector(selector).getBoundingClientRect().top;
    const shown = [...node.querySelectorAll("li:not([hidden])")];
    return {
      sameRow: Math.abs(top(".chat-changed-review") - top(".chat-changed-count")) < 8,
      inside:
        node.getBoundingClientRect().right <=
        node.parentElement.getBoundingClientRect().right + 0.5,
      cut: shown
        .filter((li) => li.dataset.name !== undefined)
        .some((li) => li.scrollWidth > li.clientWidth + 1),
      more: node.querySelector("li[data-more]:not([hidden])")?.textContent ?? null,
      names: shown.filter((li) => li.dataset.name !== undefined).length,
    };
  });
  assert.equal(row.sameRow, true, `${theme}: Review shares the changed-files row`);
  assert.equal(row.inside, true, `${theme}: the changed-files card stays in its column`);
  assert.equal(row.cut, false, `${theme}: changed file names show whole`);
  assert.equal(row.more, `${7 - row.names} more`);
}

async function richAnswer(page, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  // Under the app's own policy (tauri.conf.json), which forbids eval: the dev server applies none,
  // so the page carries it. Inline scripts stay allowed only so Vite's dev page can start.
  const policy =
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws:; object-src 'none'; base-uri 'none'";
  const route = "**/?preview=rich-answer*";
  await page.route(route, async (request) => {
    const response = await request.fetch();
    const body = (await response.text()).replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`,
    );
    await request.fulfill({ response, body });
  });
  let layoutComes;
  const layout = new Promise((come) => {
    layoutComes = come;
  });
  const layoutFile = /\/dagre-/;
  await page.route(layoutFile, async (file) => {
    await layout;
    await file.continue();
  });
  await page.goto(`${url}/?preview=rich-answer`);
  await page.evaluate(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`),
    );
  });
  const ts = page.locator("code.hljs").filter({ hasText: "export function reveal" });
  await ts.waitFor();
  assert.ok((await ts.locator(".hljs-keyword").count()) >= 3, "TypeScript keywords are coloured");
  assert.equal(await ts.locator(".hljs-string").first().textContent(), '"row is not in the list"');
  await page.locator(".math-block .katex-display").waitFor();
  assert.ok((await page.locator(".math-inline .katex").count()) >= 3, "inline math is set");
  // Mermaid draws in a box at the end of the page and waits for its layout there. The page is no
  // higher than the window by it: what came into view then pushed the whole window up.
  await page.locator('body > [id^="daura-diagram-"]').first().waitFor({ state: "attached" });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
    0,
    "the page is higher than the window while a diagram is drawn",
  );
  layoutComes();
  const diagram = page.locator(".mermaid-block").filter({ hasText: "Reveal row" });
  await diagram.locator(".mermaid-diagram svg").waitFor();
  assert.match(await diagram.locator(".mermaid-diagram svg").textContent(), /Reveal row/);
  // One of its boxes has a link, which goes nowhere here: the box is drawn like the others.
  assert.equal(await diagram.locator("script, foreignObject, .mermaid-diagram a").count(), 0);
  // WebKit 16 rounds a box by its own attributes only.
  assert.deepEqual(
    await diagram
      .locator(".node rect")
      .evaluateAll((all) => [...new Set(all.map((box) => box.getAttribute("rx")))]),
    ["10px"],
  );
  await diagram.getByRole("button", { name: "Code", exact: true }).click();
  assert.match(await diagram.locator("pre code").textContent(), /flowchart LR/);
  await diagram.getByRole("button", { name: "Diagram", exact: true }).click();
  await diagram.locator(".mermaid-diagram svg").waitFor();
  // A journey writes its words as HTML unless it is told otherwise, and draws none of them then.
  const journey = page.locator(".mermaid-block").filter({ hasText: "Opening a chat" });
  await journey.locator(".mermaid-diagram svg").waitFor();
  const words = await journey
    .locator(".mermaid-diagram svg text")
    .evaluateAll((all) =>
      all.filter((text) => text.getBoundingClientRect().width > 0).map((text) => text.textContent),
    );
  for (const step of ["Look", "Find the chat", "Click it", "Read", "See the last answer"])
    assert.ok(words.includes(step), `a journey shows "${step}": ${words.join(", ")}`);
  // A diagram asking for ELK, which Ghost leaves out, shows its code and says why.
  const elk = page.locator(".mermaid-block").filter({ hasText: "layout: elk" });
  await elk.locator(".mermaid-problem").filter({ hasText: "ELK layout" }).waitFor();
  assert.equal(await elk.locator(".mermaid-diagram svg").count(), 0);
  assert.deepEqual(
    (await page.evaluate(() => window.__cspViolations)).filter((v) => !v.startsWith("connect-src")),
    [],
  );
  await page.unroute(route);
  await page.unroute(layoutFile);
  await settled(page);
  assert.deepEqual(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze()
    ).violations.map((violation) => violation.id),
    [],
    `rich answer, ${theme}`,
  );
}
/**
 * Reasoning as it streams (owner, 19 November 2026: make "it thinking, tool calling, etc."
 * sexier; 23 November 2026: the rows of reasoning between calls were clutter): its newest words
 * run under the working line's verb, with no row of its own, and once done it joins the calls
 * after it. A running call's words carry the sheen. Reduced motion stills both.
 */
async function liveReasoning(page) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${url}/?preview=streaming`);
  // Read in the frame the words arrive: the reasoning is done about half a second later, sooner
  // than a slow runner's round trips (macOS WebKit, 6 December 2026).
  const live = await (
    await page.waitForFunction(() => {
      const words = document.querySelector('[data-testid="working-reasoning"]');
      if (!words?.textContent?.includes("Checking how the composer")) return null;
      const lines = document.querySelectorAll('[data-testid="working-line"]');
      return {
        lines: lines.length,
        hidden: lines[0]?.getAttribute("data-hidden") ?? null,
        rows: document.querySelectorAll('[data-test-kind="thought"]').length,
      };
    })
  ).jsonValue();
  // One live indicator: the working line, carrying the reasoning; no row of reasoning.
  assert.equal(live.lines, 1);
  assert.equal(live.hidden, null, "reasoning hid the working line");
  assert.equal(live.rows, 0, "reasoning took a row");
  // Done, it leaves the line and joins the calls after it.
  await page.getByTestId("working-reasoning").waitFor({ state: "detached" });
  assert.equal(
    await page.locator('[data-test-kind="thought"]').count(),
    0,
    "done reasoning took a row",
  );
  // A running call's words carry the sheen until it completes.
  await page
    .locator(".chat-tool-label[data-sheen], .chat-tool-group-summary[data-sheen]")
    .first()
    .waitFor();
  // Reduced motion: the words hold still in their own colours. A page of its own, so nothing the
  // live turn above left running carries over.
  const quiet = await page.context().newPage();
  await quiet.emulateMedia({ reducedMotion: "reduce" });
  await quiet.goto(`${url}/?preview=streaming`);
  // Read in the frame the words arrive, as above.
  const held = await (
    await quiet.waitForFunction(() => {
      const words = document.querySelector('[data-testid="working-reasoning"]');
      if (!words?.textContent?.includes("Checking how the composer")) return null;
      return {
        still:
          document.querySelector('[data-testid="working-line"]')?.getAttribute("data-still") ??
          null,
        sheens: document.querySelectorAll(".chat-working-sheen").length,
        moving:
          words.getAnimations().filter((animation) => animation.playState === "running").length +
          (getComputedStyle(words).color === "rgba(0, 0, 0, 0)" ? 1 : 0),
      };
    })
  ).jsonValue();
  assert.notEqual(held.still, null);
  assert.equal(held.sheens, 0);
  assert.equal(held.moving, 0, "reduced motion: the reasoning moves or vanishes");
  await quiet.close();
}

/**
 * Plan and build, each chat's own (owner, 19 November 2026: models by role are "a chat by chat
 * thing not a settings thing"): nothing is chosen at first; Plan with applies when Plan turns on;
 * Build with takes an agent, then its model and thinking level, and takes an accepted plan.
 */
async function planAndBuild(page) {
  // The default names the current model. A pinned, older release has its own button and id.
  await page.goto(`${url}/?preview=settled&agents=lineup&model=default`);
  const chooser = page.locator(".chat-model-popover").first();
  await chooser.getByTestId("picker-current-model").filter({ hasText: "Opus 5.6" }).waitFor();
  await chooser.locator(":scope > summary").click();
  const opus = chooser.locator('[data-picker-value="opus"]');
  assert.match(await opus.textContent(), /^Opus 5\.6/);
  await chooser.getByTestId("picker-more-models").click();
  // The wash of what is chosen slides over the models between, and a press there meanwhile is
  // theirs: one pressed right after another was not taken.
  const slid = await chooser.evaluate(async (menu) => {
    const list = menu.querySelector(".chat-model-scroll").getBoundingClientRect();
    const rows = [...menu.querySelectorAll("button[data-picker-value]")];
    const next = rows.find((row) => row.dataset.pickerValue === "claude-opus-5-5");
    next.click();
    const taken = new Set();
    let frames = 0;
    for (let frame = 0; frame < 30; frame++) {
      await new Promise(requestAnimationFrame);
      if (next.getAnimations({ subtree: true }).some((animation) => animation.id === "glide"))
        frames++;
      for (const row of rows) {
        const box = row.getBoundingClientRect();
        const middle = box.top + box.height / 2;
        if (middle < list.top || middle > list.bottom) continue;
        const pressed = document
          .elementFromPoint(box.left + box.width / 2, middle)
          ?.closest("button");
        if (pressed !== row) taken.add(row.dataset.pickerValue);
      }
    }
    return { frames, taken: [...taken] };
  });
  assert.ok(slid.frames > 0, "the wash of the chosen model does not slide");
  assert.deepEqual(slid.taken, [], "the sliding wash took the presses of these models");
  await chooser.getByTestId("picker-current-model").filter({ hasText: "Opus 5.5" }).waitFor();
  await opus.click();
  await chooser.getByTestId("picker-current-model").filter({ hasText: "Opus 5.6" }).waitFor();
  await page.goto(`${url}/?preview=settled&agents=lineup&agent-updated`);
  const updated = page.locator(".chat-model-popover").first();
  await updated.locator(":scope > summary").click();
  assert.match(await updated.getByTestId("picker-note").textContent(), /Open a new chat/);
  await updated.getByTestId("chat-picker-roles").waitFor();
  const pill = () => page.getByTestId("picker-current-model").first().textContent();
  await page.goto(`${url}/?preview=settled&agents=lineup`);
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="picker-current-model"]')?.textContent === "Sonnet 5.6",
  );
  const menu = page.locator(".chat-model-popover").first();
  await menu.locator(":scope > summary").click();
  const part = page.getByTestId("chat-picker-roles");
  const summary = part.getByTestId("chat-picker-roles-summary");
  assert.equal(await summary.textContent(), "Same model throughout");
  await part.locator(":scope > summary").click();
  // Plan with is one of the chat's own agent's models; its thinking waits for a model.
  assert.equal(await page.getByLabel("Plan with: agent").count(), 0);
  assert.equal(await page.getByLabel("Plan with: thinking").count(), 0);
  await choose(page.getByLabel("Plan with: model"), "fable");
  await choose(page.getByLabel("Plan with: thinking"), "high");
  await part.getByText("Plan: Fable 5.2 · High").waitFor();
  // Build with: no model until an agent is chosen; another model clears the thinking level.
  assert.equal(await page.getByLabel("Build with: model").count(), 0);
  await choose(page.getByLabel("Build with: agent"), "codex");
  await choose(page.getByLabel("Build with: model"), "gpt-5.5-mini");
  await choose(page.getByLabel("Build with: thinking"), "max");
  await choose(page.getByLabel("Build with: model"), "gpt-5.5-codex");
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="chat-picker-roles-summary"]')?.textContent ===
      "Plan: Fable 5.2 · High, Build: Codex · GPT-5.5 Codex",
  );
  // Choosing what is set already changes nothing in the chat itself: it is still on Sonnet.
  assert.equal(await pill(), "Sonnet 5.6");
  await page.keyboard.press("Escape");
  // Turning Plan on puts the chat on its Plan with.
  await page.locator(".chat-workflow-popover > summary").first().click();
  await page
    .locator(".chat-workflow-popover")
    .first()
    .getByRole("button", { name: /^Plan/ })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="picker-current-model"]')?.textContent === "Fable 5.2",
  );
  // The chat's model again clears Plan with; Build with stays.
  await menu.locator(":scope > summary").click();
  if (!(await part.evaluate((element) => element.open)))
    await part.locator(":scope > summary").click();
  await choose(page.getByLabel("Plan with: model"), "");
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="chat-picker-roles-summary"]')?.textContent ===
      "Build: Codex · GPT-5.5 Codex",
  );
  assert.equal(await page.getByLabel("Plan with: thinking").count(), 0);
  await page.keyboard.press("Escape");
  // A plan accepted with Build with on the chat's own agent switches its model and accepts it.
  await page.goto(`${url}/?preview=plan&roles=1`);
  const plan = page.locator('[data-kind="plan-approval"]').first();
  await plan
    .getByRole("button", { name: "Accept and build with Claude Code · Opus 5.6 · Medium" })
    .click();
  await page.getByText("Plan accepted.").first().waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="picker-current-model"]')?.textContent === "Opus 5.6",
  );
}

/**
 * The sidebar with every state a chat shows (`&sidebar=busy`): each row says how it stands, and
 * folded to its rail the sidebar keeps the chats that ask for something as marks, in their order,
 * each named and tipped, the open chat last; a short window shows whole rows only.
 */
async function sidebarRail(page, engine, theme) {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${url}/?preview=settled&sidebar=busy`);
  const rows = page.getByTestId("chat-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 9, "workers stay inside the coordinator");
  assert.equal(await rows.filter({ hasText: "Write the download page copy" }).count(), 0);
  const row = (title) => rows.filter({ hasText: title });
  assert.equal(await row("Fix the flaky sign-in test").getAttribute("data-test-attention"), "true");
  assert.equal(await row("Upgrade the build to Vite 7").locator(".g-loader").count(), 1);
  for (const title of ["Try the new agent", "Profile the relay's memory"])
    assert.equal(
      await row(title).locator('.g-status-dot[data-tone="red"]').count(),
      1,
      `${title} shows no red dot`,
    );
  assert.equal(await page.locator(".chat-rail").count(), 0, "a rail while the sidebar is open");

  // Only the chat being inspected reveals its agent. Its title stays on the same line.
  await page.mouse.move(650, 300);
  const agents = page.locator(".chat-row-mark:visible");
  const busy = row("Upgrade the build to Vite 7");
  assert.match(await busy.getAttribute("aria-description"), /Claude Code/);
  assert.equal(await agents.count(), 0);
  const titleLeft = () =>
    busy.getByTestId("chat-row-title").evaluate((node) => node.getBoundingClientRect().left);
  const left = await titleLeft();
  await busy.hover();
  await busy.locator(".chat-row-mark").waitFor();
  assert.equal(await agents.count(), 1);
  assert.equal(await titleLeft(), left);
  await page.mouse.move(650, 300);
  await busy.locator(".chat-row-mark").waitFor({ state: "hidden" });
  await page.keyboard.press("Tab");
  await busy.focus();
  assert.ok(await busy.locator(".chat-row-mark").isVisible());
  assert.equal(await titleLeft(), left);

  const timed = await row("Move every setting to one page").getAttribute("aria-description");
  const resumes = timed.match(/Codex · (Goes on (?:tomorrow )?at .+)/)?.[1];
  assert.ok(resumes, timed);
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  const rail = page.getByRole("list", { name: "Chats at work" });
  await rail.waitFor();
  const marks = rail.getByTestId("rail-chat");
  assert.deepEqual(
    await marks.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))),
    [
      "Fix the flaky sign-in test, Codex, waiting for your answer",
      "Upgrade the build to Vite 7, Claude Code, working",
      "Ship the release notes, Claude Code, working",
      `Move every setting to one page, Codex, ${resumes.toLowerCase()}`,
      "Try the new agent, Pi, couldn't start",
      "Profile the relay's memory, Hermes, folder missing",
      "Make the sidebar easier to scan, Claude Code, ready",
    ],
    "the rail keeps what asks for something, in order, and the open chat last",
  );
  assert.equal(await marks.last().getAttribute("aria-current"), "true");
  assert.equal(await page.getByTestId("chat-row").first().isVisible(), false, "rows in the rail");
  // One column: the button that opens the sidebar again stood 8px beside it.
  const middle = (part) =>
    part.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return (box.left + box.right) / 2;
    });
  assert.equal(
    await middle(page.getByRole("button", { name: "Expand sidebar", exact: true })),
    await middle(marks.first()),
    "the rail's button stands beside its column",
  );
  assert.equal(
    await middle(page.locator(".chat-sidebar-footer-logo")),
    await middle(marks.first()),
    "the ghost stands beside the rail's column",
  );
  // Its tip is the title, out over the pane: nothing in the rail clips it.
  const tip = (mark) =>
    mark.evaluate((node) => {
      const after = getComputedStyle(node, "::after");
      return { content: after.content, opacity: after.opacity };
    });
  await marks.first().hover();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector("[data-testid=rail-chat]"), "::after").opacity ===
      "1",
  );
  assert.equal((await tip(marks.first())).content, '"Fix the flaky sign-in test"');
  assert.equal(
    await rail.evaluate((node) => getComputedStyle(node).overflowX),
    "visible",
    "the rail clips its tips",
  );
  // The keyboard brings a tip out as the hand does. WebKit on macOS tabs between text fields only,
  // as Safari does by default; Option+Tab reaches buttons.
  await page.mouse.move(900, 450);
  await marks.first().focus();
  await page.keyboard.press(
    engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab",
  );
  await page.waitForFunction(() => {
    const node = document.querySelectorAll("[data-testid=rail-chat]")[1];
    return document.activeElement === node && getComputedStyle(node, "::after").opacity === "1";
  });
  await settled(page);
  const scan = await new AxeBuilder({ page })
    .include(".chat-sidebar")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(scan.violations, [], "the rail's accessibility");
  await page
    .locator(".chat-sidebar")
    .screenshot({ path: resolve(out, `${engine}-${theme}-rail.png`) });
  // A press opens the chat; the one before leaves the rail, as it asks for nothing.
  await rail.getByRole("button", { name: /^Try the new agent/ }).click();
  await page.waitForFunction(() =>
    document
      .querySelector("[data-testid=rail-chat][aria-current=true]")
      ?.getAttribute("aria-label")
      ?.startsWith("Try the new agent"),
  );
  assert.equal(await marks.count(), 6, "the chat left open stays in the rail");
  // A short window shows as many rows as fit whole, and none over the foot. On a Mac, which
  // Playwright's WebKit says it is, the column has the sidebar's button in it as well.
  await page.setViewportSize({ width: 960, height: 400 });
  await page.waitForFunction(() => {
    const items = [...document.querySelectorAll(".chat-rail > li")];
    const [first, second] = items.map((item) => item.getBoundingClientRect());
    const step = second.top - first.top;
    const foot = document.querySelector(".chat-sidebar-footer").getBoundingClientRect().top;
    const room = Math.floor((foot - first.top + step - first.height) / step);
    const shown = items.filter((item) => item.checkVisibility({ visibilityProperty: true }));
    return room > 1 && room < items.length && shown.length === room;
  });
  const fits = await page.evaluate(() => {
    const shown = [...document.querySelectorAll(".chat-rail > li")].filter((item) =>
      item.checkVisibility({ visibilityProperty: true }),
    );
    return (
      shown.at(-1).getBoundingClientRect().bottom <=
      document.querySelector(".chat-sidebar-footer").getBoundingClientRect().top
    );
  });
  assert.ok(fits, "a rail row runs over the foot");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
  await rail.waitFor({ state: "detached" });
  await rows.first().waitFor();
}

// Chromium strands a load when one tab opens this many pages this fast: the modules it kept from
// the pages before stop arriving, though the server sent every byte (a NetLog showed it). Either
// `load` never comes, or it comes and the preview is never drawn. Six tabs of six failed at their
// 42nd to 44th page (22 December 2026); with the cache off none did in 850, for a quarter of a
// second more a page.
async function withoutCache(page) {
  const session = await page.context().newCDPSession(page);
  // Ignored until the session watches the network.
  await session.send("Network.enable");
  await session.send("Network.setCacheDisabled", { cacheDisabled: true });
}

// Before that was known, a navigation that timed out was tried once more. It still is, and the
// check says so. A page that cannot load twice fails.
const navigatesTwice = new WeakSet();
function retryStrandedNavigation(page) {
  if (navigatesTwice.has(page)) return;
  navigatesTwice.add(page);
  const navigate = page.goto.bind(page);
  page.goto = async (target, options) => {
    try {
      return await navigate(target, options);
    } catch (error) {
      if (error?.name !== "TimeoutError") throw error;
      console.log(`${target} did not load in time; navigating to it once more`);
      return navigate(target, options);
    }
  };
}

/**
 * The animation frames a page asks for in a quarter of a second once it has come to rest, `most` of
 * them allowed. An animation draws every frame, about fifteen, and never rests. What was just opened
 * or closed settles first: on a Mac a list that was moved asks for its place for up to half a second
 * (lib/askAgain.ts).
 */
async function framesAtRest(page, most = 0) {
  let frames = 0;
  for (let look = 0; look < 6; look += 1) {
    await page.evaluate(() => {
      window.__chatFrames = 0;
    });
    await page.waitForTimeout(250);
    frames = await page.evaluate(() => window.__chatFrames);
    if (frames <= most) break;
  }
  return frames;
}

/** A profile whose pages count their frames and copy into a clipboard of their own. */
async function profile(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // The first page from a new server compiles the app, which took a slow Mac over half a minute.
  context.setDefaultNavigationTimeout(60000);
  context.on("page", retryStrandedNavigation);
  await context.addInitScript(() => {
    window.__chatFrames = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          if (window.__clipboardFail) throw new Error("Synthetic clipboard denial");
          window.__copiedText = text;
        },
      },
    });
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      request((time) => {
        window.__chatFrames++;
        callback(time);
      });
  });
  return context;
}

async function inspect(engine, launcher) {
  const browser = await launcher.launch({ headless: true });
  const errors = [];
  const results = [];
  try {
    const context = await profile(browser);
    const page = await context.newPage();
    if (engine === "chromium") await withoutCache(page);
    retryStrandedNavigation(page);
    uncaught(page, errors);
    if (runs("1")) {
      await chatsTakeTurns(context, engine);
      await headerIsWhole(context, engine);
      await headerHasRoom(context, engine);
      await keysGoAhead(browser, engine);
      await wordsWaitForTheirChat(context, engine);
      await longChatOpens(context, engine);
      await longChatMoves(context, engine);
      await pressedLineStays(context, engine);
      await chatInView(context, engine);
      await ringIsWhole(context, engine);
      await readerGoesFirst(context, engine);
      await findWithoutHighlights(context, engine);
      await findInALiveChat(context, engine);
      await rowsMakeRoom(page);
      assert.deepEqual(errors, [], "browser errors");
      console.log(`${engine}: chats open, take turns, move and find`);
    }
    if (runs("3")) {
      for (const theme of ["light", "dark"]) await workingLifecycle(page, engine, theme);
      for (const theme of ["light", "dark"]) await toolDetails(page, theme);
      for (const theme of ["light", "dark"]) await richAnswer(page, theme);
      for (const theme of ["light", "dark"]) await nativeRewind(page, theme);
      for (const theme of ["light", "dark"]) await reviewComments(page, theme);
      for (const theme of ["light", "dark"]) await hunkRevert(page, theme);
      for (const theme of ["light", "dark"]) await findInChat(page, theme);
      for (const theme of ["light", "dark"]) await fileLinks(page, theme);
      for (const theme of ["light", "dark"]) await sidebarRail(page, engine, theme);
      assert.deepEqual(errors, [], "browser errors");
      console.log(
        `${engine}: a turn's working line, tool details, rich answers, rewind, comments, reverts, Find's marks, links and the sidebar's rail passed`,
      );
    }
    for (const theme of runs("2") ? ["light", "dark"] : []) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      for (const mode of [
        "new",
        "settled",
        "thinking",
        "permission",
        "plan",
        "error",
        // A chat that could not be opened, and one whose saved draft could not.
        "refused",
        "settled&unread",
        "diff",
        "recorded-thinking",
        "recorded-tools",
        // Background tasks: the strip's pills, then (below) the task panel; and the overflow.
        "tasks",
        "tasks-many",
        ...QUEUE_CASES.map((queue) => queue.mode),
      ]) {
        await page.goto(`${url}/?preview=${mode}`);
        await page
          .locator(
            { new: '[data-testid="new-chat"]', refused: '[data-test-phase="failed"]' }[mode] ??
              '[data-test-phase="live"]',
          )
          .waitFor();
        await page.evaluate(() => document.fonts.ready);
        if (mode === "diff") {
          await openWork(page);
          await page.getByTestId("tool-group").click();
        }
        // Finish finite control transitions before testing text contrast or taking screenshots.
        await page.waitForTimeout(300);
        assert.equal(
          await page.locator("canvas").count(),
          0,
          `${engine}/${theme}/${mode}: GPU canvas`,
        );
        assert.equal(
          await page.evaluate(() => document.body.scrollWidth > innerWidth),
          false,
          `${mode}: horizontal page overflow`,
        );
        assert.equal(
          await page.locator("html").getAttribute("data-theme"),
          theme,
          "system appearance must reach the chat and its portals",
        );
        await settled(page);
        const scan = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();
        const violations = scan.violations.map((violation) => ({
          rule: violation.id,
          nodes: violation.nodes.map((node) => ({
            target: node.target,
            reason: node.failureSummary,
          })),
        }));
        results.push({ theme, mode, violations });
        await page.screenshot({ path: resolve(out, `${engine}-${theme}-${mode}.png`) });
        if (mode === "recorded-thinking") {
          // Claude kept this reasoning to itself and took under a second: no row.
          assert.equal(await page.locator('[data-test-kind="thought"]').count(), 0);
          assert.doesNotMatch(
            (await page.getByTestId("transcript").textContent()) ?? "",
            /Thought for|did not share its reasoning/,
          );
        }
        if (mode === "tasks") {
          // Three pills; the first opens its panel, which takes the focus and passes axe.
          assert.equal(await page.getByTestId("task-pill").count(), 3, "tasks: pills");
          const pill = page.getByTestId("task-pill").nth(1);
          await pill.click();
          const panel = page.getByTestId("task-panel");
          await panel.waitFor();
          assert.equal(
            await panel.getAttribute("data-test-task-id"),
            await pill.getAttribute("data-test-task-id"),
            "tasks: the pill opened another task",
          );
          assert.equal(await pill.getAttribute("aria-expanded"), "true");
          assert.ok((await panel.getByTestId("task-step").count()) > 0, "tasks: no steps");
          await panel.getByText("Prompt", { exact: true }).click();
          await page.waitForTimeout(200);
          const panelScan = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
            .analyze();
          results.push({
            theme,
            mode: "tasks#panel",
            violations: panelScan.violations.map((violation) => ({
              rule: violation.id,
              nodes: violation.nodes.map((node) => ({
                target: node.target,
                reason: node.failureSummary,
              })),
            })),
          });
          await page.screenshot({ path: resolve(out, `${engine}-${theme}-tasks-panel.png`) });
          // A child task opens in place; Back returns to its parent.
          await panel.getByRole("button", { name: /^Run the account tests/ }).click();
          await page.getByRole("button", { name: "Back to Map account switching code" }).click();
          await panel.getByRole("button", { name: "Close task" }).waitFor();
          await page.keyboard.press("Escape");
          assert.equal(await panel.count(), 0, "tasks: Escape did not close the panel");
          assert.equal(
            await pill.evaluate((node) => node === document.activeElement),
            true,
            "tasks: focus did not return to the pill",
          );
          // The call in the transcript that started a task opens it too.
          await openWork(page);
          await page.getByTestId("tool-group").last().click();
          await page.getByTestId("tool-open-task").first().click();
          await panel.waitFor();
          await page.keyboard.press("Escape");
        }
        if (mode === "tasks-many") {
          assert.equal(await page.getByTestId("task-pill").count(), 0);
          await page.locator('summary[aria-label="5 background tasks 2 running"]').click();
          await page.getByRole("button", { name: /^Map account switching code/ }).click();
          await page.getByTestId("task-panel").waitFor();
          await page.keyboard.press("Escape");
        }
        if (mode === "diff") {
          assert.equal(await page.locator(".chat-diff-table tbody tr").count(), 14);
          await page.getByRole("button", { name: "Show 26 more lines", exact: true }).click();
          assert.equal(await page.locator(".chat-diff-table tbody tr").count(), 40);
          await page.getByRole("button", { name: "Copy path", exact: true }).click();
          assert.equal(await page.evaluate(() => window.__copiedText), "src/settings.ts");
        }
        if (mode === "settled") {
          await page.getByRole("button", { name: "Copy code", exact: true }).click();
          assert.equal(
            await page.evaluate(() => window.__copiedText),
            await page.locator(".code-block code").textContent(),
            "copied code differs from its source",
          );
          await page.evaluate(() => {
            window.__clipboardFail = true;
          });
          await page.getByRole("button", { name: "Copy turn receipt", exact: true }).click();
          await page.getByRole("alert").filter({ hasText: "Could not copy." }).waitFor();
          await page.evaluate(() => {
            window.__clipboardFail = false;
          });
          await openWork(page);
          await page.getByTestId("tool-group").click();
          const tool = page.locator('[data-test-kind="tool"] details').first();
          assert.equal(await tool.getAttribute("open"), null);
          await tool.locator("summary").focus();
          await page.keyboard.press("Enter");
          assert.notEqual(
            await tool.getAttribute("open"),
            null,
            "keyboard disclosure did not open",
          );
          await page.getByTestId("composer-input").fill("A browser-only verification message");
          await page.getByTestId("composer-input").press("Enter");
          await page
            .getByText("This is a local UI preview. No prompt was sent to an agent.", {
              exact: true,
            })
            .waitFor();
          const rendered = await page.evaluate(async () => {
            const { readFullTranscript } = await import("/src/lib/smokePage.ts");
            return (await readFullTranscript()).map((turn) => ({
              prompt: turn.prompt,
              items: turn.items,
            }));
          });
          assert.deepEqual(
            rendered.map((turn) => turn.items),
            [["thought", "tool:read:completed", "tool:execute:completed", "message"], ["message"]],
            "native smoke reader lost virtual transcript pieces",
          );
          assert.equal(rendered[1].prompt, "A browser-only verification message");
        }
        // Reduced motion and settled views must consume no continuous animation frames.
        await page.waitForTimeout(100);
        // One frame is a single measurement (the virtual list reconciling after a running timer's
        // text changed width).
        const frames = await framesAtRest(page, 1);
        assert.ok(frames <= 1, `${mode}: ${frames} frames under reduced motion`);
      }
    }
    if (runs("2")) {
      assert.deepEqual(errors, [], "browser errors");
      await writeFile(
        resolve(out, `${engine}-accessibility.json`),
        `${JSON.stringify(results, null, 2)}\n`,
      );
      const failures = results.filter((result) => result.violations.length > 0);
      assert.deepEqual(failures, [], `${engine} accessibility violations`);
      console.log(`${engine}: ${results.length} accessibility scans passed`);
    }
    if (!runs("3")) return;

    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });

    // A short native-smoke history can release the sticky prompt at the bottom. Observe idle
    // frames too: reaching the end once must not leave an alternating header/scroll correction.
    await page.goto(`${url}/?preview=smoke-scroll&os=macos`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const boundary = await page.getByTestId("transcript").evaluate(async (node) => {
      const paint = () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
      node.scrollTop = 0;
      await paint();
      // Finished turns' work is folded under "Worked for": open it, then the calls inside.
      for (const work of node.querySelectorAll('[data-testid="worked-for"][aria-expanded="false"]'))
        work.click();
      await paint();
      for (const group of node.querySelectorAll('[data-testid="tool-group"]')) group.click();
      await paint();
      for (let step = 0; step < 2; step++) {
        node.scrollTop += node.clientHeight * 0.7;
        await paint();
      }
      // Expanded tool content can exceed two viewport steps with either theme's font metrics.
      node.scrollTop = node.scrollHeight;
      await paint();
      const frames = [];
      for (let frame = 0; frame < 60; frame++) {
        await new Promise(requestAnimationFrame);
        frames.push({
          top: node.scrollTop,
          height: node.clientHeight,
          total: node.scrollHeight,
          virtual: node.querySelector('[data-testid="virtual-transcript"]').style.height,
          prompt: document.querySelector('[data-testid="sticky-prompt"]')?.textContent ?? null,
        });
      }
      return frames;
    });
    await writeFile(resolve(out, `${engine}-smoke-scroll.json`), JSON.stringify(boundary, null, 2));
    const spread = (field) =>
      Math.max(...boundary.map((frame) => frame[field])) -
      Math.min(...boundary.map((frame) => frame[field]));
    assert.ok(spread("top") < 2, `${engine}: idle prompt boundary moved the scroll position`);
    assert.equal(
      spread("height"),
      0,
      `${engine}: idle sticky prompt kept reserving/releasing space`,
    );
    assert.ok(
      boundary.every((frame) => Math.abs(frame.total - frame.height - frame.top) < 2),
      `${engine}: prompt boundary did not remain at the bottom`,
    );
    const visited = await behindSettings(page);
    assert.deepEqual(visited.first, visited.left, `${engine}: back from Settings at the end`);
    assert.deepEqual(visited.later, visited.left, `${engine}: and it stays there`);
    const scrollSurface = page.getByTestId("transcript");
    await scrollSurface.hover();
    // WebKit on Linux animates a wheel's scroll, and the prompt returning as the end is left
    // moves the content under it, which ends that animation early: how far one notch gets
    // depends on the machine (41px and 102px were both measured). A hand gives another notch.
    let away = false;
    for (let notch = 0; notch < 4 && !away; notch++) {
      await page.mouse.wheel(0, -250);
      away = await page
        .waitForFunction(
          (bottom) => document.querySelector('[data-testid="transcript"]').scrollTop < bottom - 100,
          boundary[0].top,
          { timeout: 2_000 },
        )
        .then(
          () => true,
          () => false,
        );
    }
    assert.ok(away, `${engine}: the wheel did not scroll the transcript up from its end`);
    const boundaryPrompt = page.getByTestId("sticky-prompt");
    await boundaryPrompt.waitFor();
    assert.equal(
      await boundaryPrompt.getAttribute("title"),
      "Make the project list easier to scan, and keep the active chat visible.",
    );
    await boundaryPrompt.click();
    await boundaryPrompt.waitFor({ state: "detached" });
    await page.waitForFunction(() => {
      const prompt = document.querySelector('[data-test-turn-id="first"][data-part="0"]');
      const log = document.querySelector('[data-testid="transcript"]');
      return (
        prompt && Math.abs(prompt.getBoundingClientRect().top - log.getBoundingClientRect().top) < 3
      );
    });
    const amid = await behindSettings(page);
    assert.deepEqual(amid.first, amid.left, `${engine}: back from Settings while reading`);
    assert.deepEqual(amid.later, amid.left, `${engine}: and the reader stays there`);
    // The dismissed prompt's coordinates can become its header again during the scroll.
    // Keep this real wheel gesture over the stable middle of the transcript instead.
    await scrollSurface.hover();
    const returnPointer = await scrollSurface.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    // Further notches for the same reason as above: WebKit's animated scroll ends early when the
    // prompt's header changes on the way, so one notch may stop short of the end.
    const atEnd = (timeout) =>
      page.waitForFunction(
        () => {
          const node = document.querySelector('[data-testid="transcript"]');
          return Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) < 2;
        },
        undefined,
        { timeout },
      );
    try {
      let back = false;
      for (let notch = 0; notch < 5 && !back; notch++) {
        await page.mouse.wheel(0, 2000);
        back = await atEnd(2_000).then(
          () => true,
          () => false,
        );
      }
      if (!back) await atEnd(5_000);
    } catch (cause) {
      const geometry = await page.evaluate((pointer) => {
        const node = document.querySelector('[data-testid="transcript"]');
        const hit = document.elementFromPoint(pointer.x, pointer.y);
        return {
          scrollTop: node.scrollTop,
          clientHeight: node.clientHeight,
          scrollHeight: node.scrollHeight,
          pointer,
          hit: hit && {
            tag: hit.tagName,
            class: hit.getAttribute("class"),
            testId: hit.getAttribute("data-testid"),
            inTranscript: node.contains(hit),
          },
        };
      }, returnPointer);
      await writeFile(
        resolve(out, `${engine}-smoke-return-scroll.json`),
        JSON.stringify(geometry, null, 2),
      );
      throw new Error(
        `${engine}: return wheel did not reach the transcript bottom: ${JSON.stringify(geometry)}`,
        { cause },
      );
    }
    const complete = await page.evaluate(async () => {
      const { readFullTranscript } = await import("/src/lib/smokePage.ts");
      return (await readFullTranscript()).map((turn) => ({
        prompt: turn.prompt,
        items: turn.items,
      }));
    });
    assert.deepEqual(
      complete,
      [
        { prompt: "/echo Hello from the smoke run", items: ["message"] },
        {
          prompt: "Make the project list easier to scan, and keep the active chat visible.",
          items: ["thought", "tool:read:completed", "tool:execute:completed", "message"],
        },
        {
          prompt: "/permission auto",
          items: ["tool:execute:completed", "permission:auto:allow", "message"],
        },
        {
          prompt: "/permission allow",
          items: ["tool:execute:completed", "permission:user:allow", "message"],
        },
      ],
      `${engine}: native smoke reader lost short-history rows`,
    );
    // A slow machine draws the rows of a new place late: at eleven frames a second the native smoke
    // run once read past three turns. Hold React's own work back, and the reader still reads all.
    const late = await page.evaluate(async () => {
      const { readFullTranscript } = await import("/src/lib/smokePage.ts");
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (...message) {
        setTimeout(() => post.apply(this, message), 150);
      };
      try {
        return (await readFullTranscript()).map((turn) => ({
          prompt: turn.prompt,
          items: turn.items,
        }));
      } finally {
        MessagePort.prototype.postMessage = post;
      }
    });
    assert.deepEqual(late, complete, `${engine}: the smoke reader read past rows drawn late`);
    // A chat held at its end goes on there: twelve turns came while it was behind Settings, and the
    // first frame shows the last of them, whole and in their places. (The view's upper edge can lie
    // in the room between two rows: the first of them it shows then begins as far under it.)
    const { first: grown, later: held } = await behindSettings(page, "auracode-preview-more");
    assert.ok(
      grown.below === 0 && grown.last && grown.rows[0][1] <= 8,
      `${engine}: what came behind Settings is not all there: ${JSON.stringify(grown)}`,
    );
    assert.deepEqual([...new Set(grown.room)], [8], `${engine}: rows over one another`);
    assert.deepEqual(held.rows, grown.rows, `${engine}: the first frame is what stays`);
    // The list may go past rows of its own accord. Once it went from one end to the other, and the
    // reader goes back for what it has not seen.
    const prompts = await page.getByTestId("transcript").evaluate(async (node) => {
      const { readFullTranscript } = await import("/src/lib/smokePage.ts");
      const jump = () => {
        if (node.scrollTop < 400) return;
        node.removeEventListener("scroll", jump);
        node.scrollTop = node.scrollHeight;
      };
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
      node.scrollTop = 0;
      node.addEventListener("scroll", jump);
      return (await readFullTranscript()).map((turn) => turn.prompt);
    });
    assert.deepEqual(
      prompts,
      [
        ...complete.map((turn) => turn.prompt),
        ...Array.from({ length: 12 }, (_, turn) => `/echo more-${turn + 1}`),
      ],
      `${engine}: the smoke reader left out what the list went past`,
    );
    await page.getByTestId("composer-input").fill("Stay pinned after the prompt boundary");
    await page.getByTestId("composer-input").press("Enter");
    await page
      .getByText("This is a local UI preview. No prompt was sent to an agent.", { exact: true })
      .waitFor();
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="transcript"]');
      return Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) < 2;
    });

    // The queue says why the next message waits, with the one action that helps.
    for (const queue of QUEUE_CASES) {
      await page.goto(`${url}/?preview=${queue.mode}`);
      const reason = page.getByTestId("queue-reason");
      await reason.waitFor();
      await page.waitForFunction(
        (text) =>
          document.querySelector('[data-testid="queue-reason"]')?.textContent?.includes(text),
        queue.text,
      );
      assert.equal(
        await reason.getAttribute("data-test-reason"),
        queue.reason,
        `${engine}/${queue.mode}: the reason`,
      );
      assert.match(
        (await reason.textContent()) ?? "",
        / · 2 queued/,
        `${engine}/${queue.mode}: the count follows the reason`,
      );
      assert.deepEqual(
        await page.locator(".chat-queue-head-actions button").allTextContents(),
        Array.isArray(queue.action) ? queue.action : queue.action ? [queue.action] : [],
        `${engine}/${queue.mode}: the head's action`,
      );
      assert.equal(
        await page.getByTestId("queued-prompt").count(),
        2,
        `${engine}/${queue.mode}: both waiting messages listed`,
      );
    }
    // A note sent from Annotate waits with its own words, after the typed ones, and with the marked
    // part of the page as its picture. It stands on a card in the chat, and the queue has none.
    await page.goto(`${url}/?preview=queue-notes`);
    await page.getByRole("button", { name: "View Start free · Button", exact: true }).waitFor();
    assert.deepEqual(
      await page.getByTestId("queued-preview").allTextContents(),
      ["Make this button bolder", "On the pricing page · One size smaller"],
      `${engine}: the queue says what a note from Annotate says`,
    );
    const calls = () => page.evaluate(() => window.queuePreview.calls());
    // The call is made first and the list is drawn with the screen's next refresh, so what is left
    // of it is waited for, not counted in the same moment.
    const left = (rows) =>
      page.waitForFunction(
        (rows) => document.querySelectorAll('[data-testid="queued-prompt"]').length === rows,
        rows,
      );
    // Send now puts the next message into the running turn; the one behind it still waits for that
    // turn's end.
    await page.goto(`${url}/?preview=queue-working`);
    await page.getByTestId("queue-send-now").click();
    await page.getByTestId("queued-prompt").first().waitFor();
    assert.deepEqual(await calls(), ["sendNow:queued-1"]);
    await left(1);
    assert.match((await page.getByTestId("queue-reason").textContent()) ?? "", /1 queued/);
    await page.locator('[data-steering-state="accepted"]').waitFor();
    assert.equal(
      await page
        .getByText("Also add the changelog entry for the sidebar change", { exact: true })
        .count(),
      1,
      `${engine}: a message sent now stands in the turn, once`,
    );
    // Held after a restart: a later held message goes on its own with its row's Send; the head's
    // Send it now sends the first; Discard drops it instead; Send all releases every held one.
    await page.goto(`${url}/?preview=queue-held`);
    await page.getByRole("button", { name: "Send this message now" }).first().click();
    await page.waitForFunction(() => window.queuePreview.calls().includes("sendNow:queued-2"));
    await left(1);
    assert.equal(
      await page.getByTestId("queued-prompt").first().getAttribute("data-test-held"),
      "true",
      "the other message stays held",
    );
    assert.deepEqual(
      await page.locator(".chat-queue-head-actions button").allTextContents(),
      ["Send it now", "Discard"],
      "one held message: its own actions, no Send all",
    );
    await page.getByTestId("queue-send-held").click();
    await page.waitForFunction(() => window.queuePreview.calls().includes("sendNow:queued-1"));
    await page.goto(`${url}/?preview=queue-held`);
    await page.getByTestId("queue-discard-held").click();
    await page.waitForFunction(() => window.queuePreview.calls().includes("discard:queued-1"));
    await left(1);
    await page.goto(`${url}/?preview=queue-held`);
    await page.getByTestId("send-queued").click();
    await page.waitForFunction(() => window.queuePreview.calls().includes("resumeQueue"));
    // A failed start retries from the queue; a missing worktree opens Recreate folder's review.
    await page.goto(`${url}/?preview=queue-failed`);
    await page.getByTestId("error-retry").waitFor();
    const failedFooter = page.locator('[data-testid="turn-footer"][data-reason="error"]');
    await failedFooter.getByRole("button", { name: "Review prompt" }).waitFor();
    assert.equal(await failedFooter.getByRole("button", { name: "Retry" }).count(), 0);
    await page.getByTestId("queue-start").click();
    await page.waitForFunction(() => window.queuePreview.calls().includes("start"));
    await page.goto(`${url}/?preview=queue-missing`);
    await page.getByTestId("queue-recreate").click();
    await page.waitForFunction(() =>
      window.missingWorktreeFixture.calls().includes("review-recreate"),
    );

    await page.goto(`${url}/?preview=long-prompt`);
    const fold = page.getByRole("button", { name: "Show all", exact: true });
    await fold.waitFor();
    assert.equal(await page.locator(".chat-user").getAttribute("data-folded"), "true");
    await fold.click();
    assert.equal(await page.locator(".chat-user").getAttribute("data-folded"), "false");
    await page.getByRole("button", { name: "Copy prompt", exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.match(
      await page.evaluate(() => window.__copiedText),
      /Requirement 30:/,
      "copy omitted the folded prompt tail",
    );
    await page.getByRole("button", { name: "Show less", exact: true }).click();

    // Project memory sent with a message folds to one line; the message is the person's words.
    await page.goto(`${url}/?preview=memory-prompt`);
    const memory = page.getByRole("button", { name: "Project memory", exact: true });
    await memory.waitFor();
    assert.equal(
      await page.getByTestId("prompt-text").textContent(),
      "Make the sidebar wider",
      "the message showed more than the person's words",
    );
    assert.equal(await memory.getAttribute("aria-expanded"), "false");
    assert.equal(
      await page.getByText("Remembered fact 40").count(),
      0,
      "memory showed while folded",
    );
    assert.equal(
      await page.locator("[data-test-prompt]").first().getAttribute("data-test-prompt"),
      "Make the sidebar wider",
    );
    await page.getByRole("button", { name: "Copy prompt", exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() => window.__copiedText),
      "Make the sidebar wider",
      "copying a message copied its attached memory",
    );
    await memory.focus();
    await page.keyboard.press("Enter");
    assert.equal(await memory.getAttribute("aria-expanded"), "true");
    // Opened, the brief reads as the text it is: a heading and a list, never its Markdown source.
    const sentMemory = page.locator(".chat-user-memory-body");
    const brief = page.getByTestId("prompt-memory-brief");
    assert.equal(await brief.getByRole("heading", { name: "Sidebar project" }).count(), 1);
    assert.equal(await brief.getByRole("listitem").count(), 40);
    assert.doesNotMatch(await brief.textContent(), /# Sidebar project|^- Remembered/mu);
    assert.match(await brief.textContent(), /Remembered fact 40: the sidebar keeps its width\.$/);
    assert.match(
      await page.locator(".chat-user-memory-note").first().textContent(),
      /Last edited by an agent in the chat "Tighten the header"\.$/,
    );
    assert.ok(
      await sentMemory.evaluate((node) => node.scrollHeight > node.clientHeight),
      "a long memory did not scroll inside its own card",
    );
    assert.ok(
      await page
        .locator(".chat-user-memory")
        .evaluate((node) => node.getBoundingClientRect().right <= innerWidth),
      "the opened memory ran past the window",
    );
    await page.keyboard.press("Enter");
    assert.equal(await memory.getAttribute("aria-expanded"), "false");
    assert.equal(await sentMemory.count(), 0);

    // A project with notes: the line says how many, the notes read as rows, a revision the chat
    // already showed says nothing the second time, and a change of notes is a line of its own.
    await page.goto(`${url}/?preview=memory-notes`);
    const lines = page.getByTestId("prompt-memory");
    await lines.first().waitFor();
    assert.deepEqual(
      await lines.locator("button").allTextContents(),
      ["Project memory3 notes", "Project memory changed"],
      "three messages carried memory: the repeat of a revision shows no line",
    );
    for (const text of await page.getByTestId("prompt-text").allTextContents())
      assert.doesNotMatch(text, /Project memory|Notes \(/u, "a message showed its attached memory");
    await lines.first().locator("button").click();
    const notes = lines.first().locator(".chat-user-memory-notes li");
    assert.equal(await notes.count(), 3);
    assert.deepEqual(await notes.locator(".chat-user-memory-name").allTextContents(), [
      "release-steps",
      "sidebar-widths",
      "flaky-checks",
    ]);
    assert.equal(
      await notes.nth(1).locator(".chat-user-memory-age").textContent(),
      "8 days old · saved by you",
    );
    // The list's own syntax (the bars, the quotes, "Notes (3):") is never shown.
    assert.doesNotMatch(
      await lines.first().locator(".chat-user-memory-body").textContent(),
      /\| agent \||Notes \(3\)|Brief:/u,
    );
    await lines.nth(1).locator("button").click();
    assert.deepEqual(await lines.nth(1).locator(".chat-user-memory-changed li").allTextContents(), [
      "flaky-checks (saved by an agent)",
      "old-plan (deleted by the user)",
    ]);
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include(".chat-user-memory").analyze()).violations,
      [],
      "the opened project memory",
    );
    // The chat's agent is its own pill beside the model (December 2026), in three states, each
    // with its way on: ready, signed out (Sign in opens the agent's own sign-in, as Settings
    // does) and not installed (Install). The model menu no longer lists agents.
    const pill = page.locator(".chat-composer .chat-agent-pill");
    const pillFace = pill.getByTestId("agent-pill");
    const pillState = async () => ({
      state: await pillFace.getAttribute("data-state"),
      label: `${await pill.locator(".chat-pill-agent").textContent()}${await pill.getByTestId("agent-pill-words").textContent()}`,
      dot: await pill.locator(".chat-agent-dot").count(),
    });
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.goto(`${url}/?preview=settled&agents=lineup`);
      await page.locator('[data-test-phase="live"]').waitFor();
      assert.deepEqual(await pillState(), {
        state: "ready",
        label: "Claude Code, ready. Agent",
        dot: 0,
      });
      await pill.locator("summary").click();
      await page.getByTestId("agent-pill-state").waitFor();
      await settled(page);
      await page.screenshot({ path: resolve(out, `${engine}-agent-pill-ready-${theme}.png`) });
      await page.keyboard.press("Escape");

      await page.goto(`${url}/?preview=settled&agents=lineup&agent=signin`);
      await page.locator('[data-test-phase="live"]').waitFor();
      await page.waitForFunction(
        () =>
          document
            .querySelector('.chat-composer [data-testid="agent-pill"]')
            ?.getAttribute("data-state") === "signin",
      );
      assert.deepEqual(await pillState(), {
        state: "signin",
        label: "Claude Code, needs sign-in. Agent",
        dot: 1,
      });
      await pill.locator("summary").click();
      await page.getByTestId("agent-pill-sign-in").waitFor();
      assert.equal(
        await page.getByTestId("agent-pill-state").textContent(),
        "Claude Code is signed out. Sign in and the chat carries on.",
      );
      await settled(page);
      assert.deepEqual(
        (await new AxeBuilder({ page }).include(".chat-composer .chat-agent-pill").analyze())
          .violations,
        [],
        `${theme}: the signed-out agent pill`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-agent-pill-signin-${theme}.png`) });
      // Sign in opens the agent's own sign-in in Ghost's terminal sheet, as Settings > Agents does.
      await page.getByTestId("agent-pill-sign-in").click();
      const sheet = page.locator("dialog[open]").filter({ hasText: "Claude Code" });
      await sheet.waitFor();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });

      await page.goto(`${url}/?preview=settled&agents=lineup&agent=missing`);
      await page.locator('[data-test-phase="live"]').waitFor();
      assert.deepEqual(await pillState(), {
        state: "missing",
        label: "Claude Code, not installed. Agent",
        dot: 1,
      });
      await pill.locator("summary").click();
      assert.equal(
        await page.getByTestId("agent-pill-state").textContent(),
        "Claude Code is not installed on this computer.",
      );
      // Ghost installs Claude Code itself (the Agents page's own Install); on Linux, where it
      // keeps the guides, the button opens the Agents page instead.
      await pill.getByRole("button", { name: /^Install( Claude Code| from Agents)$/u }).waitFor();
      await settled(page);
      assert.deepEqual(
        (await new AxeBuilder({ page }).include(".chat-composer .chat-agent-pill").analyze())
          .violations,
        [],
        `${theme}: the not-installed agent pill`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-agent-pill-missing-${theme}.png`) });
      await page.keyboard.press("Escape");
    }
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });

    // The look for the agents ends when it ends, and somebody may be typing: the pill says what was
    // found, and the words, the keyboard and a menu that is open stay as they were.
    const message = page.getByTestId("composer-input");
    for (const open of [false, true]) {
      await page.goto(`${url}/?preview=settled&agents=lineup`);
      await page.locator('[data-test-phase="live"]').waitFor();
      if (open) await pill.locator("summary").click();
      else {
        await message.click();
        await page.keyboard.type("Look at ");
      }
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("ghost-preview-agent", {
            detail: { id: "claude", availability: { state: "missing", reason: "Not installed." } },
          }),
        ),
      );
      await pill.locator('[data-testid="agent-pill"][data-state="missing"]').waitFor();
      if (!open) await page.keyboard.type("the page");
      assert.deepEqual(
        [await pill.evaluate((menu) => menu.open), await message.inputValue()],
        [open, open ? "" : "Look at the page"],
        `${engine}: an agent found missing takes the keyboard`,
      );
    }

    // Switching the chat's agent is one step when nothing is under way: choose it on the pill
    // and it is done, with one line that says so and offers Preview and Undo. No review dialog,
    // no "Stop session to continue" (owner, 1 December 2026).
    await page.goto(`${url}/?preview=settled&agents=lineup`);
    await page.locator('[data-test-phase="live"]').waitFor();
    // The model menu holds no agents now.
    await page.keyboard.press("Control+.");
    await page.locator(".chat-model-popover[open]").waitFor();
    assert.equal(await page.locator(".chat-model-popover [data-agent-key]").count(), 0);
    await settled(page);
    await page.keyboard.press("Escape");
    await page.locator(".chat-model-popover:not([open])").waitFor();
    // The pill's menu opens on the chat's agent, and Escape gives focus back to the pill.
    await pill.locator("summary").focus();
    await page.keyboard.press("Enter");
    const agentRows = pill.getByTestId("agent-pill-choice");
    await agentRows.first().waitFor();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("data-picker-value") === "claude",
    );
    await page.keyboard.press("Escape");
    assert.equal(
      await pill.locator("summary").evaluate((node) => node === document.activeElement),
      true,
      "Escape did not give focus back to the agent pill",
    );
    await page.locator(".chat-composer .chat-agent-pill:not([open])").waitFor();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("data-picker-value") === "claude",
    );
    // Closed and opened again at once: the menu is still on its way out, or, with reduced motion,
    // is closed and the browser has yet to say so. Its list takes the keyboard all the same.
    for (const reducedMotion of ["reduce", "no-preference"]) {
      await page.emulateMedia({ colorScheme: "dark", reducedMotion });
      await pill.locator("summary").evaluate((summary) => {
        summary.focus();
        summary.click();
        summary.click();
      });
      await page
        .waitForFunction(
          () => document.activeElement?.getAttribute("data-picker-value") === "claude",
        )
        .catch(() =>
          assert.fail(`${engine}, motion ${reducedMotion}: opened again without its list`),
        );
    }
    // The arrow keys move through the agents; a letter jumps to its agent: X is Codex, P is Pi.
    await page.keyboard.press("ArrowDown");
    assert.notEqual(
      await page.evaluate(() => document.activeElement?.getAttribute("data-picker-value")),
      "claude",
      "ArrowDown did not move in the agent list",
    );
    await page.keyboard.press("p");
    assert.match(
      await page.evaluate(() => document.activeElement?.textContent ?? ""),
      /^Pi/u,
      "P did not jump to Pi in the agent list",
    );
    await page.keyboard.press("x");
    assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^Codex/u);
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include(".chat-composer .chat-agent-pill").analyze())
        .violations,
      [],
      "the agent pill's menu",
    );
    await page.keyboard.press("Enter");
    const pending = page.getByTestId("pending-handoff");
    await pending.waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0, "an idle switch asked a question");
    assert.equal(
      await pending.locator(".chat-handoff-text").textContent(),
      "Switched to Codex. Your next message brings it up to speed.",
    );
    // The pill names the agent the chat now has.
    await page.waitForFunction(
      () => document.querySelector(".chat-composer .chat-pill-agent")?.textContent === "Codex",
    );
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include(".chat-dock").analyze()).violations,
      [],
      "the line a switch leaves above the message box",
    );
    // Preview opens what the next agent is handed, in place; Undo goes back to the agent it had.
    const previewHandoff = pending.getByRole("button", { name: "Preview", exact: true });
    await previewHandoff.click();
    assert.equal(await pending.locator(".chat-handoff-body").count(), 1);
    await pending.getByRole("button", { name: "Hide", exact: true }).click();
    assert.equal(await pending.locator(".chat-handoff-body").count(), 0);
    await pending.getByRole("button", { name: "Undo", exact: true }).click();
    await page
      .getByText("Next message includes a handoff to Claude Code", { exact: true })
      .waitFor();
    assert.equal(await pending.getByRole("button", { name: "Undo" }).count(), 0);

    // While the agent works the switch asks first, and "After this turn" is its filled answer.
    await page.goto(`${url}/?preview=thinking&agents=lineup`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await pill.locator("summary").click();
    await agentRows.filter({ hasText: "Codex" }).click();
    const ask = page.getByRole("dialog", { name: "Switch to Codex?" });
    await ask.waitFor();
    assert.match(
      await ask.getByTestId("switch-agent-reason").textContent(),
      /^Claude Code is still working\./u,
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "After this turn",
      "the dialog did not open on its filled answer",
    );
    await settled(page);
    assert.deepEqual((await new AxeBuilder({ page }).include("dialog").analyze()).violations, []);
    await ask.getByRole("button", { name: "After this turn", exact: true }).click();
    await ask.waitFor({ state: "hidden" });
    const later = page.getByTestId("switch-later");
    assert.match(await later.textContent(), /^Codex takes over when this turn ends\./u);
    assert.equal(await pending.count(), 0, "the switch happened while the turn still ran");
    await later.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await later.count(), 0);

    // In the Terminal view the pill sits in the bar under the terminal and switches there too:
    // the old agent's terminal closes, the switch is saved, and the new agent's terminal opens.
    await page.goto(`${url}/?preview=settled&agents=lineup&terminal=1`);
    const terminalPill = page.locator(".terminal-chat-bar .chat-agent-pill");
    await terminalPill.waitFor();
    assert.equal(await page.locator(".chat-composer").count(), 0, "Terminal view showed Chat");
    await terminalPill.locator("summary").click();
    await terminalPill.getByTestId("agent-pill-choice").filter({ hasText: "Codex" }).click();
    await page.waitForFunction(
      () => document.querySelector(".terminal-chat-bar .chat-pill-agent")?.textContent === "Codex",
    );
    assert.equal(
      await page.locator('[data-testid="terminal-chat"]').getAttribute("aria-label"),
      "Codex in the terminal",
    );
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include(".terminal-chat-bar").analyze()).violations,
      [],
      "the Terminal view's agent bar",
    );
    await terminalPill.locator("summary").click();
    await page.screenshot({ path: resolve(out, `${engine}-agent-pill-terminal-dark.png`) });
    await page.keyboard.press("Escape");
    // Back to Chat for the checks that follow.
    await page.evaluate(() => localStorage.removeItem("auracode.chat-interface.preview"));

    await page.goto(`${url}/?preview=long-output`);
    const failed = page.getByTestId("tool-group").last();
    await failed.waitFor();
    assert.equal(await failed.getAttribute("aria-expanded"), "false");
    assert.match((await failed.textContent()) ?? "", /[Ff]ailed/);
    await failed.click();
    const output = page.getByTestId("terminal-output");
    await output.waitFor();
    await page.waitForTimeout(100);
    assert.ok(
      await output.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight < 2),
      "folded output did not show its end",
    );
    assert.ok((await output.boundingBox()).height <= 216, "folded output exceeded twelve lines");
    await page.getByRole("button", { name: "Show all 100 loaded lines", exact: true }).click();
    assert.equal(
      await output.evaluate((node) => node.scrollTop),
      0,
      "expanded output did not show its start",
    );
    await page.getByRole("button", { name: "Copy output", exact: true }).click();
    assert.match(
      await page.evaluate(() => window.__copiedText),
      /^Check 1: passed[\s\S]+Check 100: failed$/,
    );
    await page.getByRole("button", { name: "Show recent lines", exact: true }).click();
    assert.ok(
      await output.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight < 2),
      "refolded output lost its end",
    );

    await page.goto(`${url}/?preview=focus-group`);
    await openWork(page);
    await page.getByTestId("tool-group").click();
    const firstCopy = page.getByRole("button", { name: "Copy output", exact: true }).first();
    await firstCopy.focus();
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("auracode-preview-tool-step", { detail: "add" })),
    );
    await page.getByTestId("tool-group").waitFor();
    assert.ok(
      await firstCopy.evaluate((node) => document.activeElement === node),
      "forming a group removed the focused output",
    );
    assert.equal(await page.getByTestId("tool-group").getAttribute("aria-expanded"), "true");
    await page.getByTestId("tool-group").click();
    await page.getByTestId("tool-group").click();
    assert.equal(
      await firstCopy.isVisible(),
      true,
      "group remount forgot the opened single-call output",
    );
    await firstCopy.focus();
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("auracode-preview-tool-step", { detail: "finish" })),
    );
    await page.waitForTimeout(100);
    assert.ok(
      await firstCopy.evaluate((node) => document.activeElement === node),
      "finishing a group removed the focused output",
    );
    assert.equal(await firstCopy.isVisible(), true, "finishing a tool hid its focused button");
    await page.getByTestId("composer-input").focus();
    assert.equal(
      await page.getByTestId("tool-group").getAttribute("aria-expanded"),
      "true",
      "finishing erased the user's group disclosure choice",
    );

    await page.goto(`${url}/?preview=history`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.waitForTimeout(700);
    assert.ok(
      (await page.locator('[data-testid="segment"]').count()) < 30,
      "large history renders every turn",
    );
    await page.locator('[data-test-turn-id="history-499"]').first().waitFor();
    const transcript = page.getByTestId("transcript");
    await transcript.hover();
    await page.mouse.wheel(0, -1300);
    await page.waitForTimeout(400);
    const reading = await transcript.evaluate((node) => {
      const top = node.getBoundingClientRect().top;
      const segment = [...node.querySelectorAll("[data-row-key]")].find(
        (entry) => entry.getBoundingClientRect().top >= top,
      );
      return {
        id: segment?.getAttribute("data-row-key"),
        y: segment?.getBoundingClientRect().top,
      };
    });
    assert.ok(reading.id && reading.y !== undefined, "no reading anchor in large history");
    // A turn that somebody else begins, on a phone or by a bot, leaves the reader where they are.
    const added = await transcript.evaluate(async (node) => {
      const { ev } = await import("/src/lib/chat/testing.ts");
      const before = node.scrollHeight;
      const detail = [
        ev.turnStarted("elsewhere"),
        ev.user("asked-elsewhere", "Append while they read earlier messages"),
        ev.message("answered-elsewhere", "An answer to somebody else."),
        ev.messageDone("answered-elsewhere"),
        ev.turnEnded("elsewhere"),
      ];
      dispatchEvent(new CustomEvent("ghost-preview-events", { detail }));
      await new Promise((done) => setTimeout(done, 400));
      return node.scrollHeight - before;
    });
    assert.ok(added > 40, `no turn was added: the chat grew by ${added} px`);
    const readingAfter = await page
      .locator("[data-row-key]")
      .evaluateAll(
        (nodes, key) =>
          nodes.find((node) => node.dataset.rowKey === key)?.getBoundingClientRect().y,
        reading.id,
      );
    assert.ok(
      readingAfter !== undefined && Math.abs(readingAfter - reading.y) < 3,
      "a new turn moved the text being read",
    );
    await page.getByTestId("jump-latest").click();
    await page.getByText("An answer to somebody else.", { exact: true }).waitFor();
    assert.ok(
      await transcript.evaluate((node) => document.activeElement === node),
      "jump to latest lost keyboard focus",
    );
    // Their own message takes them to it, from however far up in however long a chat.
    await toTop(transcript);
    await page.getByTestId("jump-latest").waitFor();
    await page.getByTestId("composer-input").fill("Append while I read earlier messages");
    await page.getByTestId("composer-input").press("Enter");
    await page
      .getByText("This is a local UI preview. No prompt was sent to an agent.", { exact: true })
      .waitFor();
    await page.getByTestId("jump-latest").waitFor({ state: "detached" });
    const own = page.locator('[data-test-kind="user"]', { hasText: "Append while I read earlier" });
    assert.ok(
      await own.evaluate((node) => {
        const [message, pane] = [node, node.closest('[data-testid="transcript"]')].map((part) =>
          part.getBoundingClientRect(),
        );
        return message.top >= pane.top && message.bottom <= pane.bottom;
      }),
      "a message sent from far up is out of its writer's sight",
    );
    await toTop(transcript);
    const firstLoaded = page.locator('[data-test-turn-id="history-250"][data-part="0"]');
    await firstLoaded.waitFor();
    await page.waitForTimeout(300);
    const beforePrepend = await firstLoaded.boundingBox();
    await page.getByTestId("load-earlier").click();
    await page.getByTestId("load-earlier").waitFor({ state: "detached" });
    await page.waitForTimeout(400);
    const afterPrepend = await firstLoaded.boundingBox();
    assert.ok(
      beforePrepend && afterPrepend && Math.abs(beforePrepend.y - afterPrepend.y) < 3,
      "loading earlier history moved the text being read",
    );
    await toTop(transcript);
    await page.locator('[data-test-turn-id="history-0"]').first().waitFor();
    const revealed = await page.evaluate(async () => {
      const { revealTranscriptItem } = await import("/src/lib/smokePage.ts");
      const item = await revealTranscriptItem("Review file 21.", "message");
      return { connected: item.isConnected, text: item.textContent };
    });
    assert.equal(revealed.connected, true, "older-item reveal returned a detached snapshot");
    assert.match(revealed.text ?? "", /Review 21:/);
    await toTop(transcript);
    await page.locator('[data-test-turn-id="history-0"]').first().waitFor();
    assert.ok(
      (await page.locator('[data-testid="segment"]').count()) < 30,
      "top of history lost its render bound",
    );
    await page.waitForTimeout(300);
    await page.screenshot({ path: resolve(out, `${engine}-large-history.png`) });
    const focusedLink = page.locator('[data-test-turn-id="history-0"] a');
    await focusedLink.focus();
    await transcript.hover();
    await page.mouse.wheel(0, 12000);
    await page.waitForTimeout(400);
    assert.ok(
      await focusedLink.evaluate((node) => node === document.activeElement),
      "virtual scrolling unmounted the keyboard focus",
    );
    await page.getByTestId("composer-input").focus();
    await page.waitForTimeout(100);
    assert.equal(
      await page.locator('[data-test-turn-id="history-0"]').count(),
      0,
      "blurred overscan row remained mounted",
    );

    await page.goto(`${url}/?preview=history-question`);
    await page.getByTestId("question-input").fill("Keep this unsent answer");
    await page.getByTestId("composer-input").focus();
    await toTop(page.getByTestId("transcript"));
    await page.waitForTimeout(300);
    assert.equal(
      await page.getByTestId("question-input").inputValue(),
      "Keep this unsent answer",
      "offscreen question lost its draft",
    );

    await page.goto(`${url}/?preview=large-turn`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.waitForTimeout(400);
    await openWork(page);
    const group = page.getByTestId("tool-group");
    assert.equal(
      await group.getAttribute("aria-expanded"),
      "false",
      "completed tool group was not collapsed",
    );
    await group.focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await group.getAttribute("aria-expanded"),
      "true",
      "tool group did not open with the keyboard",
    );
    await page.getByTestId("jump-latest").click();
    await page.waitForTimeout(300);
    assert.ok(
      (await page.locator('[data-test-kind="tool"]').count()) < 35,
      "one long turn mounted every tool",
    );
    const lastTool = page
      .locator('[data-test-kind="tool"]')
      .filter({ hasText: "file 999" })
      .locator("details");
    await lastTool.locator("summary").click();
    await page.getByTestId("composer-input").focus();
    await toTop(page.getByTestId("transcript"));
    // Unmounting follows the next layout pass; under load WebKit can take longer than a fixed sleep.
    await lastTool.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
    assert.equal(await lastTool.count(), 0, "old tool remained mounted");
    // At the top again: the turn's reasoning, folded to its time, before its thousand calls.
    assert.equal(
      (await page.locator('[data-test-kind="thought"] .chat-thought-label').textContent())?.trim(),
      "Thought for 1 s",
    );
    await page.getByTestId("jump-latest").click();
    await lastTool.waitFor();
    assert.notEqual(
      await lastTool.getAttribute("open"),
      null,
      "tool disclosure choice was forgotten",
    );
    await toTop(page.getByTestId("transcript"));
    await group.waitFor();
    assert.equal(await group.getAttribute("aria-expanded"), "true");
    await page.getByTestId("transcript").evaluate((node) => {
      node.scrollTop = node.scrollHeight / 2;
    });
    const stickyPrompt = page.getByTestId("sticky-prompt");
    await stickyPrompt.waitFor();
    const stickyBounds = await stickyPrompt.boundingBox();
    const visibleTranscript = await page.getByTestId("transcript").boundingBox();
    assert.ok(
      stickyBounds &&
        visibleTranscript &&
        stickyBounds.y + stickyBounds.height <= visibleTranscript.y + 0.5,
      "the sticky prompt covers transcript text instead of reserving space",
    );
    await stickyPrompt.focus();
    await page.keyboard.press("Enter");
    await stickyPrompt.waitFor({ state: "detached" });
    // The prompt row owns its spacing; the message inside now has 8px of breathing room.
    const promptBounds = await page.locator('.chat-segment[data-item="user"]').boundingBox();
    const transcriptBounds = await page.getByTestId("transcript").boundingBox();
    assert.ok(
      promptBounds && transcriptBounds && Math.abs(promptBounds.y - transcriptBounds.y) < 3,
      "sticky prompt did not return to its original message",
    );
    assert.ok(
      await page.getByTestId("transcript").evaluate((node) => document.activeElement === node),
      "returning to prompt lost keyboard focus",
    );

    for (const mode of ["partial-history", "partial-message"]) {
      await page.goto(`${url}/?preview=${mode}`);
      await page.locator('[data-test-phase="live"]').waitFor();
      await toTop(page.getByTestId("transcript"));
      const partial = page.getByText(/^Paragraph 40:/).first();
      await partial.waitFor();
      await page.waitForTimeout(300);
      const partialBefore = await partial.boundingBox();
      await page.getByTestId("load-earlier").click();
      await page.waitForTimeout(400);
      const partialAfter = await page
        .getByText(/^Paragraph 40:/)
        .nth(mode === "partial-message" ? 1 : 0)
        .boundingBox();
      assert.ok(
        partialBefore && partialAfter && Math.abs(partialBefore.y - partialAfter.y) < 3,
        `${engine}/${mode}: partial history moved text from ${partialBefore?.y} to ${partialAfter?.y}`,
      );
    }

    // A turn too long for one history page loads cut inside its work, and still ends on its
    // answer (owner, 9 November 2026): what loaded folds under "Worked for", which counts no steps
    // until Load earlier brings the rest of the turn.
    await page.goto(`${url}/?preview=partial-work`);
    await page.locator('[data-test-phase="live"]').waitFor();
    const cutWork = page.getByTestId("worked-for");
    await cutWork.waitFor();
    assert.equal(await cutWork.getAttribute("aria-expanded"), "false");
    assert.match((await cutWork.textContent()) ?? "", /Worked for [^·]+$/);
    assert.equal(
      await page.getByTestId("tool-group").count(),
      0,
      `${engine}: a cut turn's folded work still shows calls`,
    );
    await page
      .getByText("Every sidebar file is reviewed, and the styles now match.", { exact: true })
      .waitFor();
    await page.getByTestId("load-earlier").click();
    await page
      .getByTestId("worked-for")
      .filter({ hasText: /· 41 steps$/ })
      .waitFor();

    // A finished turn's work folds under "Worked for" above its final answer (owner, 4 November
    // 2026, after Codex): the calls are out of view until it opens, by click or by keyboard.
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    const work = page.getByTestId("worked-for");
    assert.equal(await work.count(), 1, `${engine}: the finished turn has no Worked for row`);
    assert.equal(await work.getAttribute("aria-expanded"), "false");
    assert.match((await work.textContent()) ?? "", /Worked for .+ · \d+ steps?$/);
    assert.equal(await page.getByTestId("tool-group").count(), 0, "folded work still shows calls");
    await page.getByText("Both sidebar tests pass.", { exact: true }).waitFor();
    await work.focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("tool-group").waitFor();
    assert.equal(await work.getAttribute("aria-expanded"), "true");
    assert.ok(
      await work.evaluate((node) => node === document.activeElement),
      `${engine}: opening the work moved focus`,
    );
    await page.keyboard.press("Enter");
    await page.getByTestId("tool-group").waitFor({ state: "detached" });
    assert.equal(await work.getAttribute("aria-expanded"), "false");
    // What the turn changed stays in view under the answer, with Review opening Changes.
    await page.goto(`${url}/?preview=recorded-tools`);
    await page.locator('[data-test-phase="live"]').waitFor();
    const changed = page.getByTestId("changed-files");
    await changed.waitFor();
    assert.match((await changed.textContent()) ?? "", /Changed 1 file/);
    assert.equal(await changed.getByRole("listitem").count(), 1);
    const review = changed.getByRole("button", { name: "Review", exact: true });
    if (await review.count()) {
      await review.click();
      await page.locator(".changes-panel").waitFor();
    }
    await settled(page);
    const foldScan = await new AxeBuilder({ page })
      .include('[data-testid="worked-for-row"]')
      .include('[data-testid="changed-files"]')
      .analyze();
    assert.deepEqual(foldScan.violations, [], "Worked for and changed files accessibility");

    // The model and thinking menu, on Claude Code's dozen models in a 900px window. It opens on
    // the current model; the preview answers a change with the old lists and sends the new ones
    // after, as the real drivers do, and the choice must never snap back. It reads model, then
    // thinking (owner, 4 November 2026), neither needs a scroll to reach, and it holds no agents:
    // they have their own pill since December 2026.
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.keyboard.press("Control+.");
    await page.locator(".chat-model-popover[open]").waitFor();
    assert.equal(
      await page
        .locator('[data-picker-value="sonnet"]')
        .evaluate((node) => node === document.activeElement),
      true,
      "the menu opens on the current model",
    );
    await page.keyboard.press("ArrowDown");
    // Every change of what the pill and the list show, in order, while the answer and the lists
    // after it arrive.
    const shown = page.evaluate(async () => {
      const seen = [];
      const started = performance.now();
      while (performance.now() - started < 900) {
        const state = `${document.querySelector(".chat-pill-model")?.textContent}|${document
          .querySelector('.chat-model-scroll [aria-pressed="true"]')
          ?.getAttribute("data-picker-value")}`;
        if (seen.at(-1) !== state) seen.push(state);
        await new Promise((done) => setTimeout(done, 10));
      }
      return seen;
    });
    await page.keyboard.press("Enter");
    const states = await shown;
    assert.deepEqual(
      states[0] === "Sonnet 5.6|sonnet" ? states.slice(1) : states,
      ["Haiku 5.5|haiku"],
      `${engine}: the model switch snapped back or flickered: ${states.join(" > ")}`,
    );
    // The thinking level is in view without scrolling: no part of the menu has scrolled, and the
    // folded model list (five, the chosen one and "More models") fits whole.
    const inView = () =>
      page.evaluate(() => {
        const panel = document.querySelector(".chat-model-popover > .chat-popover-panel");
        const frame = panel?.getBoundingClientRect();
        const inside = (selector) => {
          const box = document.querySelector(selector)?.getBoundingClientRect();
          return (
            !!box && !!frame && box.top >= frame.top && box.bottom <= frame.bottom && box.top >= 0
          );
        };
        const list = document.querySelector(".chat-model-scroll");
        const order = [".chat-picker-models", ".chat-picker-thinking"].map(
          (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1,
        );
        return {
          thinking: inside(".chat-picker-thinking"),
          agents: !!panel?.querySelector(".chat-agent-list, [data-agent-key]"),
          ordered: order.every((top, index) => top >= 0 && (index === 0 || top > order[index - 1])),
          panelScrolled: panel?.scrollTop ?? -1,
          listScrolls: !!list && list.scrollHeight > list.clientHeight + 1,
        };
      });
    assert.deepEqual(
      await inView(),
      { thinking: true, agents: false, ordered: true, panelScrolled: 0, listScrolls: false },
      `${engine}: the thinking level is not in view below a folded model list, or agents came back`,
    );
    // "More models" opens the rest in place: the list scrolls on its own, the rest stay put.
    await page.getByTestId("picker-more-models").click();
    await page.locator('[data-picker-value="claude-opus-4-6"]').waitFor();
    assert.deepEqual(
      await inView(),
      { thinking: true, agents: false, ordered: true, panelScrolled: 0, listScrolls: true },
      `${engine}: an opened model list pushed the thinking level out of view`,
    );
    await page.locator('[data-picker-value="haiku"]').focus();
    await page.keyboard.press("4");
    await page.waitForFunction(
      () =>
        document.querySelector('[data-picker-value="high"]')?.getAttribute("aria-pressed") ===
        "true",
    );
    await page.locator('[data-picker-value="xhigh"]').click();
    await page.waitForFunction(
      () => document.querySelector(".chat-pill-level")?.textContent === "Extra high",
    );
    assert.equal(
      await page
        .locator(".chat-model-popover > .chat-popover-panel")
        .evaluate((node) => node.scrollTop),
      0,
      "choosing a thinking level scrolled the menu",
    );
    await settled(page);
    const pickerScan = await new AxeBuilder({ page }).include(".chat-model-popover").analyze();
    assert.deepEqual(pickerScan.violations, [], "Picker accessibility");
    await page.screenshot({ path: resolve(out, `${engine}-picker-dark.png`) });
    await page.keyboard.press("Escape");
    assert.equal(
      await page
        .locator(".chat-model-popover > summary")
        .evaluate((node) => node === document.activeElement),
      true,
    );
    // A stopped chat keeps its last models and levels choosable; the choice applies at its start.
    await page.goto(`${url}/?preview=settled&stopped`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.locator(".chat-model-popover > summary").click();
    await page
      .getByTestId("picker-note")
      .filter({ hasText: "Applies when the agent starts." })
      .waitFor();
    await page.locator('[data-picker-value="opus"]').click();
    await page.locator('[data-picker-value="low"]').click();
    await page.waitForFunction(
      () =>
        document.querySelector(".chat-pill-model")?.textContent === "Opus 5.6" &&
        document.querySelector(".chat-pill-level")?.textContent === "Low",
    );
    await settled(page);
    const stoppedScan = await new AxeBuilder({ page }).include(".chat-model-popover").analyze();
    assert.deepEqual(stoppedScan.violations, [], "Stopped picker accessibility");
    await page.keyboard.press("Escape");
    await page.goto(`${url}/?preview=settled`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.locator('summary[aria-label="Add to message"]').click();
    await page.getByRole("button", { name: "Files and images", exact: true }).click();
    await page.getByText("interface-notes.md", { exact: true }).waitFor();
    // The list of files answers what is typed from its first letter on. It stands while the next
    // one is looked up: it was empty between two letters, and Enter sent the message with half a
    // name in it. And Enter takes a file of the word now typed, not the first of the one before.
    const box = page.getByTestId("composer-input");
    const files = ".composer-mentions button";
    await box.fill("Review @s");
    await page.locator(files).nth(2).waitFor();
    assert.deepEqual(
      await typeAtOnce(box, "Review @st", { ms: 60, rows: files }),
      ["src/styles.css"],
      "the files that still show what is typed did not stand while it was looked up",
    );
    await box.fill("Review @s");
    await page.locator(files).nth(2).waitFor();
    await typeAtOnce(box, "Review @styles", { key: "Enter" });
    await page.getByRole("button", { name: "Remove mention src/styles.css" }).click();
    assert.equal(await box.inputValue(), "Review ", "Enter did more than take the file");
    await box.fill("Review @Sidebar");
    await page.getByRole("button", { name: "src/components/Sidebar.tsx", exact: true }).click();
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.getByRole("table", { name: "File line changes" }).waitFor();
    await settled(page);
    const changeScan = await new AxeBuilder({ page })
      .include(".changes-panel")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    assert.deepEqual(changeScan.violations, [], "Changes panel accessibility");
    await page.getByRole("button", { name: "Close Changes" }).press("Escape");
    assert.ok(
      await page
        .getByRole("button", { name: "Changes", exact: true })
        .evaluate((node) => node === document.activeElement),
      "Changes panel did not restore focus",
    );
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.getByRole("checkbox", { name: "Select src/styles.css for revert" }).check();
    await page.getByRole("button", { name: "Stop session to revert" }).click();
    await page.getByRole("button", { name: "Review revert" }).click();
    await page.getByRole("dialog").waitFor();
    assert.equal(await page.locator(".changes-confirm-files li").count(), 1);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.locator(".changes-file-list > div").count(), 2);
    await page.getByRole("button", { name: "Review revert" }).click();
    await page.getByRole("button", { name: "Revert 1 file", exact: true }).click();
    await page.getByText("Reverted 1 file.", { exact: true }).waitFor();
    assert.equal(await page.locator(".changes-file-list > div").count(), 1);
    assert.equal(await page.getByTestId("composer-input").inputValue(), "Review ");
    for (const tab of ["Files", "Plan", "Session"]) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      if (tab === "Session") {
        // What the session loaded: MCP servers open when one failed or waits for a sign-in.
        const loaded = page.getByRole("region", { name: "Loaded", exact: true });
        await loaded.getByText("MCP servers", { exact: false }).waitFor();
        assert.equal(
          await loaded.locator("[data-test-mcp-state=failed]").textContent(),
          "plugin:context7:context7Failed · plugin",
        );
        await loaded.getByText("Needs sign-in · project", { exact: true }).waitFor();
        await loaded.getByText("Skills", { exact: false }).click();
        await loaded.getByText("release-notes", { exact: true }).waitFor();
        await loaded.getByText("38 tools available, MCP tools included", { exact: true }).waitFor();
      }
      if (tab === "Files") {
        await page
          .getByRole("region", { name: "Project files", exact: true })
          .getByRole("button", { name: "src/components/Sidebar.tsx", exact: true })
          .click();
        await page.getByRole("region", { name: "Read-only file preview" }).waitFor();
        await page.getByRole("button", { name: "Mention in message", exact: true }).click();
        await page.getByText("Added to your draft.", { exact: true }).waitFor();
      }
      // The tabs change colour over 150ms; contrast is measured once they have settled.
      await page.waitForTimeout(200);
      await settled(page);
      const scan = await new AxeBuilder({ page }).include(".changes-panel").analyze();
      assert.deepEqual(scan.violations, [], `${tab} context accessibility`);
    }
    await page.getByRole("button", { name: "Close Changes" }).click();
    // Rewind on a sent message: Changes against the files before that turn with every change
    // selected, then that message's Edit once the files are back.
    await page.locator(".chat-user-wrap").first().hover();
    await page.getByRole("button", { name: "Rewind to before this message" }).first().click();
    await page.getByText("1 selected", { exact: true }).waitFor();
    assert.ok(
      await page
        .getByRole("checkbox", { name: "Select src/components/Sidebar.tsx for revert" })
        .isChecked(),
      "Rewind did not select the changed file",
    );
    await page.getByRole("button", { name: "Review revert" }).click();
    const editAfter = page.getByRole("checkbox", {
      name: "Then edit this message to continue from there",
    });
    assert.ok(await editAfter.isChecked(), "Rewind did not offer its Edit");
    await settled(page);
    const rewindScan = await new AxeBuilder({ page })
      .include("dialog[open]")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    assert.deepEqual(rewindScan.violations, [], "Rewind confirmation accessibility");
    await page.getByRole("button", { name: "Revert 1 file", exact: true }).click();
    await page.getByRole("button", { name: "Review edited prompt", exact: true }).waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    // Nothing left to restore: the message's Edit is one step away.
    await page.locator(".chat-user-wrap").first().hover();
    await page.getByRole("button", { name: "Rewind to before this message" }).first().click();
    await page.getByRole("button", { name: "Edit this message", exact: true }).click();
    await page.getByRole("button", { name: "Review edited prompt", exact: true }).waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Close Changes" }).click();
    await page.getByRole("button", { name: "Fork", exact: true }).click();
    await page.getByRole("region", { name: "Exact continuation context" }).waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(
      await page.locator(".chat-handoff").count(),
      0,
      "cancelled preview changed the chat",
    );
    await page.getByRole("button", { name: "Fork", exact: true }).click();
    await page.getByRole("button", { name: "Create fork", exact: true }).click();
    await page.locator(".chat-handoff").waitFor();
    await page.keyboard.press("Control+k");
    const search = page.getByRole("combobox", { name: "Search and commands" });
    await search.fill("active");
    // The system corrects no field of one line (a Mac laid its offer over what was found).
    assert.deepEqual(
      await search.evaluate((node) => [node.spellcheck, node.getAttribute("autocorrect")]),
      [false, "off"],
      "Search is corrected as it is typed",
    );
    await page.getByRole("option").filter({ hasText: "Make the sidebar" }).waitFor();
    await settled(page);
    const paletteScan = await new AxeBuilder({ page })
      .include(".command-palette")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    assert.deepEqual(paletteScan.violations, [], "Command palette accessibility");
    // Behind an open dialog (the palette here, the Dashboard alike) Ctrl+N and Ctrl+\ wait:
    // nothing opens or folds unseen under it.
    const current = page.locator('[data-testid="chat-row"][aria-current="true"]');
    const folded = () => page.locator(".chat-app").getAttribute("data-sidebar-collapsed");
    const foldedBefore = await folded();
    await page.keyboard.press("Control+n");
    await page.keyboard.press("Control+Backslash");
    await page.waitForTimeout(200);
    assert.equal(await current.count(), 1, "Ctrl+N opened New chat behind the palette");
    assert.equal(await folded(), foldedBefore, "Ctrl+\\ folded the sidebar behind the palette");
    await page.getByRole("combobox", { name: "Search and commands" }).waitFor();
    // Enter runs what is typed for, though the chats found for the words before stand first in the
    // list until the answer is there: it opened the first of those chats.
    await typeAtOnce(page.getByRole("combobox", { name: "Search and commands" }), "new chat", {
      key: "Enter",
    });
    await current.waitFor({ state: "detached" });
    await page.keyboard.press("Control+1");
    await current.waitFor();
    // Faster than Search is drawn, words and Enter run what they find once it is found; until 26
    // December 2026 that Enter was lost. Enter alone runs nothing: nobody has seen the list yet.
    assert.equal(
      await enterAtOnce(page, "new chat"),
      true,
      "Search was drawn before the test typed",
    );
    await current.waitFor({ state: "detached" });
    await page.locator(".command-palette").waitFor({ state: "detached" });
    const drawn = page.locator("dialog.command-palette[open]:not([data-waits])");
    for (const typed of [[""], ["sidebar", "sidebars", "sidebar"]]) {
      assert.equal(await enterAtOnce(page, ...typed), true, "Search was drawn before that");
      await drawn.waitFor();
      await page.waitForTimeout(300);
      assert.equal(await drawn.count(), 1, "an Enter from before what is typed now ran something");
      assert.equal(await current.count(), 0, "Enter in Search opened a chat nobody asked for");
      await page.keyboard.press("Escape");
      await drawn.waitFor({ state: "detached" });
    }
    await page.keyboard.press("Control+1");
    await current.waitFor();
    // Ctrl+N opens New chat and Ctrl+1 to Ctrl+9 open the sidebar's chats in their order.
    await page.keyboard.press("Control+n");
    await current.waitFor({ state: "detached" });
    await page.keyboard.press("Control+9");
    assert.equal(await current.count(), 0, "Ctrl+9 opened a chat the sidebar does not show");
    await page.keyboard.press("Control+1");
    await current.waitFor();
    assert.equal(await current.getAttribute("aria-keyshortcuts"), "Control+1 Meta+1");

    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await page.goto(`${url}/?preview=thinking`);
    await page.locator('[data-test-phase="live"]').waitFor();
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      window.__chatFrames = 0;
    });
    await page.waitForTimeout(250);
    assert.ok(await page.evaluate(() => window.__chatFrames > 0), "active marks never animate");
    // Every live indicator: the mark that breathes on the working line, and the sidebar's loader.
    // That an agent works is said once in a place, so no other mark of it moves.
    const live = ".chat-working-mark, .g-loader";
    assert.deepEqual(
      await page.evaluate(() =>
        [
          ".chat-working-mark",
          ".chat-row .g-loader",
          ".g-agent-mark:not([data-state=idle], .g-model-mark)",
        ].map((which) => document.querySelectorAll(which).length),
      ),
      [1, 1, 0],
      "that an agent works is not said once in the chat and once in the sidebar",
    );
    await page.locator(live).evaluateAll((nodes) => {
      for (const node of nodes) node.style.display = "none";
    });
    await page.waitForTimeout(150);
    assert.equal(await framesAtRest(page), 0, "offscreen marks still animate");
    await page.locator(live).evaluateAll((nodes) => {
      for (const node of nodes) node.style.removeProperty("display");
    });
    await page.waitForTimeout(100);
    await hideWindow(page, true);
    assert.equal(await framesAtRest(page), 0, "hidden document still animates");

    // A plan waiting for review: the plan as prose, Accept plan, and Request changes, which
    // declines the plan with the note inside the refusal, so the agent keeps planning with it. The rest of the
    // card (edits, the keyboard, the look) is check-plan.mjs's.
    await page.goto(`${url}/?preview=plan`);
    const plan = page.locator('[data-kind="plan-approval"]').first();
    await plan.waitFor();
    await plan.getByRole("heading", { name: "Keep the active chat visible" }).waitFor();
    assert.equal(await plan.getByRole("button", { name: "Allow once" }).count(), 0);
    await plan.getByRole("button", { name: "Request changes" }).click();
    const note = plan.getByLabel("What should change?");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA");
    await note.fill("Also keep the scroll position when switching projects.");
    await plan.getByRole("button", { name: "Send back" }).click();
    await page
      .locator('[data-kind="plan-approval"][data-resolved="true"]')
      .first()
      .getByText("Sent back with your note.")
      .waitFor();
    await page
      .getByText("Also keep the scroll position when switching projects.")
      .first()
      .waitFor();
    await page.goto(`${url}/?preview=plan`);
    await page
      .locator('[data-kind="plan-approval"]')
      .first()
      .getByRole("button", { name: "Accept plan" })
      .click();
    await page.getByText("Plan accepted.").first().waitFor();
    await planAndBuild(page);
    await liveReasoning(page);

    await page.setViewportSize({ width: 960, height: 640 });
    await page.goto(`${url}/?preview=permission`);
    await page.locator('[data-test-phase="live"]').waitFor();
    const permission = await page.evaluate(async () => {
      const { readTranscript } = await import("/src/lib/smokePage.ts");
      return readTranscript().map((segment) => ({
        prompt: segment.prompt,
        items: segment.items,
        actionable: segment.views
          .filter((item) => item.kind === "permission")
          .every((item) => item.element.isConnected),
      }));
    });
    assert.ok(
      permission.some(
        (segment) =>
          segment.prompt && segment.items.includes("permission:open") && segment.actionable,
      ),
      "native smoke reader must associate the docked permission with its turn and live controls",
    );
    assert.equal(
      await page.evaluate(() => document.body.scrollWidth > innerWidth),
      false,
      "minimum window overflows",
    );
    await page.screenshot({ path: resolve(out, `${engine}-minimum-window.png`) });
    assert.deepEqual(errors, [], "browser errors");
    // Recreate a reopened chat whose scroll height is final before its last row mounts.
    await page.setContent(`
      <div data-testid="transcript">
        <div data-testid="virtual-transcript" data-row-count="2">
          <div data-row-key="prompt" data-index="0">
            <div data-test-segment-key="last" data-test-kind="turn" data-test-stop-reason="interrupted">
              <div data-testid="item" data-test-kind="user">Start</div>
            </div>
          </div>
        </div>
      </div>`);
    const interrupted = await page.evaluate(async () => {
      const { readFullTranscript } = await import("/src/lib/smokePage.ts");
      const list = document.querySelector('[data-testid="virtual-transcript"]');
      const answer = list.firstElementChild.cloneNode(true);
      answer.dataset.index = "1";
      answer.dataset.rowKey = "reply";
      const item = answer.querySelector('[data-testid="item"]');
      item.dataset.testKind = "message";
      item.textContent = "Working on it";
      const reading = readFullTranscript();
      for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
      list.append(answer);
      return (await reading).map((turn) => [turn.stopReason, ...turn.items]);
    });
    assert.deepEqual(interrupted, [["interrupted", "message"]]);
    console.log(
      `${engine}: ${QUEUE_CASES.length} queue waits with their actions, recorded transcripts, idle prompt boundary and native smoke traversal, bounded 500-turn history and 1,000-tool turn, prepend/append anchors, draft/disclosure/focus retention, clipboard/folding/diff controls, motion and minimum window passed`,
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
} catch (error) {
  // A page that never loads may be the dev server's doing (a reload, a failed transform): say
  // what it said last.
  if (server.said()) console.error(`The dev server's last output:\n${server.said()}`);
  throw error;
} finally {
  server.close();
}
