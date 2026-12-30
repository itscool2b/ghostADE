/**
 * What the tour sees of the window: where the ghost lives, where a stop's control is, what that
 * control has opened, and from the two where the ghost and the card stand.
 */
import { around, type Box, type Hole, type Pose, place, RING } from "../../lib/tour/stand";
import type { TourStop } from "../../lib/tour/stops";
import type { Aim } from "./stage";
import { drawn, PANES } from "./tries";

/** The sidebar's own logo, in the rail too: where the ghost lives between flights. */
const HOME = ".chat-sidebar-footer-logo";
/** How wide it is there, for when it cannot be measured. */
const HOME_SIZE = 24;
/** The scene at a card's head as it is shown, in px (scenes.css). Without it a card is that much lower. */
const SCENE = 135;
/** What a card may cover before it goes without its scene, in square px (lib/tour/stand.ts). */
const SLIVER = 900;

export function homePose(): Pose {
  const box = document.querySelector(HOME)?.getBoundingClientRect();
  if (box && box.width > 0)
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, size: box.width };
  return { x: 12 + HOME_SIZE / 2, y: window.innerHeight - 30, size: HOME_SIZE };
}

/**
 * The element carrying a name that is actually on screen. A name set on the glyph inside a button or
 * a menu's button (the bell, More) stands for the whole button. Where several carry the name (the speaker
 * under every answer), the first one inside the window is the stop: one scrolled out of view is only
 * taken when none is in view.
 */
function named(name: string): HTMLElement | null {
  let outside: HTMLElement | null = null;
  for (const node of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
    const control = node.closest<HTMLElement>("summary, button") ?? node;
    const box = control.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (
      box.top >= 0 &&
      box.left >= 0 &&
      box.bottom <= window.innerHeight &&
      box.right <= window.innerWidth
    )
      return control;
    outside ??= control;
  }
  return outside;
}

/** A stop's control and the name it was found by: its own, or the button that leads to it. */
export function findControl({
  id,
  target,
}: TourStop): { readonly node: HTMLElement; readonly name: string } | null {
  for (const name of target ? [id, target] : [id]) {
    const node = named(name);
    if (node) return { node, name };
  }
  return null;
}

/** The open chat, once its agent has answered: a moment later it shows every control it has. */
const CHAT = '[data-testid="chat-view"][data-test-phase="live"]';
export const chatOpen = (): boolean => drawn(CHAT) !== null;

/** Those of `stops` the open chat has no control for (a command to run). None while no chat is open. */
export const absent = (stops: readonly TourStop[]): readonly TourStop[] =>
  chatOpen() ? stops.filter((stop) => stop.place === "chat" && !findControl(stop)) : [];

/** What a control may be a part of. The tour stands beside all of it where there is room. */
const WHOLE = ".new-chat-card, .chat-composer, .chat-header, .chat-sidebar";
/** The pane beside the sidebar, which a card over or under its control stays in. */
const PANE = ".chat-main";

function wholeOf(control: HTMLElement): Element | null {
  const whole = control.closest(WHOLE);
  return whole === control ? null : whole;
}

/** How far round a control and its box the ghost may stand, in px (lib/tour/stand.ts). */
const ROUND = 60;
/** What is seen as one thing, whatever is in it. */
const THING = "svg, img, picture, video, canvas, iframe, input, textarea, select, button, summary";
/** A box with a ground of its own is one thing too (a message, a line of code), if it is no pane. */
const THING_TALL = 240;
/** How long after something moved words may still come to where it is now (a pane that fills), in ms. */
const SETTLE_MS = 900;

/** What can be read round a stop's control, and what the control's place was when that was looked at. */
export interface Words {
  readonly place: string;
  /** Since when it is there. */
  readonly since: number;
  readonly lines: readonly Box[];
}
export const NO_WORDS: Words = { place: "", since: 0, lines: [] };

/**
 * The lines of words and the icons round a stop's control, as they are drawn, for the ghost to stand
 * between. What is in the control's own box is left out: it stands beside all of that. They are
 * looked for again only once the control, its box or what it opened has moved: an agent that goes on
 * writing beside it moves nothing.
 */
export function wordsBy(stop: TourStop, before: Words = NO_WORDS): Words {
  const control = findControl(stop)?.node;
  if (!control) return before;
  const own = wholeOf(control) ?? control;
  const place = [control, own, opened(stop, control)].reduce((said, node) => {
    if (!node) return said;
    const { left, top, width, height } = node.getBoundingClientRect();
    return `${said} ${[left, top, width, height].map(Math.round)}`;
  }, stop.id);
  const now = performance.now();
  const since = place === before.place ? before.since : now;
  if (place === before.place && now - since > SETTLE_MS) return before;
  return { place, since, lines: linesBy(own) };
}

