/**
 * A change of look turns the window from where the hand is. A light look grows out of the press as a
 * circle, a dark one takes the light back into the press, and one theme grows over another.
 *
 * The page changes once, whole, and only pictures of it move: the look that hides what is under it
 * lies on top, so a dark window on glass never shows the light one through itself. Only a change
 * the person has just asked for turns. The system's own change, the profile's look as the window
 * opens, reduced motion, a window the processor paints and a webview without view transitions
 * simply change, everything at once.
 *
 * What stands behind a dark page on glass is dark for as long as the page is: the window turns light
 * only once the page covers it, and dark before the page does (Rust's `appearance`).
 */

import { afterPaint } from "./ready";

export interface Look {
  readonly appearance: string;
  readonly theme: string;
}

/** How one look gives way to the next. */
export type TurnKind = "grow" | "shrink" | "fade";

/** Null when nothing changes. Light is opaque in every theme; dark is clear where the window is glass. */
export function turnKind(from: Look, to: Look, glass: boolean): TurnKind | null {
  if (from.appearance === to.appearance && from.theme === to.theme) return null;
  if (to.appearance === "light") return "grow";
  if (from.appearance === "light") return "shrink";
  return glass ? "fade" : "grow";
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The radius that takes a circle around `at` past the window's furthest corner. */
export const turnReach = (at: Point, width: number, height: number): number =>
  Math.ceil(Math.hypot(Math.max(at.x, width - at.x), Math.max(at.y, height - at.y)));

/** Long enough for a save to answer; after this the change is not what the hand has just done. */
const FRESH = 1500;

/**
 * The part of a turn after which a look that grows covers all but the window's last corner, its whole
 * top edge with it. The window follows then, so its title bar turns as the page comes to it.
 */
const COVERED = 0.6;

/**
 * How long the pictures stay once a light look covers a dark page on glass: a few frames, in which the
 * page takes its own ground back unseen.
 */
const STAYS = 80;

let press: { readonly at: number; readonly point: Point | null } | null = null;
/** What a press came down on while pictures of the page moved over it. */
let under: Element | null = null;
/** What the turn on its way will do once the webview has its picture of the old look, and the window is ready. */
let waiting: (() => void) | null = null;
let running: ViewTransition | null = null;
/** The ghost's flight to New chat: an older Safari's engine does not say itself what is moving. */
let flying: ViewTransition | null = null;
/** Settles once the page covers the window with the last look it was given: at once, or in its turn. */
let shown: Promise<void> = Promise.resolve();

/** What takes the keyboard when it is pressed. */
const TAKES_FOCUS =
  "a[href], button, input, select, summary, textarea, [contenteditable], [tabindex]";

/** The click of a press that came down on `down`: for it, or for what holds it and where it ended. */
function passOn(click: MouseEvent, down: Element): void {
  const up = document.elementFromPoint(click.clientX, click.clientY);
  let meant: Element | null = down;
  while (meant && !meant.contains(up)) meant = meant.parentElement;
  if (!meant || meant === document.documentElement) return;
  meant.closest<HTMLElement>(TAKES_FOCUS)?.focus({ preventScroll: true });
  meant.dispatchEvent(new MouseEvent("click", click));
}

/** Tells of a flight that has begun, so that a press ends it as it ends a turn (`watchPresses`). */
export function flies(flight: ViewTransition): void {
  flying = flight;
  const landed = () => {
    if (flying === flight) flying = null;
  };
  void flight.finished.then(landed, landed);
}

/**
 * Remembers the last press: where the pointer came down, or that it was a key.
 *
 * While pictures of the page move, in a turn or in the ghost's flight to New chat, the webview has a
 * press meet the root and nothing on it, whatever `pointer-events` says. Such a press ends them, and
 * its click goes on to what lay under it, so a second choice made in a hurry is never lost.
 */
export function watchPresses(page: Window = window): void {
  const listen = { capture: true, passive: true };
  page.addEventListener(
    "pointerdown",
    ({ clientX: x, clientY: y, target }) => {
      press = { at: performance.now(), point: { x, y } };
      under = null;
      if (target !== document.documentElement) return;
      const moving = document.activeViewTransition ?? running ?? flying;
      if (!moving) return;
      moving.skipTransition();
      under = document.elementFromPoint(x, y);
    },
    listen,
  );
  page.addEventListener(
    "click",
    (event) => {
      const down = under;
      under = null;
      if (down && event.target === document.documentElement) passOn(event, down);
    },
    listen,
  );
  page.addEventListener(
    "keydown",
    () => {
      press = { at: performance.now(), point: null };
    },
    listen,
  );
}

/** Where the hand is: the press, or the middle of the control a key was pressed on. */
function hand(): Point | null {
  if (!press || performance.now() - press.at > FRESH) return null;
  if (press.point) return press.point;
  const box = document.activeElement?.getBoundingClientRect();
  if (!box || box.width === 0 || document.activeElement === document.body) return null;
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

const milliseconds = (value: string) =>
  Number.parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000) || 0;

/**
 * Changes the look at once. What eases under a hand stands still for it, as it does while the window
 * turns (motion.css), or a list's words would come a beat after the page they are read on.
 */
function simply(root: HTMLElement, change: () => void): void {
  root.dataset.turning = "";
  change();
  // The page takes the new look now, while nothing eases.
  void getComputedStyle(document.body).backgroundColor;
  void afterPaint().then(() => {
    // A turn that has begun meanwhile lets go by itself.
    if (!running) delete root.dataset.turning;
  });
}

/** Does what waits, which may be a choice made later than the one it waited for. */
function changeNow(): void {
  const last = waiting;
  waiting = null;
  last?.();
}

/**
 * Paints a look by calling `change`, turning the window to it where that is welcome. Settles once
 * the window behind the page may follow, for the look covers it; painting the same look again settles
 * with the turn that is on its way. `windowFirst` has the window go dark: asked where a light page is
 * about to be clear over it, and waited for.
 */
export function turn(
  to: Look,
  change: () => void,
  windowFirst?: () => Promise<unknown>,
): Promise<void> {
  // The last look asked for before the page changes is the one this turn uncovers.
  if (waiting) {
    waiting = change;
    return shown;
  }
  if (typeof document === "undefined") {
    change();
    return shown;
  }
  const root = document.documentElement;
  const { theme: appearance = "", palette: theme = "aura", glass = "none", paint } = root.dataset;
  const kind = turnKind({ appearance, theme }, to, glass !== "none");
  if (!kind) {
    change();
    return shown;
  }
  const start = document.startViewTransition;
  const asked = document.visibilityState === "visible" ? hand() : null;
  const from = typeof start === "function" && paint !== "cpu" ? asked : null;
  const style = from && getComputedStyle(root);
  const duration = style ? milliseconds(style.getPropertyValue("--g-dur-ink")) : 0;
  // Until it answers the page stays as it is, light and opaque, whether it turns or simply changes.
  const ready = asked && kind === "shrink" && glass !== "none" ? windowFirst?.() : undefined;
  // Choosing again while the window still turns shows the new choice at once.
  if (!from || !style || duration === 0 || running) {
    running?.skipTransition();
    if (!ready) {
      simply(root, change);
      return shown;
    }
    waiting = change;
    shown = ready.then(() => simply(root, changeNow));
    return shown;
  }
  const easing = style.getPropertyValue("--g-ease").trim();
  waiting = change;
  root.dataset.turn = kind;
  // The picture of a dark page is clear where the glass was. The glass stays behind it for as long as
  // the window does; once light is there instead, the picture gets a ground about as dark (motion.css).
  const leaves = kind === "grow" && appearance === "dark" && glass !== "none";
  const night = style.getPropertyValue("--g-window").trim();
  const ground = () => root.style.setProperty("--turn-ground", `rgb(from ${night} r g b / 85%)`);
  const update = () => {
    // Nothing fades to the new look on its own while the window turns to it (motion.css).
    root.dataset.turning = "";
    if (leaves) root.dataset.turnGlass = "";
    changeNow();
  };
  const transition = start.call(document, ready ? () => ready.then(update) : update);
  running = transition;
  let circle: Animation | undefined;
  // The page takes its own ground back at once: while it faded in, the window would show through.
  const ownGround = () => {
    if (root.dataset.turnGlass === undefined) return;
    delete root.dataset.turnGlass;
    void getComputedStyle(document.body).backgroundColor;
  };
  // Cut short before its pictures were taken, a turn has nothing to move.
  const cut = () => {};
  const covered = transition.ready.then(async () => {
    if (kind === "fade") return;
    const at = `at ${from.x}px ${from.y}px`;
    const circles = [
      `circle(0px ${at})`,
      `circle(${turnReach(from, window.innerWidth, window.innerHeight)}px ${at})`,
    ];
    circle = root.animate(
      { clipPath: kind === "grow" ? circles : circles.reverse() },
      {
        duration,
        easing,
        fill: "both",
        pseudoElement: `::view-transition-${kind === "grow" ? "new" : "old"}(root)`,
      },
    );
    if (root.dataset.turnGlass !== undefined) {
      // Under the picture that hides it whole. WebKit draws the page once before it says that a
      // transition is over, and for that frame the window was all there was behind its words.
      circle.onfinish = ownGround;
      root.animate({}, { duration: duration + STAYS, pseudoElement: "::view-transition" });
    }
    if (kind !== "grow") return;
    await new Promise((later) => setTimeout(later, duration * COVERED));
    if (leaves && running === transition) ground();
  }, cut);
  const over = () => {
    // Its last frame would hold for the next turn's pictures as well, and cut one of them away.
    circle?.cancel();
    running = null;
    delete root.dataset.turn;
    root.style.removeProperty("--turn-ground");
    ownGround();
    // Controls ease again. That styles the whole page once more, so it waits until nothing moves.
    delete root.dataset.turning;
  };
  const done = transition.finished.then(over, over);
  shown = kind === "grow" ? Promise.race([covered, done]) : done;
  return shown;
}
