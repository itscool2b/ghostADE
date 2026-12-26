/**
 * Keeping a scrolling log pinned to its bottom while content streams in, without fighting a reader
 * who scrolls up. `useStickToBottom` (hooks.ts) wires a scroll container's events to a
 * `StickToBottom`; the logic lives here, free of the DOM, so its timing is testable.
 *
 * Two traps decide the design. A streaming turn commits about every 16 ms and each commit re-pins,
 * so a reader's scroll has to be noticed before the next commit undoes it; and WebKit dispatches
 * `scroll` after that next commit, so the scroll event comes too late. So the reader's intent (a
 * wheel or touch gesture, a key, pressing the scrollbar, moving keyboard focus into the log)
 * releases the pin at once, before the scroll lands. Position alone is a poor witness: the browser
 * moves `scrollTop` by a few pixels on its own (clamping as the last block's entrance animation
 * settles, WebKit's scrolling thread catching up with a write), and in a frame where the content
 * also grows that looks just like a reader's small scroll. So an upward move with no intent behind
 * it only counts when it is too large to be the browser settling (a screen reader, a focus that
 * scrolls into view). Only a downward scroll that ends near the bottom pins again, and the scroll
 * event that echoes the controller's own write is recognised by its position and ignored.
 */

/** What the controller reads and writes on the scroll container (an `HTMLElement` in the app). */
export interface Scroller {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/**
 * What a log shows its reader: its end, which it follows, or, once they have let go, a place away
 * from it. While all of the log is in view there is no way back to the end to offer.
 */
export type LogView = "end" | "away" | "all";

/** A downward scroll by the reader that ends this close to the bottom pins the view again. */
export const REPIN_DISTANCE = 64;

/**
 * An upward move larger than this releases the pin even without an intent event; smaller ones are
 * the browser settling. Above the few pixels WebKit and the entrance animation move, and below the
 * smallest scroll a screen reader or a focus change makes (a line or more).
 */
export const UNANNOUNCED_SCROLL = 48;

/**
 * Movement under a pixel is rounding (scroll positions are fractional on scaled displays), and an
 * upward move that ends this close to the bottom is the browser clamping after content shrank.
 */
const ROUNDING = 1;
const CLAMP_SLACK = 2;

export class StickToBottom {
  readonly #scroller: Scroller;
  readonly #onView?: (view: LogView) => void;
  readonly #onFollowed?: () => void;
  #pinned = true;
  /** What was last told of it. */
  #view: LogView = "end";
  /** The position last written or seen: an echo of a write matches it, a reader's scroll does not. */
  #lastTop: number;

  /**
   * `onFollowed` hears of each step to the bottom that moved the view, the browser's own step to a
   * bottom that has come up as well.
   */
  constructor(scroller: Scroller, onView?: (view: LogView) => void, onFollowed?: () => void) {
    this.#scroller = scroller;
    this.#onView = onView;
    this.#onFollowed = onFollowed;
    this.#lastTop = scroller.scrollTop;
  }

  get pinned(): boolean {
    return this.#pinned;
  }

