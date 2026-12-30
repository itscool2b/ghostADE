/**
 * Browser fixture evidence for the tour (`?preview=tour`). No native window: the chats, the browser,
 * the device and the shells are stand-ins, and the profile's saved setup lives in the page. One part
 * opens the app itself (`/`), over a shell that is made up (native-shell.mjs).
 *
 * What it holds the tour to, a part at a time, both engines:
 * - `light`, `dark`: it is offered and never starts by itself; every stop (lib/tour/stops.ts) is
 *   flown in order by keys and buttons, the ring on the stop's own control, the ghost and the card
 *   beside it and off the box it is part of, no words under the ghost, its scene playing, its heading
 *   in focus, and the control itself still there to press. Once home, the window is as it was. In
 *   `light` no worktree saved a command, so the stop at Run is passed over and still counts as seen.
 * - `rules`: the owner's rule that every control of the sidebar and of the chat's header has a stop
 *   or a written reason for having none; what is offered to whom; a no is a no.
 * - `tries`: everything a card asks for, done on the real control as a person would, also in a chat
 *   whose agent is stopped: nothing is sent, no agent starts, no chat is made, no shell stays.
 * - `kept`: a draft, a pane, a shell and the open chat are put back, and what a person did stays.
 * - `keys`: Escape belongs to an open list, dialog or field first and never stops an agent, and a key
 *   held down is one press.
 * - `stays`: in the air the keyboard is the tour's, so a second Enter never sends a draft, and after
 *   it the keyboard is back where it was; on the ground nothing moves for words that come later.
 * - `chapters`: one left half way goes on where it was left, a finished one starts over, and the tour
 *   is found again in Settings and in Search.
 * - `trail`: in the air the ghost is the flat logo: its trail comes from behind it and never shows in
 *   its eyes.
 * - `caps`: the keys a card names stand in line with its words, as a Mac has them and as Windows does.
 * - `small`: every stop has room in the smallest window. `still`: with less motion nothing flies.
 * - `once`: every scene plays once and stands at its end without the hand, however long one looks:
 *   nothing in it moves any more but the ghost.
 * - `again`: in the app itself, where Diagnostics and setup take the place of the chats and new ones
 *   come back: the tour is asked for and offers itself once, and so is all else that the app asks of
 *   its chats, a notification's chat and setup's demo.
 *
 * Usage: node scripts/check-tour.mjs [--server URL] [--engines chromium,webkit] [--only tries,keys]
 *        [--at-once 4]
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import AxeBuilder from "./audit.mjs";
import { choose } from "./choose.mjs";
import { takeClock } from "./clock.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { shell } from "./native-shell.mjs";
import { escapeByItself, patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";
import { whatsNewData } from "./whats-new.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
    only: { type: "string" },
    // Its parts share nothing, so they fly side by side: fewer on a small machine.
    "at-once": {
      type: "string",
      default: String(Math.max(1, Math.min(4, availableParallelism() >> 1))),
    },
  },
});
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await previewServer(values.server);
const url = server.url;

/** The stop whose control is only there with `&run`: a worktree that saved a Run command. */
const NEEDS_COMMAND = "run";
/** In the smallest window these two cards go without their scene, so as to keep off their box. */
const COMPACT_WHEN_SMALL = new Set(["agents", "first-message"]);
const LARGE = { width: 1440, height: 900 };
const USUAL = { width: 1280, height: 800 };
const SMALL = { width: 960, height: 640 };
const NOTHING_DONE = { sent: 0, started: 0, stopped: 0, created: 0, shells: 0 };
/** What the tour writes in New chat for you to send (lib/tour/stops.ts). */
const FIRST_PROMPT = "What can you do here?";
/** Whose keys a page draws goes by its user agent, and what the key beside K is called there. */
const SYSTEMS = [
  ["Command", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"],
  ["Control", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"],
];
/** A terminal with words in it. */
const SHELL = ".terminal-panel .xterm-accessibility-tree";
/** Where a terminal asks for the graphics card and there is none, as in WebKit on GitHub's Macs. */
const NO_CARD = "WebGL: context lost.";

/** Runs in the page: where the current stop's ring, ghost, card and control are. */
function measure() {
  const box = (node) => {
    if (!node) return null;
    const { left, top, right, bottom } = node.getBoundingClientRect();
    return { left, top, right, bottom };
  };
  const inside = ({ left, top, right, bottom }) =>
    left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
  const card = document.querySelector('[data-testid="tour-card"]');
  const stop = card?.dataset.stop ?? null;
  let control = null;
  // Of several with the name (the speaker under every answer) the first one in view is the stop.
  for (const node of document.querySelectorAll(`[data-tour="${card?.dataset.target ?? stop}"]`)) {
    const host = node.closest("summary, button") ?? node;
    const at = host.getBoundingClientRect();
    if (at.width <= 0 || at.height <= 0) continue;
    if (inside(at)) {
      control = host;
      break;
    }
    control ??= host;
  }
  const whole = control?.closest(".new-chat-card, .chat-composer, .chat-header, .chat-sidebar");
  const pane = control?.closest(".chat-main");
  const middle = control?.getBoundingClientRect();
  const under =
    middle &&
    document.elementFromPoint(middle.left + middle.width / 2, middle.top + middle.height / 2);
  const ghost = document.querySelector('[data-testid="tour-ghost"]');
  // What the ghost lies on that can be read or pressed: every line and every icon seen in its place.
  const on = [];
  const spot = ghost?.getBoundingClientRect();
  const meets = (node, { left, top, right, bottom }) => {
    if (!spot) return false;
    const [x0, x1] = [Math.max(left, spot.left), Math.min(right, spot.right)];
    const [y0, y1] = [Math.max(top, spot.top), Math.min(bottom, spot.bottom)];
    if (x1 - x0 <= 0.5 || y1 - y0 <= 0.5) return false;
    return document.elementsFromPoint((x0 + x1) / 2, (y0 + y1) / 2).includes(node);
  };
  const range = document.createRange();
  const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) {
    const node = words.currentNode.parentElement;
    const said = words.currentNode.data.trim();
    if (!said || node.closest(".tour, script, style")) continue;
    range.selectNodeContents(words.currentNode);
    if ([...range.getClientRects()].some((line) => meets(node, line))) on.push(said.slice(0, 40));
  }
  for (const node of document.querySelectorAll("svg, img, button, input, textarea, canvas")) {
    if (node.closest(".tour") || !meets(node, node.getBoundingClientRect())) continue;
    on.push(
      `<${node.localName} ${node.getAttribute("aria-label") ?? node.className?.baseVal ?? ""}>`,
    );
  }
  const ring = document.querySelector(".tour-ring");
  const scene = card?.querySelector(".scene");
  const step = card?.querySelector(".tour-step");
  // The keys its words name: how far each stands off the middle of the words in its line.
  const ask = step?.querySelector(".tour-ask");
  const said = [...(ask?.childNodes ?? [])].flatMap((node) => {
    if (node.nodeType !== Node.TEXT_NODE) return [];
    range.selectNodeContents(node);
    return [...range.getClientRects()];
  });
  const keys = [...(ask?.querySelectorAll(".g-keycap") ?? [])].map((cap) => {
    const at = cap.getBoundingClientRect();
    const off = said.map((line) => (at.top + at.bottom - line.top - line.bottom) / 2);
    return {
      key: (cap.querySelector(".g-keycap-name") ?? cap).textContent,
      off: off.sort((a, b) => Math.abs(a) - Math.abs(b))[0],
    };
  });
  const layer = document.querySelector('[data-testid="tour"]');
  const logo = document.querySelector(".chat-sidebar-footer-logo");
  const shown = (selector) => {
    const node = document.querySelector(selector);
    return node ? getComputedStyle(node).opacity : null;
  };
  return {
    stop,
    title: card?.querySelector("h2")?.textContent ?? null,
    progress: card?.querySelector("progress")?.value ?? null,
    count: card?.querySelector(".tour-count")?.textContent?.replace(/\s+/g, " ") ?? null,
    focused: document.activeElement === card?.querySelector("h2"),
    asks: step && { words: step.textContent, done: step.hasAttribute("data-done"), keys },
    scene: scene ? scene.getBoundingClientRect().height : 0,
    card: box(card),
    side: card?.dataset.side ?? null,
    ring: ring?.hasAttribute("data-shown") ? box(ring) : null,
    rings: document.querySelectorAll(".tour-ring").length,
    ghost: box(ghost),
    ghostOn: on,
    control: box(control),
    whole: box(whole),
    pane: box(pane),
    // What a press in its middle would reach: the control, and not the tour.
    pressable: Boolean(under && (control.contains(under) || under.contains(control))),
    view: { width: innerWidth, height: innerHeight },
    layer: layer && {
      background: getComputedStyle(layer).backgroundColor,
      pointer: getComputedStyle(layer).pointerEvents,
    },
    logo: logo && { box: box(logo), visibility: getComputedStyle(logo).visibility },
    // The project's actions named by the tour, which else show only under the hand.
    plus: shown(".chat-project-heading > .chat-project-new"),
    menu: shown(".chat-project-heading > .chat-project-menu"),
  };
}

/**
 * Keeps what every card says of the count from the moment it stands, in `tourCounts`, and how many
 * times the tour's offer came, in `tourOffers`, and came into view, in `tourEntrances`.
 */
function counting() {
  const said = new Map();
  const offers = new Set();
  window.tourCounts = () => [...said.values()];
  window.tourOffers = () => offers.size;
  let entrances = 0;
  window.tourEntrances = () => entrances;
  document.addEventListener(
    "animationstart",
    ({ target, animationName }) => {
      if (animationName === "tour-card-in" && offers.has(target)) entrances += 1;
    },
    true,
  );
  new MutationObserver(() => {
    for (const offer of document.querySelectorAll('[data-testid="tour-offer"]')) offers.add(offer);
    for (const card of document.querySelectorAll('[data-testid="tour-card"][data-placed]')) {
      const [count, title] = [".tour-count", "h2"].map((it) => card.querySelector(it)?.textContent);
      if (!said.has(card)) said.set(card, { title, counts: [] });
      const { counts } = said.get(card);
      if (counts.at(-1) !== count) counts.push(count);
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["data-placed", "data-testid"],
  });
}

/**
 * Gives the page `tourRests(find)`: what the tour measures, and where the part is that `find` finds,
 * once that part, the card and the ghost have kept their places. A pane glides in, and what stood
 * there gets off it, however long a frame takes here: until 27 December 2026 that was looked at 600
 * ms after the pane came, when a busy machine was still at it.
 */
function resting() {
  const corners = (node) => {
    const { left, top, right, bottom } = node?.getBoundingClientRect() ?? {};
    return { left, top, right, bottom };
  };
  const named = (name) => document.querySelector(`[data-testid="${name}"]`);
  window.tourRests = async (find) => {
    const began = performance.now();
    let [last, since, frames] = ["", began, 0];
    // Longer than the tour takes to look at its control again (WATCH_MS, Flight.tsx).
    for (let now = began; frames < 4 || now - since < 200; now = performance.now()) {
      if (now - began > 10_000) break;
      await new Promise(requestAnimationFrame);
      const places = [named("tour-card"), named("tour-ghost"), find()].map(corners);
      const here = JSON.stringify(places);
      frames += 1;
      if (here !== last) [last, since, frames] = [here, performance.now(), 0];
    }
    return { state: window.tourMeasure(), box: corners(find()) };
  };
}

const apart = (a, b) =>
  a.left >= b.right || a.right <= b.left || a.top >= b.bottom || a.bottom <= b.top;

/** The fixture in a page of its own, with what a person does in it. */
async function visit(browser, label, { look = {}, fixture = "" } = {}) {
  const context = await browser.newContext({ viewport: LARGE, colorScheme: "light", ...look });
  const page = await context.newPage();
  patience(page, 15000);
  await page.addInitScript({ content: `window.tourMeasure = ${measure};` });
  await page.addInitScript(counting);
  await page.addInitScript(resting);
  const errors = [];
  let bare = false;
  uncaught(page, errors);
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const words = message.text();
    bare ||= words === NO_CARD;
    // The terminal then prints the empty log of its shader and is drawn without the card (xterm.ts).
    if (bare && (words === NO_CARD || words === "null")) return;
    errors.push(words);
  });
  const what = (text) => `${label}: ${text}`;
  const card = page.getByTestId("tour-card");
  const self = {
    context,
    page,
    what,
    card,
    tour: page.getByTestId("tour"),
    offer: page.getByTestId("tour-offer"),
    chooser: page.getByTestId("tour-topics"),
    next: page.getByTestId("tour-next"),
    /** A control by the name the tour has for it. */
    control: (name) => page.locator(`[data-tour="${name}"]`),
    /** The fixture anew, for a profile that has walked nothing yet unless it is the same one. */
    open: async (query, { same = false } = {}) => {
      if (!same && page.url().startsWith(url)) await page.evaluate(() => localStorage.clear());
      await page.goto(`${url}/?preview=tour${query}`);
      await page.waitForFunction(() => window.tourFixture !== undefined);
    },
    /** Search, by its keys, and the first thing it finds for some words. */
    search: async (words) => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("combobox", { name: "Search and commands" }).fill(words);
      await page.keyboard.press("Enter");
    },
    stops: () => page.evaluate(() => window.tourFixture.stops),
    topics: () => page.evaluate(() => window.tourFixture.topics),
    seen: () => page.evaluate(() => window.tourFixture.seen()),
    acts: () => page.evaluate(() => window.tourFixture.acts()),
    chat: () =>
      page.evaluate(
        () => document.querySelector('[data-testid="chat-view"]')?.dataset.testChatId ?? null,
      ),
    /** The first prompt stands in New chat's box, whole. */
    example: () =>
      page.waitForFunction(
        (words) => document.querySelector('[data-testid="new-chat-message"]')?.value === words,
        FIRST_PROMPT,
      ),
    /** The tour stands at a stop: the card is in, the ghost is down and the ring is on. */
    at: async (stop) => {
      try {
        await page.waitForFunction((want) => {
          const placed = document.querySelector('[data-testid="tour-card"][data-placed]');
          return (
            placed !== null &&
            (want === null || placed.dataset.stop === want) &&
            !document.querySelector('[data-testid="tour-ghost"][data-flying]') &&
            document.querySelector(".tour-ring[data-shown]") !== null &&
            placed.getAnimations().every((animation) => animation.playState !== "running")
          );
        }, stop);
      } catch {
        const now = await page.evaluate(measure);
        assert.fail(what(`the tour did not come to ${stop}: it is at ${now.stop}`));
      }
    },
    /** The same, with everything measured once it keeps still (New chat's agents arrive late). */
    stand: async (stop) => {
      await self.at(stop);
      let state;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        state = await page.evaluate(measure);
        const { ring, control, ghostOn } = state;
        if (
          ring &&
          control &&
          ghostOn.length === 0 &&
          ["left", "top", "right", "bottom"].every((edge) => {
            const out = Math.abs(ring[edge] - control[edge]);
            return out >= 2 && out <= 6;
          })
        )
          break;
        await page.waitForTimeout(80);
      }
      return state;
    },
    asks: () => page.evaluate(measure).then((state) => state.asks),
    /** What the card asks for has been done, and it says so. */
    did: async (stop) => {
      await page
        .locator(`[data-testid="tour-card"][data-stop="${stop}"] .tour-step[data-done]`)
        .waitFor()
        .catch(() => assert.fail(what(`${stop}: doing what it asks is not seen as done`)));
    },
    take: async (topic) => {
      await self.chooser.waitFor();
      await page.getByTestId(`tour-topic-${topic}`).click();
    },
    /** From the stop it stands at on to another one, by the keyboard. */
    until: async (stop) => {
      for (let step = 0; step < 14; step += 1) {
        await self.at(null);
        const now = await card.getAttribute("data-stop");
        if (now === stop) return;
        await card.locator("h2").focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(
          (before) => document.querySelector('[data-testid="tour-card"]')?.dataset.stop !== before,
          now,
        );
      }
      assert.fail(what(`the tour never came to ${stop}`));
    },
    gone: () => self.tour.waitFor({ state: "detached" }),
    leave: async () => {
      await card.getByRole("button", { name: "End tour" }).click();
      await self.gone();
    },
    done: async () => {
      await self.chooser.getByRole("button", { name: "Done" }).click();
      await self.gone();
    },
    audit: async (text) =>
      assert.deepEqual(
        (await new AxeBuilder({ page }).include('[data-testid="tour"]').analyze()).violations,
        [],
        what(text),
      ),
    /** Nothing went wrong on the page meanwhile, and no card changed its count while it stood. */
    close: async () => {
      assert.deepEqual(errors, [], what("no page errors"));
      const cards = await page.evaluate(() => window.tourCounts());
      assert.deepEqual(
        cards.filter(({ counts }) => counts.length > 1),
        [],
        what("a card says one count"),
      );
      await context.close();
    },
  };
  if (fixture) await self.open(fixture);
  return self;
}

