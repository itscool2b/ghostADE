/**
 * Nothing on screen restarts by itself (owner, 28 December 2026: the empty chat's drawing kept
 * "spamming itself" at every change of its agent's status). The whole window stands over an empty
 * chat and over a full one (src/dev/calmPreview.tsx), and one thing at a time is said to it: the
 * agent stops, starts, is ready, is being stopped; the window joins the chat again, in the middle of
 * a turn too; Settings covers the chats and goes; a message waits; a turn begins, goes on and ends.
 * After each, every part of the window that had no part in it must be the same element, in the same
 * place, with nothing playing in it, in every frame.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

/** Says how the agent is, and may change with it: the header's words, the chat's row, Send or Stop. */
const SAYS = [
  '[data-testid="chat-status"]',
  ".chat-row-title",
  ".chat-row-status",
  ".chat-row-time",
  '[data-testid="dashboard-button"]',
  ".chat-composer-actions > :last-child",
  '[data-testid="queued-prompts"]',
];
/** Moves for as long as it stands: the working line's mark, its words and its sheen. */
const LIVES = [".chat-working *", ".g-loader", ".g-loader *"];

/** Puts the watcher into the page. */
function watcher([says, lives]) {
  const name = (node) => {
    const own = [...node.classList].slice(0, 2).join(".");
    const id = node.dataset?.testid ? `[${node.dataset.testid}]` : "";
    return `${node.tagName.toLowerCase()}${own ? `.${own}` : ""}${id}`;
  };
  const within = (node, list) => list.some((one) => node.closest(one));
  // What a closed menu holds is not on screen. Asking where it is would even start its entrances.
  const seen = (node) =>
    !node.parentElement?.closest("svg") &&
    node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
    node.getClientRects().length > 0;
  const place = (node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x, y, width, height];
  };
  /**
   * Does one thing and looks at every frame until `ms` after it. `grows` is the log a turn writes
   * into: rows may come there and move those before them up, and each may arrive once. `also` may
   * change with this one thing, and `lower` only its height.
   */
  window.calmly = async (act, { ms = 450, grows = false, also = [], lower = "none" } = {}) => {
    const root = document.getElementById("root");
    const there = new Set(root.querySelectorAll("*"));
    const before = new Map([...there].filter(seen).map((node) => [node, place(node)]));
    const looks = new Map([...before.keys()].map((node) => [node, node.outerHTML]));
    const faults = new Set();
    const inLog = (node) => grows && node.closest('[data-testid="transcript"]') !== null;
    // One that has gone from the page is no longer where a selector would find it.
    const allowed = new Set(
      [...there].filter((node) => within(node, [...says, ...lives, ...also])),
    );
    // The pill with the prompt that is being read stands over the log, and goes as it moves.
    const over = (node) => grows && node.closest(".chat-transcript-shell") !== null && !inLog(node);
    const free = (node) =>
      allowed.has(node) || within(node, says) || within(node, lives) || over(node);
    const logged = new Set([...there].filter((node) => inLog(node)));
    const plays = (node, what) => {
      if (!node.isConnected || !seen(node) || within(node, says) || over(node)) return;
      // What is new may arrive, and what moves for as long as it stands begins once.
      if (!there.has(node) && (inLog(node) || within(node, lives))) return;
      faults.add(`${name(node)} plays ${what}`);
    };
    const known = new Set(document.getAnimations());
    // Watched from the first frame on, for as long as it goes on and a while after it.
    let until = Number.POSITIVE_INFINITY;
    const acting = Promise.resolve(act()).then(() => {
      until = performance.now() + ms;
    });
    let frames = 0;
    while (performance.now() < until || frames < 8) {
      await new Promise(requestAnimationFrame);
      frames += 1;
      for (const animation of document.getAnimations()) {
        if (known.has(animation)) continue;
        known.add(animation);
        // One that was set to its end before this frame has shown nothing of itself.
        if (animation.playState === "running" && !("transitionProperty" in animation))
          plays(animation.effect.target, animation.animationName ?? `"${animation.id}"`);
      }
      for (const [node, was] of before) {
        if (!node.isConnected || free(node)) continue;
        const now = place(node);
        const off = now.map((value, at) => value - was[at]);
        // What grows or goes up is the log; its rows keep their place across it.
        if (inLog(node)) off[1] = off[3] = 0;
        if (node.matches(lower)) off[3] = 0;
        if (off.some((value) => Math.abs(value) >= 0.5))
          faults.add(`${name(node)} moved by ${off.map((v) => Math.round(v * 10) / 10)}`);
      }
    }
    await acting;
    // Made anew: gone from the page, while one that looks the same has come.
    const fresh = [...root.querySelectorAll("*")].filter((node) => !there.has(node) && seen(node));
    const came = new Set(fresh.map((node) => node.outerHTML));
    for (const [node, look] of looks)
      if (!node.isConnected && !free(node) && !within(node, ["svg"])) {
        if (came.has(look)) faults.add(`${name(node)} was made anew`);
        else if (!logged.has(node)) faults.add(`${name(node)} went`);
      }
    return [...faults];
  };
  window.named = ({ effect, animationName, transitionProperty, id }) =>
    `${name(effect.target)} ${animationName ?? transitionProperty ?? id}`;
  /** Once every entrance is over, those that have not begun to show with them. */
  window.rested = async () => {
    for (let still = 0; still < 12; still += 1) {
      await new Promise(requestAnimationFrame);
      const comes = ({ playState, effect }) =>
        playState === "running" &&
        effect.getComputedTiming().endTime !== Number.POSITIVE_INFINITY &&
        effect.target.checkVisibility();
      if (document.getAnimations().some(comes)) still = 0;
    }
  };
  /** What goes on playing with nothing going on. */
  window.playing = () =>
    document
      .getAnimations()
      .filter(({ playState, effect }) => playState === "running" && seen(effect.target))
      .map(window.named);
}