  /** Content or the container changed size (a commit, a resize): follow to the bottom if pinned. */
  follow(): void {
    const scroller = this.#scroller;
    if (this.#hidden) return;
    if (this.#fits) {
      // Nothing to scroll (a fresh turn, say): follow again from here.
      this.#setPinned(true);
      this.#lastTop = scroller.scrollTop;
      return;
    }
    // A large scroll up whose event has not arrived yet (WebKit) and that had no intent event.
    if (this.#pinned && this.#scrolledUpFrom(this.#lastTop)) this.#setPinned(false);
    if (!this.#pinned) {
      // It may have been all in view when its reader let go.
      this.#tell();
      return;
    }
    const known = this.#lastTop;
    const from = scroller.scrollTop;
    scroller.scrollTop = scroller.scrollHeight;
    // Read back the clamped position, to recognise this write's own scroll event.
    this.#lastTop = scroller.scrollTop;
    if (this.#lastTop !== from || from !== known) this.#onFollowed?.();
  }

  /** A `scroll` event. */
  onScroll(): void {
    const scroller = this.#scroller;
    if (this.#hidden) return;
    const top = scroller.scrollTop;
    const previous = this.#lastTop;
    if (Math.abs(top - previous) < ROUNDING) return; // the echo of a write, or no movement
    this.#lastTop = top;
    if (top < previous) {
      if (this.#scrolledUpFrom(previous)) this.#setPinned(false);
    } else if (this.#distance() <= REPIN_DISTANCE) {
      this.#setPinned(true);
    }
  }

  /**
   * The reader means to scroll up or to look around (wheel up, touch drag, a key, pressing the
   * scrollbar, keyboard focus moving into the log): stop following now, before the scroll lands.
   */
  release(): void {
    this.#setPinned(false);
  }

  /** The reader explicitly asks to return to the latest output. */
  pin(): void {
    this.#lastTop = this.#scroller.scrollTop;
    this.#setPinned(true);
    this.follow();
  }

  #setPinned(pinned: boolean): void {
    if (this.#pinned === pinned) return;
    this.#pinned = pinned;
    this.#tell();
  }

  #tell(): void {
    const view = this.#pinned ? "end" : !this.#hidden && this.#fits ? "all" : "away";
    if (this.#view === view) return;
    this.#view = view;
    this.#onView?.(view);
  }

  /** A virtual layout compensated for measured rows; this is not a reader's scroll gesture. */
  acknowledgeAdjustment(): void {
    if (!this.#hidden) this.#lastTop = this.#scroller.scrollTop;
  }

  /**
   * The log is not laid out: it is behind Settings (App.tsx). It then stands at 0 and has nothing
   * to scroll, which says nothing about where its reader was.
   */
  get #hidden(): boolean {
    return this.#scroller.clientHeight === 0;
  }

  /** All of the log is in view. */
  get #fits(): boolean {
    return this.#scroller.scrollHeight <= this.#scroller.clientHeight;
  }

  #distance(): number {
    const scroller = this.#scroller;
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  }

  #scrolledUpFrom(previous: number): boolean {
    return (
      this.#scroller.scrollTop < previous - UNANNOUNCED_SCROLL && this.#distance() > CLAMP_SLACK
    );
  }
}

/** Whether a wheel event scrolls up. A ctrl-wheel is a zoom or pinch gesture, not a scroll. */
export function isScrollUpWheel(event: {
  readonly deltaY: number;
  readonly ctrlKey: boolean;
}): boolean {
  return event.deltaY < 0 && !event.ctrlKey;
}

/** Whether a key press scrolls up: PageUp, ArrowUp, Home, or Shift+Space. */
export function isScrollUpKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
}): boolean {
  switch (event.key) {
    case "PageUp":
    case "ArrowUp":
    case "Home":
      return true;
    case " ":
      return event.shiftKey;
    default:
      return false;
  }
}

/** Whether a key moves a log at all, whichever way: with Option, a Mac's arrows go by a page. */
export function isScrollKey({ key }: { readonly key: string }): boolean {
  return /^(Page(Up|Down)|Arrow(Up|Down)|Home|End| )$/.test(key);
}

/** What moves a long log for its reader, whose rows beyond the view are not drawn yet. */
export interface LogMoves {
  /**
   * To a place among the rows that are drawn, or to an end, with its rows in the same frame. While
   * the browser still scrolls for the reader, as soon as it is done (`lib/ownScroll.ts`).
   */
  goTo(place: number | "start" | "end"): void;
  /** A key is about to move it by a line or a page: the rows on that way are drawn before it does. */
  ready(towards: -1 | 1): void;
  /**
   * The same key while a jump still waits: the list goes on from there by itself, in the step that
   * makes the jump, and the browser is to leave the key alone. Says whether there is one.
   */
  goOn(towards: -1 | 1, by: "line" | "page"): boolean;
}

/** The end of the log a key goes to: Home and End, and Command with an arrow on a Mac. */
export function edgeKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}): "start" | "end" | null {
  if (event.shiftKey || event.altKey) return null;
  if (event.key === "Home" || (event.metaKey && event.key === "ArrowUp")) return "start";
  if (event.key === "End" || (event.metaKey && event.key === "ArrowDown")) return "end";
  return null;
}

/** Which way a key moves the log by a line or a page: -1 is up. */
export function stepKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}): -1 | 1 | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  if (isScrollUpKey(event)) return -1;
  return event.key === "PageDown" || event.key === "ArrowDown" || event.key === " " ? 1 : null;
}

/**
 * Whether a scroll-up key press (`isScrollUpKey`) scrolls this log. Keys scroll the focused
 * element's scroll container; with nothing focused (`onPage`: the event's target is the page
 * itself) WebKit and Chromium scroll whatever was last clicked. A key typed into a field elsewhere
 * scrolls nothing here.
 */
export function keyScrollsLog(where: {
  readonly inLog: boolean;
  readonly onPage: boolean;
  readonly lastPressInLog: boolean;
}): boolean {
  return where.inLog || (where.onPage && where.lastPressInLog);
}

/**
 * Whether a pointer press on the log means the reader takes over the scrolling: a press on the
 * container itself (its scrollbar, not its content) or a middle-button press (autoscroll).
 */
export function pressTakesOver(press: {
  readonly onContainer: boolean;
  readonly button: number;
}): boolean {
  return press.onContainer || press.button === 1;
}
