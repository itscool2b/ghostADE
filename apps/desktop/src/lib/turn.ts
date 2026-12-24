/**
 * A change of look turns the window from where the hand is. A light look grows out of the press as a
 * circle, a dark one takes the light back into the press, and one theme grows over another.
 *
 * The page changes once, whole, and only pictures of it move: the look that hides what is under it
 * lies on top, so a dark window on glass never shows the light one through itself. Only a change
 * the person has just asked for turns. The system's own change, the profile's look as the window
 * opens, reduced motion, a window the processor paints and a webview without view transitions
 * simply change.
 */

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

let press: { readonly at: number; readonly point: Point | null } | null = null;
/** What the turn on its way will do once the webview has its picture of the old look. */
let waiting: (() => void) | null = null;
let running: ViewTransition | null = null;
/** Settles once the window shows the last look it was given: at once, or as its turn ends. */
let shown: Promise<void> = Promise.resolve();

/** Remembers the last press: where the pointer came down, or that it was a key. */
export function watchPresses(page: Window = window): void {
  const listen = { capture: true, passive: true };
  page.addEventListener(
    "pointerdown",
    ({ clientX: x, clientY: y }) => {
      press = { at: performance.now(), point: { x, y } };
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
 * Paints a look by calling `change`, turning the window to it where that is welcome. Settles once
 * the window shows it whole; painting the same look again settles with the turn that is on its way.
 * `ahead` says that the window behind the page has followed the choice already.
 */
export function turn(to: Look, change: () => void, ahead = false): Promise<void> {
  // The last look asked for before the page changes is the one this turn uncovers.
  if (waiting) {
    waiting = change;
    return shown;
  }
  const root = typeof document === "undefined" ? null : document.documentElement;
  const start = typeof document === "undefined" ? undefined : document.startViewTransition;
  if (!root || typeof start !== "function" || document.visibilityState !== "visible") {
    change();
    return shown;
  }
  const { theme: appearance = "", palette: theme = "aura", glass = "none", paint } = root.dataset;
  const kind = turnKind({ appearance, theme }, to, glass !== "none");
  const from = kind && paint !== "cpu" ? hand() : null;
  const style = from && getComputedStyle(root);
  const duration = style ? milliseconds(style.getPropertyValue("--g-dur-ink")) : 0;
  // Choosing again while the window still turns shows the new choice at once.
  if (!kind || !from || !style || duration === 0 || running) {
    if (kind) running?.skipTransition();
    change();
    return shown;
  }
  const easing = style.getPropertyValue("--g-ease").trim();
  waiting = change;
  root.dataset.turn = kind;
  // Light is behind a dark page on glass by now: the picture of the old look keeps a ground of its own.
  if (ahead && kind === "grow" && appearance === "dark" && glass !== "none")
    root.style.setProperty("--turn-ground", style.getPropertyValue("--g-window"));
  const transition = start.call(document, () => {
    const last = waiting;
    waiting = null;
    // Nothing fades to the new look on its own while the window turns to it (motion.css).
    root.dataset.turning = "";
    last?.();
  });
  running = transition;
  const settled = () => {
    delete root.dataset.turning;
  };
  transition.ready.then(() => {
    settled();
    if (kind === "fade") return;
    const at = `at ${from.x}px ${from.y}px`;
    const circles = [
      `circle(0px ${at})`,
      `circle(${turnReach(from, window.innerWidth, window.innerHeight)}px ${at})`,
    ];
    root.animate(
      { clipPath: kind === "grow" ? circles : circles.reverse() },
      {
        duration,
        easing,
        fill: "both",
        pseudoElement: `::view-transition-${kind === "grow" ? "new" : "old"}(root)`,
      },
    );
  }, settled);
  const over = () => {
    running = null;
    delete root.dataset.turn;
    root.style.removeProperty("--turn-ground");
  };
  shown = transition.finished.then(over, over);
  return shown;
}