/** What holds at every stop, in any window. */
function holds(state, what) {
  const { stop, control, ring, view } = state;
  assert.ok(state.title && state.title.length > 2, what(`${stop} has a heading`));
  assert.equal(state.focused, true, what(`${stop}: its heading has focus`));
  assert.ok(control, what(`${stop}: its control is on screen`));
  assert.equal(state.rings, 1, what(`${stop}: one ring`));
  assert.ok(ring, what(`${stop}: the ring shows`));
  // The ring is on the stop's own control, a few pixels out all round.
  for (const [edge, sign] of [
    ["left", -1],
    ["top", -1],
    ["right", 1],
    ["bottom", 1],
  ]) {
    const out = (ring[edge] - control[edge]) * sign;
    assert.ok(out >= 2 && out <= 6, what(`${stop}: ring ${edge} is ${out}px out`));
  }
  for (const part of ["card", "ghost"]) {
    const at = state[part];
    assert.ok(at.left >= 0 && at.top >= 0, what(`${stop}: the ${part} is in the window`));
    assert.ok(at.right <= view.width, what(`${stop}: the ${part} is not cut at the right`));
    assert.ok(at.bottom <= view.height, what(`${stop}: the ${part} is not cut at the foot`));
    assert.ok(apart(at, control), what(`${stop}: the ${part} leaves its control in view`));
  }
  assert.ok(apart(state.card, state.ghost), what(`${stop}: the card is not under the ghost`));
  // A control is explained with the box it is a part of: a message box, the header, the sidebar.
  if (state.whole)
    assert.ok(apart(state.card, state.whole), what(`${stop}: the card is off the whole box`));
  assert.deepEqual(state.ghostOn, [], what(`${stop}: the ghost lies on no words`));
  // Over or under its control a card stays in that control's pane, and off the sidebar.
  if (state.pane && ["above", "below"].includes(state.side)) {
    assert.ok(state.card.left >= state.pane.left, what(`${stop}: the card is off the sidebar`));
    assert.ok(state.card.right <= state.pane.right, what(`${stop}: the card is in its pane`));
  }
  assert.equal(state.pressable, true, what(`${stop}: its control can be pressed`));
  assert.equal(state.logo.visibility, "hidden", what(`${stop}: one ghost is out, and not two`));
  inLine(state, what);
}

/** The keys a card names stand in the middle of its words, and all at one height. */
function inLine({ stop, asks }, what) {
  const keys = asks?.keys ?? [];
  const off = keys.map((key) => key.off);
  assert.ok(
    off.every((far) => Math.abs(far) <= 1 && Math.abs(far - off[0]) <= 0.5),
    what(`${stop}: a key stands off its line: ${keys.map((key) => `${key.key} ${key.off}px`)}`),
  );
}

/* ---------------------------------------------------------------------------- the parts */

/**
 * Offered, then flown whole, by the keyboard and the buttons, in one appearance. Without a saved
 * command one stop has no control here.
 */
