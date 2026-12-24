/**
 * What the tour sees of the window: where the ghost lives, where a stop's control is, what that
 * control has opened, and from the two where the ghost and the card stand.
 */
import { type Box, type Hole, type Pose, place, RING } from "../../lib/tour/stand";
import type { TourStop } from "../../lib/tour/stops";
import type { Aim } from "./stage";
import { drawn, PANES } from "./tries";

/** The sidebar's own logo: where the ghost lives between flights. */
const HOME = ".chat-sidebar-footer-logo";
/** How wide it is there, for when it cannot be measured (the rail has no logo). */
const HOME_SIZE = 24;
/** The scene at a card's head, in px (scenes.css). Without it a card is that much lower. */
const SCENE = 168;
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

/** What a control may be a part of. The tour stands beside all of it where there is room. */
const WHOLE = ".new-chat-card, .chat-composer, .chat-header, .chat-sidebar";

function wholeOf(control: HTMLElement): Box | null {
  const whole = control.closest(WHOLE);
  return whole && whole !== control ? whole.getBoundingClientRect() : null;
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
  const { left, bottom } = control.getBoundingClientRect();
  return { left, top: bottom + 8, width: 280, height: Math.min(340, innerHeight - bottom - 24) };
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
 * Where everything stands for a stop, read from the window. A card that would cover what it is about
 * leaves its scene away where that helps: in a low window, or over a box in the middle of it.
 */
export function aimAt(stop: TourStop, card: HTMLElement): Aim | null {
  const found = findControl(stop);
  if (!found) return null;
  const { node } = found;
  const target: Box = node.getBoundingClientRect();
  const shown = opened(stop, node);
  const lit = shown ? holeOf(shown, 0) : null;
  // Of a pane that is only words, those are what the card keeps off.
  const words = shown?.querySelector(".terminal-rehearsal-words")?.getBoundingClientRect();
  const company = { whole: wholeOf(node), open: words ?? lit ?? toOpen(stop, node) };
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