function linesBy(own: Element): readonly Box[] {
  const { left, top, right, bottom } = own.getBoundingClientRect();
  const zone = {
    left: left - ROUND,
    top: top - ROUND,
    right: right + ROUND,
    bottom: bottom + ROUND,
  };
  const found: Box[] = [];
  const range = document.createRange();
  type Edges = typeof zone;
  const within = (box: Edges, clip: Edges): Edges | null => {
    const part = {
      left: Math.max(box.left, clip.left),
      top: Math.max(box.top, clip.top),
      right: Math.min(box.right, clip.right),
      bottom: Math.min(box.bottom, clip.bottom),
    };
    return part.right > part.left && part.bottom > part.top ? part : null;
  };
  const add = (part: Edges | null) => {
    if (part)
      found.push({
        left: part.left,
        top: part.top,
        width: part.right - part.left,
        height: part.bottom - part.top,
      });
  };
  const visit = (parent: Element, clip: Edges) => {
    // A closed details can keep the panel's layout box even while only its summary paints.
    const children =
      parent instanceof HTMLDetailsElement && !parent.open
        ? parent.querySelectorAll(":scope > summary")
        : parent.childNodes;
    for (const node of children) {
      if (node instanceof Text) {
        if (!node.data.trim()) continue;
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) add(within(line, clip));
        continue;
      }
      if (!(node instanceof Element) || node === own || node.classList.contains("tour")) continue;
      const box = node.getBoundingClientRect();
      // One with no box of its own may still have some in it.
      const none = box.width === 0 && box.height === 0;
      const part = none ? clip : within(box, clip);
      if (!part) continue;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
        continue;
      if (
        !none &&
        (node.matches(THING) ||
          (box.height < THING_TALL &&
            style.borderTopLeftRadius !== "0px" &&
            style.backgroundColor !== "rgba(0, 0, 0, 0)"))
      )
        add(part);
      else visit(node, none || style.overflow === "visible" ? clip : part);
    }
  };
  visit(document.body, zone);
  return found;
}

/** What a stop's control has opened, that should be seen with it. */
function opened({ id }: TourStop, control: HTMLElement): Element | null {
  const list =
    control.closest<HTMLDetailsElement>("details") ??
    control.querySelector<HTMLDetailsElement>("details");
  if (list?.open && !list.hasAttribute("data-closing"))
    return list.querySelector(":scope > .chat-popover-panel");
  if (id === "chat-view") return drawn('[data-testid="terminal-rehearsal"]');
  const pane = PANES[id];
  return pane ? drawn(pane) : null;
}

/** The list a stop asks you to open, as large as it can get (new-chat.css). */
function toOpen({ id }: TourStop, control: HTMLElement): Box | null {
  if (id !== "agents") return null;
  // The list hangs from the right of the message box, not from the agent pill within it.
  const { right, bottom } = (wholeOf(control) ?? control).getBoundingClientRect();
  return { left: right - 280, top: bottom + 8, width: 280, height: 340 };
}

/** The clear place for an element, `out` px around it, with the corners it has. */
function holeOf(node: Element, out: number): Hole {
  const { left, top, width, height } = node.getBoundingClientRect();
  const corner = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0;
  return {
    left: left - out,
    top: top - out,
    width: width + out * 2,
    height: height + out * 2,
    radius: Math.min(corner, width / 2, height / 2) + out,
  };
}

/**
 * Where everything stands for a stop, read from the window, off the `words` near it. A card that would
 * cover what it is about leaves its scene away where that helps: in a low window, or over a box in the
 * middle of it.
 */
export function aimAt(stop: TourStop, card: HTMLElement, { lines }: Words): Aim | null {
  const found = findControl(stop);
  if (!found) return null;
  const { node } = found;
  const target: Box = node.getBoundingClientRect();
  const shown = opened(stop, node);
  const lit = shown ? holeOf(shown, 0) : null;
  // Of a pane that is only words, those are what the card keeps off.
  const said = shown?.querySelector(".terminal-rehearsal-words")?.getBoundingClientRect();
  const box = wholeOf(node);
  const bounds = box?.getBoundingClientRect();
  // The folder and view choices are part of the same box. Leave them visible when
  // the list opens and give the ghost space on the clear side of the list too.
  const context =
    stop.id === "agents" ? box?.parentElement?.querySelector(".new-chat-context") : null;
  const open = said ?? lit ?? toOpen(stop, node);
  const company = {
    whole: context && bounds ? around(bounds, context.getBoundingClientRect()) : bounds,
    pane: node.closest(PANE)?.getBoundingClientRect(),
    open,
    words: open && context ? [...lines, open] : lines,
  };
  const room = { width: window.innerWidth, height: window.innerHeight };
  const without = card.hasAttribute("data-compact");
  const width = card.offsetWidth;
  // All of it, also where it is taller than the window and scrolls.
  const height = card.scrollHeight + (without ? SCENE : 0);
  let stands = place(target, stop.side, { width, height }, room, company);
  let compact = false;
  if (stands.covers > SLIVER) {
    const lower = place(target, stop.side, { width, height: height - SCENE }, room, company);
    if (lower.covers < stands.covers - SLIVER) {
      stands = lower;
      compact = true;
    }
  }
  if (compact !== without) card.toggleAttribute("data-compact", compact);
  if (card.dataset.side !== stands.side) card.dataset.side = stands.side;
  return {
    node,
    ring: holeOf(node, RING),
    lit,
    live: lit !== null && PANES[stop.id] === PANES.browser,
    ghost: stands.ghost,
    card: stands.card,
  };
}