async function flight(browser, label, look, command) {
  const t = await visit(browser, label, { look, fixture: command ? "&offer&run" : "&offer" });
  const shown = (stop) => command || stop !== NEEDS_COMMAND;
  const { page, what, offer, chooser, next } = t;

  // Offered, never started: the card waits over the ghost on the sidebar's logo.
  await offer.waitFor();
  const [stops, topics] = [await t.stops(), await t.topics()];
  assert.deepEqual(
    topics.map((topic) => topic.id),
    ["intro", "agents", "tools", "organize"],
  );
  assert.deepEqual(topics[0].stops, ["projects", "new-chat", "agents", "first-message", "search"]);
  assert.ok(stops.length >= 10, what("the registry reached the page"));
  assert.equal(await offer.getByRole("heading").textContent(), "Take a quick tour?");
  await page.waitForTimeout(1200);
  assert.equal(await t.card.count(), 0, what("no flight by itself"));
  assert.deepEqual(await t.seen(), [], what("looking at the offer saves nothing"));
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest(".tour") === null),
    true,
    what("an offer does not take the keyboard"),
  );
  const waiting = await page.evaluate(measure);
  assert.equal(waiting.logo.visibility, "hidden", what("the ghost stands in for its logo"));
  for (const edge of ["left", "right"])
    assert.ok(
      Math.abs(waiting.ghost[edge] - waiting.logo.box[edge]) <= 1,
      what(`the ghost sits exactly on its logo (${edge})`),
    );
  assert.equal(waiting.layer.pointer, "none", what("the layer takes no clicks"));
  assert.match(waiting.layer.background, /rgba\(0, 0, 0, 0\)|transparent/, what("no fill"));
  await t.audit("the offer");
  assert.equal(await page.evaluate(() => window.tourOffers()), 1, what("it is offered once"));
  const entrances = await page.evaluate(() => window.tourEntrances());
  assert.ok(entrances <= 1, what(`the offer comes into view once, and not ${entrances} times`));

  await offer.getByRole("button", { name: "Take the tour" }).click();
  const flown = [];
  for (const topic of topics) {
    if (topic.id !== "intro") await t.take(topic.id);
    const expected = topic.stops.filter(shown);
    for (const [at, stop] of expected.entries()) {
      const state = await t.stand(stop);
      flown.push(state.stop);
      holds(state, what);
      assert.equal(state.progress, at + 1, what(`${stop}: progress follows the current stop`));
      // From the first card on, the count leaves out the stop this chat has no control for.
      assert.equal(
        state.count,
        `${at + 1} of ${expected.length}`,
        what(`${stop}: the count is of the stops it can show`),
      );
      assert.ok(state.scene >= 120, what(`${stop}: its scene plays at the card's head`));
      if (stop === "projects")
        assert.equal(state.plus, "1", what("projects: the plus its card names shows"));
      if (stop === "project-page") {
        assert.equal(state.plus, "1", what("project-page: the plus shows"));
        assert.equal(state.menu, "1", what("project-page: the menu arrow is visible"));
        assert.ok(
          await page.locator("[data-tour-on] > .chat-project-menu").isVisible(),
          what("project-page: the ring includes the menu arrow"),
        );
      }
      if (stop === "attachments") {
        // The receipt's ring goes round its number. It went through the first digit.
        const [before, after] = await page.locator(".scene-picture > svg").evaluate((svg) => {
          const ring = svg.querySelector("rect").getBBox();
          const number = svg.querySelector("rect").previousElementSibling.getBBox();
          return [number.x - ring.x, ring.x + ring.width - number.x - number.width];
        });
        assert.ok(
          Math.min(before, after) >= 2,
          what(`attachments: the ring leaves its number ${before} and ${after} of room`),
        );
      }
      if (at === 0 || at === 7) await t.audit(`the card at ${stop}`);
      if (at === 2 && topic.id === "intro") {
        // Back and forward again by the arrow keys.
        await page.keyboard.press("ArrowLeft");
        await t.at(expected[1]);
        await page.keyboard.press("ArrowRight");
        await t.at(expected[2]);
      }
      if (at === expected.length - 1) {
        assert.equal(await next.textContent(), "Topics");
        await next.click();
      } else if (stop === "first-message" || at % 3 === 2) await next.click();
      else await page.keyboard.press(at % 3 === 0 ? "Enter" : "ArrowRight");
    }
    await chooser.waitFor();
    await page.waitForFunction(
      () => document.activeElement === document.querySelector('[data-testid="tour-topics"] h2'),
    );
    assert.match(
      await page.getByTestId(`tour-topic-${topic.id}`).textContent(),
      /Finished/,
      what(`${topic.id}: the chooser says it is finished`),
    );
    if (topic.id === "intro") {
      assert.deepEqual(await t.seen(), topic.stops, what("the introduction stands on its own"));
      await page.waitForTimeout(700);
      await t.audit("the topic chooser");
    }
  }
  await t.done();
  assert.deepEqual(flown, stops.filter(shown), what("every stop was flown in order"));
  // Finished: every stop reached is saved, with the one this chat had no control for.
  assert.deepEqual([...(await t.seen())].sort(), [...stops].sort(), what("the flight is saved"));
  assert.equal(
    await page
      .locator(".chat-sidebar-footer-logo")
      .evaluate((node) => getComputedStyle(node).visibility),
    "visible",
    what("the ghost is home: the logo shows again"),
  );
  // What the window showed before the flight is back, and it only ever looked.
  assert.equal(await page.getByTestId("new-chat").count(), 0, what("New chat is put away"));
  assert.equal(await t.chat(), null, what("no chat is left open"));
  assert.equal(await page.locator("[data-tour-on]").count(), 0, what("no control is still marked"));
  assert.deepEqual(await t.acts(), NOTHING_DONE, what("flying past everything does nothing"));
  await t.close();
}

