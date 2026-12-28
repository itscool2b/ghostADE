/**
 * The ghost goes from one part of the window to the next without ever blinking out: setup leaves it
 * where it last stood as it closes, and whoever comes on next (the tour's offer) picks it up there and
 * flies on.
 *
 * The two are never on the page together, and the window needs a few frames to know whether it has a
 * tour to offer. Until then a copy of the ghost stands where it was left; and where nobody comes for
 * it, it goes home to the sidebar's foot by itself.
 */
import { type GhostFlier, ghostFlier } from "@ghost/ui/graphite";

/** Where the ghost stands: the middle of its box and how wide it is drawn, in window pixels. */
export interface GhostPlace {
  x: number;
  y: number;
  size: number;
}

/** The ghost itself, and not only its place. */
export interface GhostLeft {
  /** The box it stands in, which goes with its page. */
  readonly body: HTMLElement;
  /** Where it belongs in the window that comes. */
  readonly home: () => GhostPlace;
}

/** A place nobody came for is forgotten: a ghost must not fly in from a page closed minutes ago. */
const KEPT_MS = 4_000;
/** So long it waits to be taken over before it goes home alone. */
const ALONE_MS = 400;
/** How far it leans into a quick way, in degrees as the living one does, and what is quick, in px/s. */
const LEAN = 13;
const QUICK = 1_200;
/** The window comes in round it (onboarding.css), and it is home by then. */
const ARRIVING_MS = 1_200;

let left: { readonly place: GhostPlace; readonly at: number } | null = null;
let closedAt = Number.NEGATIVE_INFINITY;
let copy: {
  readonly node: HTMLElement;
  readonly flier: GhostFlier;
  readonly timer: number;
} | null = null;

/** Takes the copy off the page, and says where it had got to. */
function dropCopy(): GhostPlace | null {
  if (!copy) return null;
  const { node, flier, timer } = copy;
  copy = null;
  clearTimeout(timer);
  const place = flier.now;
  flier.halt();
  node.remove();
  document.documentElement.toggleAttribute("data-ghost-left", false);
  return { ...place };
}

/** Called by whoever is leaving, with the place the ghost was last drawn at, and the ghost. */
export function leaveGhost(at: GhostPlace, ghost?: GhostLeft): void {
  dropCopy();
  closedAt = performance.now();
  left = { place: { ...at }, at: closedAt };
  if (!ghost) return;
  const node = ghost.body.cloneNode(true) as HTMLElement;
  node.className = "ghost-left";
  delete node.dataset.testid;
  // A picture of the ghost has no life of its own, so what carries it leans it: its head goes first.
  const carry = (across: number) => {
    const by = LEAN * Math.tanh(across / QUICK);
    (node.firstElementChild as HTMLElement | null)?.style.setProperty(
      "rotate",
      `${by.toFixed(2)}deg`,
    );
  };
  const flier = ghostFlier(
    node,
    () => ({ carry, face: () => {}, land: () => {} }),
    () => window.innerWidth,
  );
  flier.stand(at);
  const goHome = async () => {
    if (!(await flier.fly(ghost.home))) return;
    const home = dropCopy();
    // Whoever still comes finds it there.
    if (home && left) left = { ...left, place: home };
  };
  copy = { node, flier, timer: window.setTimeout(goHome, ALONE_MS) };
  document.body.append(node);
  document.documentElement.toggleAttribute("data-ghost-left", true);
  document.documentElement.toggleAttribute("data-arriving", true);
  setTimeout(() => document.documentElement.toggleAttribute("data-arriving", false), ARRIVING_MS);
}

/** Whether setup closed this moment, so that its ghost is still on its way. */
export function ghostIsOnItsWay(): boolean {
  return performance.now() - closedAt < ARRIVING_MS;
}

/** Takes the ghost over, once: the next to ask gets null. */
export function takeGhost(): GhostPlace | null {
  const found = left;
  const standing = dropCopy();
  left = null;
  if (!found || performance.now() - found.at > KEPT_MS) {
    return null;
  }
  return standing ?? found.place;
}