async function walk(context, url, chat, out, engine) {
  const page = await context.newPage();
  patience(page);
  const errors = [];
  uncaught(page, errors);
  await page.goto(`${url}/?preview=calm&chat=${chat}&theme=light`);
  await page.getByTestId("composer-input").waitFor();
  if (chat === "calm-empty") await page.getByText("Nothing here yet.").waitFor();
  else await page.getByText("says it in four sentences").waitFor();
  if (chat === "calm-full") {
    // Read back to its first turn: what a reader loaded stays, however often the chat is joined.
    await page.getByTestId("load-earlier").click();
    await page.getByText("Why is the checkout total a cent off?").waitFor();
  }
  await page.evaluate(watcher, [SAYS, LIVES]);
  // Its entrances play once, as it opens; then the page is at rest.
  await page.mouse.move(700, 240);
  await page.evaluate(() => window.rested());
  const calmly = async (what, act, given) => {
    const faults = await page.evaluate(
      ([act, chat, given]) =>
        window.calmly(new Function("chat", `return (${act})(chat)`).bind(null, chat), given),
      [String(act), chat, given ?? {}],
    );
    assert.deepEqual(faults, [], `${engine}, ${chat}: ${what}`);
  };
  const status = (value) => `(chat) => window.calm.status(chat, "${value}")`;
  const turn = (value) => `(chat) => window.calm.turn(chat, "${value}")`;

  await calmly("nothing was said", "() => {}");
  // The chat is in front and its agent is stopped: it starts by itself after a second.
  await calmly("its agent stopped", status("stopped"), { ms: 1300 });
  await calmly("its agent starts", status("starting"));
  await calmly("its agent is ready", status("ready"));
  await calmly("it is joined again", "(chat) => window.calm.lose(chat)");
  // Refused once, it is asked for again after a second, and shows nothing of it.
  await calmly("it is refused once", "(chat) => window.calm.lose(chat, 1)", { ms: 1500 });
  assert.deepEqual(await page.evaluate(() => window.playing()), [], `${chat}: at rest`);
  // Words make the message box grow and shrink again, a line at a time, as dictated ones do.
  const words = (lines) => `async () => {
    const box = document.querySelector('[data-testid="composer-input"]');
    const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    for (const count of ${JSON.stringify(lines)}) {
      set.call(box, Array.from({ length: count }, (_, at) => "Line " + at).join("\\n"));
      box.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((done) => setTimeout(done, 60));
    }
  }`;
  if (chat === "calm-empty")
    await calmly("words are written", words([1, 2, 3, 4, 5, 6, 3, 0]), {
      also: [".chat-dock"],
      // The log gives the box its room; what stands in it stays where it is.
      lower: '.chat-transcript-shell, .chat-transcript-frame, [data-testid="transcript"]',
    });

  // Settings over the chats and back. While it is there nothing of the chat is on screen.
  await page.locator(".chat-sidebar-settings").click();
  await page.locator(".settings-back").waitFor();
  const back = await page.evaluate(async () => {
    const known = new Set(document.getAnimations());
    const played = new Set();
    document.querySelector(".settings-back").click();
    const until = performance.now() + 450;
    while (performance.now() < until) {
      await new Promise(requestAnimationFrame);
      for (const animation of document.getAnimations())
        if (
          !known.has(animation) &&
          animation.playState === "running" &&
          !("transitionProperty" in animation)
        )
          played.add(window.named(animation));
    }
    return [...played];
  });
  assert.deepEqual(back, [], `${engine}, ${chat}: back from Settings`);
  await page.screenshot({ path: resolve(out, `${engine}-${chat}.png`) });

  // The Changes pane reads the folder again at every change of the agent's status. What it shows
  // stays while it does: its drawing in one chat, its files and an open one in the other.
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  if (chat === "calm-empty") await page.getByText("No file changes since").waitFor();
  else await page.getByRole("table", { name: "File line changes" }).waitFor();
  await page.evaluate(() => window.rested());
  const again = `() => document.querySelector('[aria-label="Refresh changes"]').click()`;
  await calmly("its changes are read again", again, { ms: 600 });
  await calmly("its agent starts beside its changes", status("starting"), { ms: 600 });
  await calmly("and is ready beside them", status("ready"), { ms: 600 });
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.locator(".changes-panel").waitFor({ state: "detached" });
  await page.evaluate(() => window.rested());

  // A turn: what is new comes once, and what was there stays what it is.
  const grows = { grows: true };
  const line = () =>
    page.evaluate(() => {
      const log = document.querySelector('[data-testid="transcript"]').getBoundingClientRect();
      const line = document.querySelector(".chat-now, .chat-working").getBoundingClientRect();
      return [line.left - log.left, line.height].map(Math.round);
    });
  if (chat === "calm-full") {
    await calmly("a turn begins", turn("begin"), grows);
    await calmly("it thinks", turn("think"), grows);
    await calmly("it is joined again while it thinks", "(chat) => window.calm.lose(chat)", grows);
    await calmly("it reads", turn("read"), grows);
    await calmly("it answers", turn("say"), grows);
    await calmly("it is joined again while it answers", "(chat) => window.calm.lose(chat)", grows);
    await calmly("it is being stopped", status("cancelling"), { ms: 1300, grows: true });
    await calmly("it goes on after all", status("running"), grows);
    await calmly("the turn ends", turn("end"), grows);
    await calmly("it is joined again after it", "(chat) => window.calm.lose(chat)", grows);
  } else {
    // The first message waits for an agent that starts. One line says so, and becomes the working
    // line where it stands.
    await page.evaluate((chat) => window.calm.turn(chat, "wait"), chat);
    await page.locator(".chat-now").waitFor();
    await page.evaluate(() => window.rested());
    const waiting = await line();
    await page.evaluate((chat) => window.calm.turn(chat, "begin"), chat);
    await page.locator(".chat-working").waitFor();
    assert.equal(
      await page.evaluate(
        () =>
          document.querySelector(".chat-working").closest("[data-row-key]").dataset.reveal ?? null,
      ),
      null,
      `${engine}: the working line takes the other's place, and does not arrive`,
    );
    assert.deepEqual(
      await line(),
      waiting,
      `${engine}: the working line stands where the other stood`,
    );
    await page.evaluate((chat) => window.calm.turn(chat, "say"), chat);
    await page.evaluate((chat) => window.calm.turn(chat, "end"), chat);
  }

  // The row under the message: what joins Send makes room for itself, and nothing jumps.
  // Stop takes Send's place where that stood.
  const slid = await page.evaluate(async (chat) => {
    const found = new Set();
    window.calm.turn(chat, "begin");
    for (let frame = 0; frame < 20; frame += 1) {
      await new Promise(requestAnimationFrame);
      for (const animation of document.getAnimations())
        if (animation.id === "room" && animation.effect.target.closest(".chat-composer"))
          found.add(window.named(animation));
    }
    return [...found];
  }, chat);
  assert.deepEqual(slid, [], `${engine}: Stop comes in Send's place`);
  await page.getByTestId("composer-stop").waitFor();
  await page.waitForTimeout(400);
  await page.getByTestId("composer-input").evaluate((box) => box.focus());
  // Asked before a frame is drawn: the window has changed by then, and WebKit counts a glide's time
  // from here, so on a slow Mac the first frame can come when it is over.
  const glides = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="composer-input"]');
    const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    set.call(box, "And the refunds");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    return document
      .getAnimations()
      .filter(({ id }) => id === "room")
      .map(({ effect }) => effect.target.className);
  });
  assert.ok(glides.length > 1, `${engine}: the row's controls make room for Send, not ${glides}`);

  // Folded, the sidebar keeps a mark for each chat at work, and as many as its height holds. One
  // that changes leaves the others turning as they were.
  if (chat === "calm-full") {
    await page.getByTestId("composer-input").fill("");
    await page.evaluate(() => window.calm.status("calm-empty", "running"));
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.locator(".chat-rail .g-loader").nth(1).waitFor();
    await page.evaluate(() => window.rested());
    await calmly("a chat beside it is being stopped", status("cancelling"), {
      also: [".chat-rail > li:last-child *"],
      grows: true,
    });
  }
  assert.deepEqual(errors, [], `${engine}, ${chat}`);
  await page.close();
}

const out = fileURLToPath(new URL("../../../target/calm-browser/", import.meta.url));
await mkdir(out, { recursive: true });
const url = await previewUrl();
for (const [engine, browserType] of checkEngines()) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      colorScheme: "light",
      reducedMotion: "no-preference",
    });
    await Promise.all(
      ["calm-empty", "calm-full"].map((chat) => walk(context, url, chat, out, engine)),
    );
    console.log(
      `${engine}: an empty and a full chat stay as they are through every change around them`,
    );
  } finally {
    await browser.close();
  }
}