/** Who is offered what, and that no control is left out. */
async function rules(browser, label) {
  const t = await visit(browser, label, { fixture: "&open&loose&computers=studio:ready" });
  const { page, what, offer, chooser, next } = t;
  const stops = await t.stops();

  // The rule: every control of the sidebar and the header is toured, or says why not.
  await page.getByTestId("chat-header").waitFor();
  await t.control("composer").waitFor();
  await page.getByTestId("computer-row").waitFor();
  const untoured = await page.evaluate(() => {
    const reasons = window.tourFixture.notToured;
    const controls = [
      ...document.querySelectorAll(
        ".chat-nav-actions button, .chat-section-label button, .chat-sidebar-toggle, " +
          ".chat-project-heading > button, .chat-see-all, " +
          ".chat-sidebar-footer button, .chat-sidebar-footer summary, " +
          ".chat-header-controls > *",
      ),
    ];
    const missing = [];
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (control.closest("[data-tour]") || control.querySelector("[data-tour]")) continue;
      // A menu's panel is reached through its button, which is the control.
      if (control.closest("details") && !control.matches("summary, details")) continue;
      const key =
        control.getAttribute("data-testid") ??
        control.getAttribute("aria-label") ??
        control.querySelector("[data-testid]")?.getAttribute("data-testid") ??
        control.className;
      if (!(key in reasons)) missing.push(key);
    }
    return { missing, counted: controls.length };
  });
  assert.ok(untoured.counted >= 10, what("the controls were found"));
  assert.deepEqual(
    untoured.missing,
    [],
    what(
      "a control has neither a tour stop nor a reason in NOT_TOURED (lib/tour/stops.ts): add data-tour and a stop",
    ),
  );

  // Escape ends a flight, and a flight that was stopped is not offered again.
  await t.open("&go");
  await t.take("intro");
  await t.at("projects");
  await page.keyboard.press("Escape");
  await t.gone();
  assert.deepEqual([...(await t.seen())].sort(), [...stops].sort(), what("stopped means no"));

  // Not now, or Escape at the offer: nothing flies, and the profile is not asked again.
  for (const no of ["Not now", "Escape"]) {
    await t.open("&offer");
    await offer.waitFor();
    if (no === "Escape") await page.keyboard.press("Escape");
    else await offer.getByRole("button", { name: no }).click();
    await t.gone();
    assert.deepEqual([...(await t.seen())].sort(), [...stops].sort(), what(`${no} is saved`));
  }
  await t.open(`&offer&seen=${stops.join(",")}`);
  await page.getByTestId("chat-list").waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await t.tour.count(), 0, what("a profile that saw every stop is left alone"));

  // A stop added since: offered by name, flown alone.
  await t.open(`&offer&seen=${stops.filter((stop) => stop !== "dashboard").join(",")}`);
  await offer.waitFor();
  assert.equal(await offer.getByRole("heading").textContent(), "One more thing to see");
  assert.match(await offer.textContent(), /Dashboard/);
  await offer.getByRole("button", { name: "Show me" }).click();
  const only = await t.stand("dashboard");
  assert.equal(only.count, "1 of 1");
  assert.equal(await next.textContent(), "Done", what("a tour of one stop has no topics to go to"));
  await next.click();
  await t.gone();

  // Straight from setup: the ghost comes in from where setup left it, and asks once it is down.
  await page.addInitScript(() => {
    window.__ghost = [];
    const look = () => {
      const node = document.querySelector('[data-testid="tour-ghost"]');
      if (node) window.__ghost.push(node.getBoundingClientRect().width);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await t.open("&offer&arrive");
  await offer.waitFor();
  const sizes = await page.evaluate(() => window.__ghost);
  const down = await page.evaluate(measure);
  assert.ok(sizes[0] > 80, what(`it begins as large as setup had it (${sizes[0]}px)`));
  assert.ok(
    Math.abs(down.ghost.left - down.logo.box.left) <= 1,
    what("and lands on the sidebar's logo"),
  );

  // A profile without a chat flies what it can; the stops inside a chat stay new.
  await t.open("&offer&nochats");
  await offer.getByRole("button", { name: "Take the tour" }).click();
  const [intro] = await t.topics();
  for (const stop of intro.stops) {
    await t.at(stop);
    await next.click();
  }
  await chooser.waitFor();
  assert.equal(
    await page.getByTestId("tour-topic-tools").isDisabled(),
    true,
    what("tools wait for the first chat"),
  );
  await t.done();
  const kept = await t.seen();
  assert.ok(kept.length >= intro.stops.length, what("Done acknowledges the available topics"));
  assert.ok(!kept.includes("composer") && !kept.includes("browser"), what("chat stops wait"));
  await t.close();
}

/**
 * A pane as the tour leaves it to be looked at: asked for before it is opened, and seen from inside
 * the page once it shows what it is for (`words`) and everything stands. The tour goes on by itself
 * soon after, and on a slow machine a question from out here comes too late. With `press` you press
 * in it, as soon as there is something to press.
 */
const opening = (page, pane, { words = null, press = false } = {}) =>
  page.evaluate(
    async ({ pane, words, press }) => {
      const drawn = (selector) =>
        [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length > 0);
      const there = () =>
        drawn(pane) && (words === null || /\S/.test(drawn(words)?.textContent ?? ""));
      const asked = performance.now();
      while (!there()) {
        if (performance.now() - asked > 15_000) return null;
        await new Promise((done) => setTimeout(done, 20));
      }
      if (press)
        drawn(words ?? pane).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      const rests = await window.tourRests(() => drawn(pane));
      return { ...rests, acts: window.tourFixture.acts() };
    },
    { pane, words, press },
  );

/** The same for what stays until you do something about it. */
const standing = (opened) => opened.evaluate((node) => window.tourRests(() => node));

/** What a try opened can be seen: neither the card nor the ghost is over it. */
function leaves(what, stop, seen) {
  assert.ok(seen, what(`${stop}: what you opened is there to be looked at`));
  const { state, box } = seen;
  assert.equal(state.stop, stop, what(`${stop}: the tour waits while you look at it`));
  for (const part of ["card", "ghost"])
    assert.ok(apart(state[part], box), what(`${stop}: the ${part} is off what you opened`));
}

/**
 * The list of agents opened at its stop: the ghost and the card were beside where it would come, so
 * neither is over it, and neither moves out of its way.
 */
async function openAgents({ page, control, what }) {
  const before = await page.evaluate(measure);
  await control("agents").locator("summary").click();
  const list = control("agents").locator(".chat-popover-panel");
  await list.waitFor();
  await page.waitForFunction(() =>
    /Pick one/.test(document.querySelector(".tour-step")?.textContent ?? ""),
  );
  const seen = await standing(list);
  leaves(what, "agents", seen);
  const after = seen.state;
  for (const part of ["card", "ghost"])
    assert.ok(
      Math.hypot(after[part].left - before[part].left, after[part].bottom - before[part].bottom) <
        24,
      what(`agents: the ${part} keeps its place as the list opens`),
    );
  assert.ok(apart(after.card, after.whole), what("agents: the card is off the message box"));
}

/** Everything a card asks for, done as a person would. The tour goes on by itself after each. */
async function tries(browser, label) {
  const t = await visit(browser, label, { look: { viewport: USUAL }, fixture: "&go" });
  const { page, what, chooser } = t;
  const message = page.getByTestId("new-chat-message");
  /** What a stop asks, before anything is done about it. */
  const asked = async (stop, words) => {
    const { asks } = await t.stand(stop);
    assert.ok(asks, what(`${stop} asks for something`));
    assert.match(asks.words, words, what(`${stop}: what it asks`));
    assert.equal(asks.done, false, what(`${stop}: not done before you do it`));
  };
  const nothing = async (after) =>
    assert.deepEqual(await t.acts(), NOTHING_DONE, what(`${after} does nothing`));

  await t.take("intro");
  await t.at("projects");
  assert.equal(await t.asks(), null, what("projects asks for nothing"));
  await page.keyboard.press("Enter");

  await asked("new-chat", /Press New chat/);
  await t.control("new-chat").click();
  await t.did("new-chat");
  assert.equal(await page.getByTestId("new-chat").isVisible(), true, what("New chat opened"));

  await asked("agents", /Open the list of agents/);
  await openAgents(t);
  assert.equal((await t.asks()).done, false, what("agents: opened is only half of it"));
  await t.control("agents").locator(".new-chat-agent", { hasText: "Codex" }).click();
  await t.did("agents");

  // The first prompt: an example writes itself, and Enter sends nothing.
  await asked("first-message", /Nothing is sent/);
  await t.example();
  await message.press("Enter");
  await t.did("first-message");
  await nothing("Enter in the first prompt");

  await asked("search", /Press/);
  const { words } = await t.asks();
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("dialog.command-palette[open]").waitFor();
  const half = await t.asks();
  assert.equal(half.done, false, what("search: opened is only half of it"));
  // Search is a dialog and lies over the card: what it asks for was all said before.
  assert.equal(half.words, words, what("search: nothing new is said behind it"));
  await page.keyboard.press("Escape");
  await t.did("search");
  await chooser.waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="new-chat"]'));
  await nothing("the introduction");

  // The tools, in the first chat of the list, which the tour only looks at.
  await t.take("tools");
  await asked("chat-view", /Press Terminal/);
  assert.equal(await t.chat(), "tour-checkout", what("the first chat stands for them all"));
  await page.getByTestId("chat-view-terminal").click();
  await page.getByTestId("terminal-rehearsal").waitFor();
  leaves(what, "chat-view", await standing(page.locator(".terminal-rehearsal-words")));
  assert.equal(
    await page.getByTestId("terminal-chat").count(),
    0,
    what("Terminal is shown and the agent's own interface is not started"),
  );
  await page.getByTestId("chat-view-chat").click();
  await t.did("chat-view");
  assert.equal(
    await page.getByTestId("terminal-rehearsal").count(),
    0,
    what("and it is Chat again"),
  );
  await nothing("Terminal and back");

  await t.at("open-beside");
  await t.next.click();
  await asked("side-chat", /Open Side chat/);
  const side = opening(page, ".side-chat-panel");
  await t.control("side-chat").click();
  const askedAside = await side;
  leaves(what, "side-chat", askedAside);
  assert.equal(askedAside.state.asks.done, true, what("side chat: the tour saw the panel open"));

  const globe = t.control("browser");
  await asked("browser", /Press the globe/);
  await page.locator(".side-chat-panel").waitFor({ state: "hidden" });
  await nothing("looking into a side chat");
  const pages = opening(page, ".browser-panel");
  await globe.click();
  const browsed = await pages;
  leaves(what, "browser", browsed);
  assert.equal(browsed.state.asks.done, true, what("browser: doing what it asks is seen as done"));
  // From the page to its divider it stays open, and the light goes on to the divider itself.
  const divider = await t.stand("browser-divider");
  holds(divider, what);
  assert.equal(
    await t.card.getAttribute("data-target"),
    "browser-divider",
    what("with the browser open the divider itself is the control"),
  );
  leaves(what, "browser-divider", await standing(page.locator(".browser-panel")));
  await page.keyboard.press("ArrowRight");
  await t.at("device");
  assert.equal(
    await globe.getAttribute("aria-expanded"),
    "false",
    what("the browser is closed again"),
  );
  await page.keyboard.press("ArrowRight");
  await t.at("game");
  await page.keyboard.press("ArrowRight");

  const shell = t.control("terminal");
  await asked("terminal", /open a shell/);
  // A first terminal comes late, as from a cold disk: the tour waits until it says something.
  await page.route(/@xterm/, async (route) => {
    await new Promise((done) => setTimeout(done, 2400));
    await route.continue();
  });
  const shown = opening(page, ".terminal-panel", { words: SHELL });
  await shell.click();
  const typed = await shown;
  leaves(what, "terminal", typed);
  assert.equal(typed.state.asks.done, true, what("terminal: doing what it asks is seen as done"));
  assert.deepEqual(typed.acts, { ...NOTHING_DONE, shells: 1 }, what("a shell does nothing"));
  await t.at("changes");
  assert.equal(
    await shell.getAttribute("aria-expanded"),
    "false",
    what("its panel is closed again"),
  );
  await page.waitForFunction(() => window.tourFixture.acts().shells === 0);
  await t.leave();
  await nothing("the whole of it");
  assert.equal(await t.chat(), null, what("the start screen is back"));
  assert.equal(await page.getByTestId("new-chat").count(), 0, what("without New chat"));

  // In a chat whose agent is stopped the same: the tour looks at it and starts nothing.
  await t.open("&go&stopped");
  await t.take("tools");
  await t.at("chat-view");
  await page.getByTestId("chat-view-terminal").click();
  await page.getByTestId("terminal-rehearsal").waitFor();
  await page.getByTestId("chat-view-chat").click();
  await t.did("chat-view");
  await t.until("browser");
  await globe.click();
  await t.did("browser");
  await t.leave();
  await page.waitForTimeout(400);
  await nothing("a look at a stopped agent");
  // The same chat opened by hand does start it, so the fixture would have noticed.
  await page.locator('[data-testid="chat-list"] [data-test-chat-id="tour-checkout"]').click();
  await page.waitForFunction(() => window.tourFixture.acts().started === 1);

  // What cannot be done here is not asked for: no Terminal while the agent works.
  await t.open("&go&working");
  await t.take("tools");
  const busy = await t.stand("chat-view");
  assert.equal(busy.asks, null, what("Terminal is not asked for in the middle of a turn"));
  await t.leave();
  assert.deepEqual(await t.acts(), NOTHING_DONE, what("and the turn goes on"));
  await t.close();
}

/** What was there before is put back, and what a person did meanwhile is theirs. */
async function kept(browser, label) {
  const t = await visit(browser, label, {
    look: { reducedMotion: "reduce" },
    fixture: "&open",
  });
  const { page, what } = t;
  const chats = page.getByTestId("chat-list");
  const row = (id) => chats.locator(`[data-test-chat-id="${id}"]`);
  const composer = page.getByTestId("chat-view").locator("textarea").first();
  const prompt = page.getByTestId("new-chat-message");
  const replay = async (topic) => {
    await page.getByTestId("sidebar-settings").click();
    await t.take(topic);
  };

  // An open chat, with words in its message box, comes back after a tour that opened New chat.
  await t.control("composer").waitFor();
  await composer.fill("Half a thought");
  await replay("intro");
  await t.until("first-message");
  assert.equal(await prompt.isVisible(), true, what("New chat shows for its stops"));
  await t.leave();
  assert.equal(await t.chat(), "tour-checkout", what("the chat that was open is open again"));
  assert.equal(await composer.inputValue(), "Half a thought", what("with its draft"));
  assert.equal(await page.getByTestId("new-chat").count(), 0, what("and New chat is put away"));

  // A pane that was open stays open, whatever its stops do.
  const globe = t.control("browser");
  await globe.click();
  await page.locator(".browser-panel").waitFor();
  await replay("tools");
  await t.until("device");
  assert.equal(await globe.getAttribute("aria-expanded"), "true", what("your own pane stays"));
  await t.leave();
  assert.equal(await globe.getAttribute("aria-expanded"), "true", what("also after the tour"));
  await globe.click();

  // A shell the tour asked for and you then used is yours.
  await replay("tools");
  await t.until("terminal");
  const pressed = opening(page, ".terminal-panel", { words: SHELL, press: true });
  await t.control("terminal").click();
  assert.equal((await pressed)?.acts.shells, 1, what("one shell opened"));
  await page.locator(".terminal-panel .xterm").first().click();
  await page.keyboard.type("dir");
  await page.waitForTimeout(2200);
  assert.equal(
    await t.card.getAttribute("data-stop"),
    "terminal",
    what("the tour waits while you use what you opened"),
  );
  await t.next.click();
  await t.at("changes");
  assert.equal((await t.acts()).shells, 1, what("a shell you used stays open"));
  await t.leave();

  // A first prompt begun before the tour is not written over, not sent, and still there.
  await t.open("");
  await t.control("new-chat").click();
  await prompt.fill("Leave this draft in place");
  await replay("intro");
  await t.until("first-message");
  await page.waitForTimeout(300);
  assert.equal(await prompt.inputValue(), "Leave this draft in place", what("no example over it"));
  await prompt.press("Enter");
  await t.did("first-message");
  assert.deepEqual(await t.acts(), NOTHING_DONE, what("a real draft is not sent either"));
  await t.leave();
  assert.equal(await prompt.inputValue(), "Leave this draft in place", what("a draft survives"));
  // Also when the tour goes to a chat meanwhile, which covers it.
  await replay("tools");
  await t.at("chat-view");
  assert.equal(await prompt.isVisible(), false, what("the draft waits out of sight"));
  await page.keyboard.press("Escape");
  await t.gone();
  assert.equal(
    await prompt.inputValue(),
    "Leave this draft in place",
    what("replay keeps a draft"),
  );

  // The example goes with the tour; words of your own stay.
  await t.open("&go");
  await t.take("intro");
  await t.until("first-message");
  await t.example();
  await t.leave();
  assert.equal(await page.getByTestId("new-chat").count(), 0, what("an example is not a draft"));
  await t.control("new-chat").click();
  assert.equal(await prompt.inputValue(), "", what("New chat is empty after it"));
  await t.open("&go");
  await t.take("intro");
  await t.until("first-message");
  await page.waitForTimeout(200);
  await prompt.selectText();
  await page.keyboard.type("What does this project do?");
  await t.leave();
  assert.equal(await prompt.isVisible(), true, what("a prompt you began stays open"));
  assert.equal(
    await prompt.inputValue(),
    "What does this project do?",
    what("with your words, from the first letter"),
  );
  // The same for words in the chat the tour is looking at: it is where you are then.
  await t.open("&go");
  await t.take("agents");
  await t.until("composer");
  await composer.click();
  await page.keyboard.type("Round the tax too");
  await t.leave();
  assert.equal(await t.chat(), "tour-checkout", what("the chat you write in stays open"));
  assert.equal(await composer.inputValue(), "Round the tax too", what("with all you wrote"));

  // The sidebar folded away and the archive in it come back as they were.
  await t.open("&open");
  await t.control("composer").waitFor();
  const archive = t.control("archived-chats");
  await archive.click();
  assert.match(await archive.textContent(), /Back to projects/);
  await t.search("Take the tour");
  await t.take("organize");
  await t.until("project-page");
  assert.match(await archive.textContent(), /Archived chats/, what("the projects show for it"));
  await t.leave();
  assert.match(await archive.textContent(), /Back to projects/, what("the archive is back"));
  // The same for a sidebar that was folded away.
  await page.keyboard.press("ControlOrMeta+\\");
  await page.locator('[data-testid="chat-row"]').first().waitFor({ state: "hidden" });
  await t.search("Take the tour");
  await t.take("organize");
  await t.until("dashboard");
  holds(await t.stand("dashboard"), what);
  await t.leave();
  await t.control("projects").waitFor({ state: "hidden" });

  // A chat you go to yourself is where you want to be.
  await t.open("&go");
  await t.take("tools");
  await t.at("chat-view");
  await row("tour-guide").click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="chat-view"]')?.dataset.testChatId === "tour-guide",
  );
  await t.until("browser");
  await t.leave();
  assert.equal(await t.chat(), "tour-guide", what("a chat you picked stays open"));

  // A chat you really make ends the tour, which leaves you in it.
  await t.open("&go");
  await t.take("intro");
  await t.until("agents");
  await choose(page.getByLabel("Project folder", { exact: true }), "shop-folder");
  await prompt.fill("Add a refund button");
  await page.locator('[data-testid="new-chat"] [type="submit"]').click();
  await t.gone();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="chat-view"]')?.dataset.testChatId === "tour-made-1",
  );
  assert.equal((await t.acts()).created, 1, what("the chat was made"));
  await t.close();
}

/** Whose a key is. */
async function keys(browser, label) {
  const t = await visit(browser, label, {
    look: { reducedMotion: "reduce" },
    fixture: "&go",
  });
  const { page, what } = t;
  const stands = async (stop, why) => {
    await page.waitForTimeout(250);
    assert.equal(await t.card.getAttribute("data-stop"), stop, what(why));
  };

  // Escape closes the list, and not the tour.
  await t.take("intro");
  await t.at("projects");
  await page.keyboard.press("ArrowLeft");
  await stands("projects", "there is nothing before the first stop");
  // Held down, a key goes on by one stop, and not through the chapter.
  for (let press = 0; press < 8; press += 1) {
    await page.keyboard.down("ArrowRight");
    await page.waitForTimeout(40);
  }
  await page.keyboard.up("ArrowRight");
  await t.at("new-chat");
  await stands("new-chat", "a key held down is one press");
  await t.until("agents");
  await t.control("agents").locator("summary").click();
  await t.control("agents").locator(".chat-popover-panel").waitFor();
  // A list listens for Escape once its own toggle has come, a render after the click.
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await t.did("agents");
  // A key held back the going on, so the tour waits here. The other list in the box is the same.
  const folder = page.getByLabel("Project folder", { exact: true });
  await folder.click();
  await page.getByRole("option", { name: "storefront" }).waitFor();
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await page.getByRole("option", { name: "storefront" }).waitFor({ state: "hidden" });
  await page.waitForTimeout(1300);
  await stands("agents", "Escape in the list of projects is that list's");

  // In a message box the arrows are the text's.
  await t.until("first-message");
  await t.example();
  await page.getByTestId("new-chat-message").focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await stands("first-message", "the arrows in a message box are its own");
  // On the card Enter does what the card asks, and once that is done it goes on.
  await t.card.locator("h2").focus();
  await page.keyboard.press("Enter");
  await t.did("first-message");
  await t.card.locator("h2").focus();
  await page.keyboard.press("Enter");

  // Search closes at Escape, and the tour stays.
  await t.at("search");
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("dialog.command-palette[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog.command-palette[open]").waitFor({ state: "detached" });
  await t.did("search");
  assert.equal(await t.tour.count(), 1, what("Escape in Search is Search's"));

  // A field beside the chat keeps its own Escape.
  await t.chooser.waitFor();
  await t.take("tools");
  await t.until("browser");
  await t.control("browser").click();
  await t.did("browser");
  const address = page.locator(".browser-panel input").first();
  await address.focus();
  await page.keyboard.press("Escape");
  await stands("browser", "Escape in a field is the field's");
  await t.card.locator("h2").focus();
  await escapeByItself(page);
  await t.gone();

  // Escape leaves the tour and the agent works on, also pressed twice; then it is the turn's again.
  // By the keyboard's own clock the second press is a sixth of a second after the first, however
  // long this computer takes to send it.
  await t.open("&open&working");
  await t.control("composer").waitFor();
  await page.getByTestId("sidebar-settings").click();
  await t.take("tools");
  await t.at(null);
  await page.evaluate(() => {
    const heard = (event) => {
      window.__escape = event.timeStamp;
    };
    window.addEventListener("keydown", heard, { capture: true, once: true });
  });
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const again = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(again, "timeStamp", { value: window.__escape + 170 });
    (document.activeElement ?? document.body).dispatchEvent(again);
  });
  await t.gone();
  assert.equal((await t.acts()).stopped, 0, what("leaving the tour does not stop the agent"));
  await escapeByItself(page);
  await page.waitForFunction(() => window.tourFixture.acts().stopped > 0);
  await t.close();
}

/** The keyboard in the air, and the ghost and the card on the ground. */
async function stays(browser, label) {
  const t = await visit(browser, label, { look: { viewport: USUAL }, fixture: "&open" });
  const { page, what, chooser } = t;
  const message = page.getByTestId("composer-input");
  const inBox = () =>
    page
      .waitForFunction(() => document.activeElement?.matches('[data-testid="composer-input"]'))
      .catch(() => assert.fail(what("after the tour the keyboard is back in the message box")));
  /** Every Enter twice, the second while the ghost is in the air, to the end of a chapter. */
  const walk = async (topic) => {
    await t.search("Take the tour");
    await chooser.waitFor();
    // Whatever holds the keyboard from here to the end of the chapter, a frame at a time.
    await page.evaluate(() => {
      window.__held = new Set();
      const look = () => {
        if (document.querySelector('.tour[data-phase="flight"]')) {
          const node = document.activeElement;
          if (!node?.closest(".tour")) window.__held.add(node?.dataset.testid ?? node?.localName);
        }
        window.__look = requestAnimationFrame(look);
      };
      cancelAnimationFrame(window.__look);
      look();
    });
    await page.getByTestId(`tour-topic-${topic}`).press("Enter");
    for (let step = 0; step < 14; step += 1) {
      // Each stop is read out first: its heading has the keyboard once the ghost is down.
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="tour-topics"]') ||
          document.activeElement?.matches('[data-testid="tour-card"][data-placed] h2'),
      );
      if (await chooser.count()) break;
      await page.keyboard.press("Enter");
      await page.waitForTimeout(60);
      await page.keyboard.press("Enter");
    }
    await chooser.waitFor();
    assert.deepEqual(
      await page.evaluate(() => [...window.__held]),
      [],
      what(`${topic}: the keyboard stays with the tour from its first stop to its last`),
    );
    assert.deepEqual(await t.acts(), NOTHING_DONE, what(`${topic}: a second Enter does nothing`));
    await page.keyboard.press("Escape");
    await t.gone();
    await inBox();
    assert.equal(await message.inputValue(), "Half a thought", what("the draft is still there"));
  };
  await message.fill("Half a thought");
  await walk("agents");
  // This one puts the chat away and brings it back with a message box of its own.
  await walk("intro");

  // An agent that goes on writing beside the tour moves nothing. A new window size does, and then
  // the ghost is off what was written.
  await t.search("Take the tour");
  await t.take("agents");
  await t.until("composer");
  const down = await t.stand("composer");
  holds(down, what);
  await page.waitForTimeout(1100);
  await page.evaluate(({ left, top }) => {
    const late = document.createElement("p");
    late.textContent = "Written later";
    late.style.cssText = `position:fixed;margin:0;left:${left}px;top:${top + 8}px`;
    document.body.append(late);
  }, down.ghost);
  await page.waitForTimeout(700);
  const later = await page.evaluate(measure);
  for (const part of ["card", "ghost"])
    for (const edge of ["left", "top"])
      assert.ok(
        Math.abs(later[part][edge] - down[part][edge]) <= 1,
        what(`the ${part} keeps its place for words that come later (${edge})`),
      );
  assert.deepEqual(later.ghostOn, ["Written later"], what("the words did come under the ghost"));
  await page.setViewportSize({ width: USUAL.width, height: USUAL.height - 2 });
  await page.waitForTimeout(200);
  holds(await t.stand("composer"), what);
  await t.leave();
  await t.close();
}

/** How far each chapter has been walked, and where the tour is found again. */
async function chapters(browser, label) {
  const t = await visit(browser, label, {
    look: { reducedMotion: "reduce" },
    fixture: "&go",
  });
  const { page, what, chooser } = t;
  const far = (topic) =>
    page.getByTestId(`tour-topic-${topic}`).locator(".tour-count").textContent();
  const root = () => page.evaluate(() => document.documentElement.dataset.theme);

  await chooser.waitFor();
  assert.equal(await far("intro"), "5 stops");
  await t.take("intro");
  await t.until("agents");
  await t.leave();

  // Settings has it again, and it goes on at the stop it was left at.
  await page.getByTestId("sidebar-settings").click();
  await chooser.waitFor();
  assert.equal(await far("intro"), "2 of 5", what("two stops were gone on from"));
  // The same after the app was closed.
  await t.open("&go", { same: true });
  await chooser.waitFor();
  assert.equal(await far("intro"), "2 of 5", what("kept on this device"));
  await t.take("intro");
  const resumed = await t.stand("agents");
  assert.equal(resumed.count, "3 of 5", what("the count goes on as well"));
  await t.until("search");
  await t.next.click();
  await chooser.waitFor();
  assert.equal(await far("intro"), "Finished");
  // A finished chapter starts over.
  await t.take("intro");
  await t.at("projects");
  await t.leave();

  // Search has it as well.
  await t.search("Take the tour");
  await chooser.waitFor();

  // The appearance is chosen on the card about it, at once and for good. The arrows are the choice's.
  await t.take("organize");
  await t.until("themes");
  assert.equal(await root(), "light");
  const choice = t.card.locator(".tour-appearance");
  await choice.getByText("Dark", { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  // A click leaves no keyboard on a radio in WebKit, so it is put there as Tab would.
  await choice.locator("input:checked").focus();
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  assert.equal(await t.card.getAttribute("data-stop"), "themes", what("the arrows chose"));
  // One that cannot be saved goes back, and the card says so until the next one is.
  const refusal = t.card.getByRole("alert");
  const refuse = (how) =>
    page.evaluate((how) => sessionStorage.setItem("settings-fail-save", how), how);
  await refuse("yes");
  await choice.getByText("Dark", { exact: true }).click();
  await refusal.waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  assert.equal(await choice.getByRole("radio", { name: "Light" }).isChecked(), true);
  // It has grown by a line, and glides back into the window.
  await page
    .waitForFunction((tall) => {
      const box = document.querySelector('[data-testid="tour-card"]')?.getBoundingClientRect();
      return box && box.top >= 0 && box.bottom <= tall;
    }, LARGE.height)
    .catch(() => assert.fail(what("the card is whole with its refusal")));
  await refuse("");
  await choice.getByText("Dark", { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await refusal.waitFor({ state: "detached" });
  await t.leave();
  assert.equal(await root(), "dark", what("a choice made in the tour is kept"));
  await t.close();
}

/**
 * The ghost in the air, frame by frame, as setup leaves it to the tour and on its way home from the
 * last stop, with a loop and a turn in it. The clock stands still in between, so that a frame can be
 * pictured as it is and once more without the trail: that comes out from behind the ghost, so its eyes
 * have to look the same.
 */
async function trail(browser, label) {
  const t = await visit(browser, label, { look: { viewport: SMALL, deviceScaleFactor: 2 } });
  const { page, what } = t;
  await takeClock(page, { time: 0 });
  await page.clock.pauseAt(1000);
  // Setup hands the ghost over in the air: the tour flies it before it knows that it is on screen,
  // and from then on it is drawn after the tour in every frame.
  await page.addInitScript(() => {
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(seen, how) {
        super((...all) => requestAnimationFrame(() => seen(...all)), how);
      }
    };
  });
  /** Its eyes and its trail in this frame, or nothing while it has none. */
  const look = () =>
    page.evaluate(() => {
      const trail = document.querySelector(".tour-trail");
      const ends = trail?.getAttribute("d")?.match(/-?\d+(\.\d+)?/g);
      if (!ends) return null;
      const ghost = document.querySelector('[data-testid="tour-ghost"] .g-ghost');
      const [body, eyes] = ["body", "eyes"].map((part) => ghost.querySelector(`.g-ghost-${part}`));
      const { left, top, width, height } = eyes.getBoundingClientRect();
      // Turned away it has none.
      const [round, to] = [eyes.getAttribute("d") ? eyes.getTotalLength() : 0, eyes.getScreenCTM()];
      const behind =
        round > 0 &&
        Array.from({ length: 30 }, (_, i) =>
          eyes.getPointAtLength((round * i) / 30).matrixTransform(to),
        ).some((spot) => trail.isPointInFill(spot));
      return {
        clip: { x: left, y: top, width, height },
        // Half way through turning round it is a line, and so are they.
        open: width > ghost.getBoundingClientRect().width / 5,
        behind,
        starts: Math.hypot(ends[0] - ends.at(-2), ends[1] - ends.at(-1)),
        shows: body.getBoundingClientRect().width,
      };
    });
  const drawn = (how) =>
    page.locator(".tour-trail").evaluate((node, value) => {
      node.style.visibility = value;
    }, how);
  /** The most by which any pixel of the one picture differs from the other's, of 255. */
  const apart = (one, other) =>
    page.evaluate(
      async (pictures) => {
        const [a, b] = await Promise.all(
          pictures.map(async (png) => {
            const image = new Image();
            image.src = `data:image/png;base64,${png}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const pen = canvas.getContext("2d");
            pen.drawImage(image, 0, 0);
            return pen.getImageData(0, 0, image.width, image.height).data;
          }),
        );
        return a.reduce((most, part, at) => Math.max(most, Math.abs(part - b[at])), 0);
      },
      [one, other].map((png) => png.toString("base64")),
    );
  /**
   * Looks at a flight, a frame every so many ms, until its trail has run out, and answers how often
   * that lay behind its eyes.
   */
  const watch = async (flight, step) => {
    let seen = 0;
    let trailed = false;
    for (let frame = 0; frame < 160; frame += 1) {
      await page.clock.fastForward(step);
      const now = await look();
      if (!now && trailed) break;
      if (!now) continue;
      trailed = true;
      assert.ok(
        now.starts <= now.shows + 1,
        what(`${flight}: its trail is ${now.starts}px where the ghost shows ${now.shows}px`),
      );
      if (!now.behind || !now.open) continue;
      const { clip } = now;
      const as = await page.screenshot({ clip });
      await drawn("hidden");
      const without = await page.screenshot({ clip });
      await drawn("");
      // Something else moved behind them, by the real clock: a card that comes in.
      if (!as.equals(await page.screenshot({ clip }))) continue;
      // The trail is 40 from the page it lies on. The rim of an eye, half body, keeps a hint of it in
      // some frames: 1, in one pixel, which nobody sees.
      const most = as.equals(without) ? 0 : await apart(as, without);
      assert.ok(
        most <= 8,
        what(`${flight}, frame ${frame}: its trail is in its eyes, by ${most} of 255`),
      );
      seen += 1;
    }
    assert.ok(trailed, what(`${flight}: it left a trail`));
    return seen;
  };

  await page.goto(`${url}/?preview=tour&offer&arrive`);
  // Few frames, as on a slow computer, and then more.
  assert.ok((await watch("setup leaves", 50)) > 3, what("setup leaves: it runs behind its eyes"));
  await page.goto(`${url}/?preview=tour&go&open`);
  await page.clock.runFor(2000);
  await t.take("intro");
  const [intro] = await t.topics();
  for (const stop of intro.stops) {
    await page.clock.runFor(1500);
    assert.equal(await t.card.getAttribute("data-stop"), stop, what(`the tour is at ${stop}`));
    await page.keyboard.press("ArrowRight");
  }
  assert.ok((await watch("home", 32)) > 3, what("home: it runs behind its eyes"));
  await t.close();
}

/** The keys that are named, in the words a card opens with and in those that come after. */
async function caps(browser, label) {
  for (const [command, userAgent] of SYSTEMS) {
    const t = await visit(browser, `${label}, ${command}`, {
      look: { viewport: USUAL, reducedMotion: "reduce", userAgent },
      fixture: "&go",
    });
    const { page, what } = t;
    /** What the words name now, drawn as this system has it. */
    const names = async (stop, keys) => {
      const state = await page.evaluate(measure);
      assert.deepEqual(
        state.asks.keys.map(({ key }) => key),
        keys,
        what(`${stop}: the keys it names`),
      );
      inLine(state, what);
    };
    await t.take("intro");
    await t.until("agents");
    await openAgents(t);
    await names("agents", ["Escape"]);
    await page.keyboard.press("Escape");
    await t.did("agents");
    await t.until("first-message");
    await names("first-message", ["Enter"]);
    await t.until("search");
    await names("search", [command, "K", "Escape"]);
    // Its scene has the same two.
    const pictured = await t.card.locator(".scene-keys > .g-keycap").evaluateAll((all) =>
      all.map((cap) => {
        const { top, bottom } = cap.getBoundingClientRect();
        return [top, bottom].join();
      }),
    );
    assert.equal(pictured.length, 2, what("search: its scene has the two keys"));
    assert.equal(pictured[0], pictured[1], what("search: they stand side by side"));
    await t.close();
  }
}

/** The smallest window: every stop has room for its card and its ghost. */
async function small(browser, label) {
  const t = await visit(browser, label, {
    look: { viewport: SMALL, reducedMotion: "reduce" },
    fixture: "&go&run",
  });
  const { page, what, chooser } = t;
  await chooser.waitFor();
  const box = await chooser.boundingBox();
  assert.ok(
    box.y >= 0 && box.y + box.height <= SMALL.height && box.x + box.width <= SMALL.width,
    what("the chooser is on screen"),
  );
  for (const topic of await t.topics()) {
    await t.take(topic.id);
    for (const stop of topic.stops) {
      const state = await t.stand(stop);
      holds(state, what);
      if (!COMPACT_WHEN_SMALL.has(stop))
        assert.ok(state.scene >= 120, what(`${stop}: there is room for its scene`));
      assert.equal(
        await t.card.evaluate((node) => node.scrollHeight - node.clientHeight <= 1),
        true,
        what(`${stop}: all of the card shows`),
      );
      if (stop === "agents") {
        await openAgents(t);
        await page.keyboard.press("Escape");
        await t.did(stop);
      }
      await t.next.click();
    }
    await chooser.waitFor();
  }
  await t.done();
  assert.deepEqual(await page.evaluate(() => window.tourFixture.acts()), NOTHING_DONE);
  await t.close();
}

/**
 * The smallest window and its sidebar: the offer keeps inside it and is folded away with it, and in
 * the rail the ghost has a home of its own. Until 26 December 2026 the offer lay over the first words
 * of a message there, and in the rail the ghost stood on Settings. Until 0.30.1 it also lay over
 * whatever was opened in the sidebar: most of a project's menu, and the button that updates the app.
 */
async function folded(browser, label) {
  const t = await visit(browser, label, { look: { viewport: SMALL }, fixture: "&offer" });
  const { page, what, offer, chooser } = t;
  const box = async (part) => {
    const { x, y, width, height } = await part.boundingBox();
    return { left: x, top: y, right: x + width, bottom: y + height };
  };
  const [side, logo, ghost, bell, settings] = [
    ".chat-sidebar",
    ".chat-sidebar-footer-logo",
    '[data-testid="tour-ghost"]',
    ".chat-inbox > summary",
    ".chat-sidebar-settings",
  ].map((part) => page.locator(part));
  const chats = page.locator(".chat-project-scroll");
  const toggle = async (to) => {
    await page.getByRole("button", { name: `${to} sidebar`, exact: true }).click();
    // The glide begins with the first frame after it.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await page.waitForFunction(() => {
      const logo = document.querySelector(".chat-sidebar-footer-logo");
      return logo.getAnimations().length === 0 && !document.querySelector("[data-gliding]");
    });
  };
  const atHome = async (where) => {
    const [on, at] = [await box(ghost), await box(logo)];
    for (const edge of ["left", "top", "right"])
      assert.ok(
        Math.abs(on[edge] - at[edge]) <= 1,
        what(`${where}: the ghost stands exactly on its logo (${edge})`),
      );
  };
  const wholeOver = async (card, where) => {
    assert.ok(
      await card.evaluate((node) => node.scrollHeight - node.clientHeight <= 1),
      what(`${where}: all of the card shows`),
    );
    const [over, under] = [await box(card), await box(ghost)];
    assert.ok(over.top >= 0 && over.bottom <= under.top, what(`${where}: over the ghost`));
  };

  const offered = async (where) => {
    await offer.waitFor();
    await offer.evaluate((node) =>
      Promise.all(node.getAnimations().map((animation) => animation.finished)),
    );
    const [card, around] = [await box(offer), await box(side)];
    assert.ok(
      card.left >= around.left && card.right <= around.right,
      what(`${where}: the offer keeps inside the sidebar`),
    );
    const scene = await box(offer.locator(".scene"));
    assert.ok(
      Math.abs(scene.left - card.left) <= 1 && Math.abs(scene.right - card.right) <= 1,
      what(`${where}: its scene is as wide as the offer`),
    );
    await wholeOver(offer, where);
    await atHome(where);
    // A chat under it could not be reached, and one cut by its edge looked broken.
    const list = await box(chats);
    assert.ok(list.bottom <= card.top, what(`${where}: the chats end above the offer`));
  };
  await offered("offered");
  const last = await chats.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    const rows = [...node.querySelectorAll("button")].filter((row) => row.offsetHeight > 0);
    const foot = Math.max(...rows.map((row) => row.getBoundingClientRect().bottom));
    const fade = Number.parseFloat(getComputedStyle(node).paddingBottom);
    const room = node.getBoundingClientRect().bottom - fade - foot;
    node.scrollTop = 0;
    return { rows: rows.length, scrolls: node.scrollHeight - node.clientHeight, fade, room };
  });
  assert.ok(last.scrolls > 0 && last.rows > 0, what("the chats are too few to ask"));
  assert.ok(last.fade >= 16, what("the last row fades out above the offer"));
  assert.ok(last.room >= -1, what(`the last chat cannot be scrolled clear: ${last.room}px`));

  // What is opened in the sidebar is all there to press, and the card is back once it is shut.
  const makesWay = async (card, press, panel, where) => {
    await press();
    await panel.waitFor();
    await panel.evaluate((node) =>
      Promise.all(node.getAnimations().map((animation) => animation.finished)),
    );
    assert.equal(await card.isVisible(), false, what(`${where}: the card makes way`));
    const over = await panel.evaluate((node) => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      const found = new Set();
      for (let y = top + 8; y < bottom - 8; y += 12)
        for (let x = left + 8; x < right - 8; x += 12) {
          const at = document.elementFromPoint(x, y);
          if (!node.contains(at)) found.add(at?.className ?? "outside the window");
        }
      return [...found];
    });
    assert.deepEqual(over, [], what(`${where}: nothing lies over it`));
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await card.waitFor();
  };
  const [notices, menu] = [".chat-inbox > .chat-popover-panel", ".row-menu"].map((part) =>
    page.locator(part),
  );
  const manage = page.getByRole("button", { name: "Manage storefront", exact: true });
  const labels = () =>
    Promise.all(
      [bell, settings].map((control) =>
        control.evaluate((node) => getComputedStyle(node, "::after").display !== "none"),
      ),
    );
  assert.deepEqual(await labels(), [false, false], what("no label comes up behind the card"));
  await makesWay(offer, () => bell.click(), notices, "the bell's panel");
  await offered("offered after the bell's panel");
  await makesWay(offer, () => manage.click(), menu, "a project's menu");
  await offered("offered after a project's menu");

  await toggle("Collapse");
  assert.equal(await t.tour.count(), 0, what("the offer is folded away with the sidebar"));
  const [stands, over, under] = [await box(logo), await box(bell), await box(settings)];
  assert.ok(
    stands.bottom <= over.top && over.bottom <= under.top,
    what("the ghost stands over the bell and Settings"),
  );
  assert.equal(
    (stands.left + stands.right) / 2,
    (under.left + under.right) / 2,
    what("the ghost stands in the rail's column"),
  );
  await toggle("Expand");
  assert.equal(await t.tour.count(), 0, what("the sidebar is left alone for a moment"));
  await offered("offered again");

  // The chapters, asked for in the rail, stand over the ghost there, and go along with the sidebar.
  await toggle("Collapse");
  await t.search("tour");
  await chooser.waitFor();
  await atHome("the chapters in the rail");
  await wholeOver(chooser, "the chapters in the rail");
  await toggle("Expand");
  await atHome("the chapters beside the sidebar");
  await makesWay(chooser, () => bell.click(), notices, "the bell's panel over the chapters");
  await wholeOver(chooser, "the chapters after the bell's panel");
  await toggle("Collapse");
  await atHome("the chapters in the rail again");
  await wholeOver(chooser, "the chapters in the rail again");
  await t.done();
  assert.ok(await logo.isVisible(), what("the ghost is home in the rail"));
  assert.deepEqual(await labels(), [true, true], what("the bell and Settings have their labels"));

  // From setup the ghost comes flying in, once: it does not again with the sidebar.
  await t.open("&offer&arrive");
  await offered("offered after setup");
  await toggle("Collapse");
  await page.evaluate(() => {
    window.__widest = 0;
    const look = () => {
      const ghost = document.querySelector('[data-testid="tour-ghost"]');
      if (ghost) window.__widest = Math.max(window.__widest, ghost.getBoundingClientRect().width);
      requestAnimationFrame(look);
    };
    look();
  });
  await toggle("Expand");
  await offered("offered after setup, and again");
  const widest = await page.evaluate(() => window.__widest);
  assert.ok(widest > 0 && widest <= 25, what(`the ghost came in again, ${widest}px wide`));

  // Without the offer the chats have the whole column again.
  await offer.getByRole("button", { name: "Not now", exact: true }).click();
  await offer.waitFor({ state: "detached" });
  const [list, foot] = [await box(chats), await box(page.locator(".chat-sidebar-footer"))];
  assert.equal(foot.top - list.bottom, 8, what("the chats reach the sidebar's foot again"));
  await t.close();
}

/**
 * A scene is over and stays over: it used to begin again every few seconds, beside the words one was
 * reading and in the corner of the window for as long as the tour's offer stood there.
 */
async function once(browser, label) {
  const what = (text) => `${label}: ${text}`;
  const context = await browser.newContext({ viewport: LARGE });
  const page = await context.newPage();
  patience(page, 15000);
  const errors = [];
  uncaught(page, errors);
  await takeClock(page);
  await page.goto(`${url}/?preview=scenes`);
  await page.locator(".scene").first().waitFor();
  const scenes = page.locator(".scene");
  const all = await scenes.count();
  assert.ok(all > 30, what(`only ${all} scenes are shown`));
  await scenes.evaluateAll((nodes) => {
    for (const node of nodes) node.querySelector(".scene-stage").mark = "the first one";
  });
  const standing = () =>
    scenes.evaluateAll((nodes) =>
      nodes.map((node) => {
        const drawn = node.cloneNode(true);
        for (const ghost of drawn.querySelectorAll(".g-ghost")) ghost.remove();
        return {
          scene: node.closest("[data-scene]").dataset.scene,
          over: node.hasAttribute("data-over"),
          away: node.querySelector(".scene-hand").hasAttribute("data-away"),
          same: node.querySelector(".scene-stage").mark === "the first one",
          runs: node
            .getAnimations({ subtree: true })
            .filter(
              ({ playState, effect }) =>
                playState === "running" && !effect.target.closest(".g-ghost"),
            )
            .map(({ animationName, transitionProperty }) => animationName ?? transitionProperty),
          drawn: drawn.innerHTML,
        };
      }),
    );
  // The longest a scene may last (scenes.test.tsx), then a minute more. Each moment sets the next.
  for (let at = 0; at < 60; at += 1) await page.clock.runFor(200);
  // The last inks and the hand's going take the page's own time, which nobody steps.
  let ended = await standing();
  for (let look = 0; look < 40 && ended.some(({ runs }) => runs.length > 0); look += 1) {
    await page.waitForTimeout(100);
    ended = await standing();
  }
  for (const { scene, over, away, same, runs } of ended)
    assert.deepEqual(
      { over, away, same, runs },
      { over: true, away: true, same: true, runs: [] },
      what(`${scene}: it is over, the hand is away, nothing runs and nothing was drawn anew`),
    );
  await page.clock.fastForward(60_000);
  for (let at = 0; at < 5; at += 1) await page.clock.runFor(200);
  assert.deepEqual(await standing(), ended, what("a minute later every scene stands as it stood"));
  assert.deepEqual(errors, [], what("no uncaught errors"));
  await context.close();
}

/** Less motion: the ghost is simply beside each stop, the card there at once, a scene one picture. */
async function still(browser, label) {
  const t = await visit(browser, label, { look: { reducedMotion: "reduce" } });
  const { page, what } = t;
  await page.addInitScript(() => {
    window.__flown = 0;
    const look = () => {
      if (document.querySelector('[data-testid="tour-ghost"][data-flying]')) window.__flown += 1;
      if (document.querySelector(".tour-trail")?.getAttribute("d")) window.__flown += 1;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await t.open("&go");
  await t.take("intro");
  const [intro] = await t.topics();
  for (const stop of intro.stops) {
    holds(await t.stand(stop), what);
    const moving = await t.card.evaluate((node) => ({
      entrance: getComputedStyle(node).animationName,
      hand: node.querySelector(".scene-hand")?.hasAttribute("data-away"),
    }));
    assert.equal(moving.entrance, "none", what(`${stop}: no entrance`));
    assert.equal(moving.hand, true, what(`${stop}: its scene is one finished picture`));
    await t.next.click();
  }
  await t.done();
  assert.equal(await page.evaluate(() => window.__flown), 0, what("nothing flew"));
  await t.close();
}

/**
 * What the app asks of its chats is done once. They go for Diagnostics and for setup, and those that
 * come back are new ones, which find in the app's hands whatever the ones before were asked.
 */
async function again(browser, label) {
  const changelog = await readFile(resolve(app, "../../CHANGELOG.md"), "utf8");
  const nothingNew = { version: "0.30.0", changes: whatsNewData(changelog).known };
  const chats = { total: "Fix the checkout total", catalog: "Add search to the catalog" };
  const NOTHING = { tour: null, chat: null, newChat: false };

  const somebody = async (who, profile, does) => {
    const what = (text) => `${label}, somebody ${who}: ${text}`;
    const context = await browser.newContext({ viewport: USUAL, reducedMotion: "reduce" });
    await context.addInitScript(shell, { record: nothingNew, ...profile });
    const page = await context.newPage();
    patience(page, 15000);
    const errors = [];
    uncaught(page, errors);
    const press = (name) => page.getByRole("button", { name }).click();
    const there = () =>
      page.evaluate(() => {
        const part = (id) => document.querySelector(`[data-testid="${id}"]`);
        return {
          tour: part("tour")?.dataset.phase ?? null,
          chat: part("chat-view")?.dataset.testChatId ?? null,
          newChat: part("new-chat") !== null,
        };
      });
    await page.goto(`${url}/`);
    await does({
      page,
      what,
      press,
      settings: () => page.getByTestId("sidebar-settings").click(),
      /** This comes, and nothing beside it. */
      comes: async (some, text) => {
        const wanted = { ...NOTHING, ...some };
        for (let look = 0; look < 150; look += 1) {
          if (isDeepStrictEqual(await there(), wanted)) return;
          await page.waitForTimeout(100);
        }
        assert.deepEqual(await there(), wanted, what(text));
      },
      diagnostics: async () => {
        await page.getByRole("button", { name: "Search", exact: true }).click();
        const search = page.getByRole("combobox", { name: "Search and commands" });
        await search.fill("Open diagnostics");
        await page.keyboard.press("Enter");
        await page.getByRole("heading", { name: "Diagnostics" }).waitFor();
      },
      /** Back to the chats, where nothing comes by itself: for longer than the tour waits to ask. */
      back: async (text) => {
        await press("Back to chats");
        await page.getByTestId("chat-list").waitFor();
        await page.waitForTimeout(1200);
        assert.deepEqual(await there(), NOTHING, what(text));
      },
    });
    assert.deepEqual(errors, [], what("no uncaught errors"));
    await context.close();
  };

  await somebody("who took the new tour", { record: undefined, chats }, async (t) => {
    await t.page.getByTestId("whats-new-tour").click();
    await t.comes({ tour: "flight" }, "it flies");
    await t.page.keyboard.press("Escape");
    await t.comes({}, "it is left");
    await t.diagnostics();
    await t.back("it does not come back by itself");
  });
  await somebody("who looked at its chapters", { chats }, async (t) => {
    const ask = async () => {
      await t.settings();
      await t.page.getByTestId("settings-tour").click();
      await t.comes({ tour: "topics" }, "Settings has them");
    };
    await ask();
    await t.page.keyboard.press("Escape");
    await t.comes({}, "they are closed");
    await t.diagnostics();
    await t.back("they do not come back by themselves");
    await ask();
  });
  await somebody("who looked past its offer", { seen: [], chats }, async (t) => {
    await t.comes({ tour: "offer" }, "it is offered");
    await t.settings();
    await t.back("Settings is no reason to ask again");
    await t.diagnostics();
    await t.back("Diagnostics is none either");
  });
  await somebody("who pressed a notification", { chats }, async (t) => {
    const row = (chat) => t.page.getByTestId("chat-row").filter({ hasText: chats[chat] });
    const notified = (chat) => t.page.evaluate((id) => window.notified(id), chat);
    await row("total").waitFor();
    await notified("total");
    await t.comes({ chat: "total" }, "its chat opens");
    await row("catalog").click();
    await t.comes({ chat: "catalog" }, "and another one after it");
    await t.diagnostics();
    await t.back("the notification's chat does not open again");
    // Another one for the same chat, while there are no chats to ask: it waits for them.
    await t.diagnostics();
    await notified("total");
    await t.comes({ chat: "total" }, "the next notification opens it");
  });
  await somebody("whose notification is ahead of the chats", { chats, late: true }, async (t) => {
    await t.page.getByTestId("chat-list").waitFor();
    await t.page.evaluate(() => window.notified("total"));
    await t.diagnostics();
    await t.back("nothing opens before the chats are read");
    await t.page.evaluate(() => window.opened());
    await t.comes({ chat: "total" }, "its chat opens as they are");
  });
  await somebody("who is new", { seen: [], completed: false }, async (t) => {
    await t.press("Get started");
    await t.press("Explore the local demo");
    await t.comes({ tour: "offer", newChat: true }, "setup ends in New chat, and the tour asks");
    // While it is developed the app is in StrictMode, which mounts the chats twice as they come.
    const chosen = await t.page.evaluate(() => window.asked.agent_maintenance);
    assert.equal(chosen, 1, t.what("the Demo agent is chosen once"));
    await t.diagnostics();
    await t.back("New chat is not opened again, and the tour does not ask again");
    // Setup's end is an occasion of its own to offer the tour, and no other demo.
    await t.settings();
    await t.press("Run setup");
    await t.press("Skip setup");
    await t.comes({ tour: "offer" }, "setup that is run again ends with an offer");
  });
}

const PARTS = {
  light: (browser, label) =>
    flight(browser, label, { viewport: LARGE, colorScheme: "light" }, false),
  dark: (browser, label) => flight(browser, label, { viewport: USUAL, colorScheme: "dark" }, true),
  tries,
  kept,
  rules,
  keys,
  stays,
  trail,
  caps,
  small,
  folded,
  chapters,
  once,
  still,
  again,
};

/** Runs the parts side by side, a few at once, and answers what went wrong in any of them. */
async function inspect(engine, launcher, names) {
  const browser = await launcher.launch();
  const failed = [];
  const queue = [...names];
  const lane = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const began = performance.now();
      try {
        await PARTS[name](browser, `${engine} ${name}`);
        console.log(
          `${engine} ${name}: passed in ${Math.round((performance.now() - began) / 1000)} s`,
        );
      } catch (error) {
        failed.push(error);
        console.error(`${engine} ${name}: FAILED\n${error?.stack ?? error}`);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Number(values["at-once"])) }, lane));
  } finally {
    await browser.close();
  }
  return failed;
}

try {
  const names = values.only?.split(",") ?? Object.keys(PARTS);
  for (const name of names) assert.ok(PARTS[name], `Unknown part: ${name}`);
  const failed = [];
  for (const engine of values.engines.split(",")) {
    const launcher = { chromium, webkit }[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    const wrong = await inspect(engine, launcher, names);
    failed.push(...wrong);
    if (wrong.length === 0)
      console.log(
        `${engine}: the tour is offered, flies every stop, lets each thing be tried without doing it, puts everything back and leaves no control out`,
      );
  }
  if (failed.length > 0) {
    console.error(`${failed.length} part(s) of the tour failed`);
    process.exitCode = 1;
  }
} finally {
  server.close();
}
