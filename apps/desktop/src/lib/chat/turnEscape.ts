import { composing } from "../composing";
import { afterPaint } from "../ready";

/**
 * Escape, in a chat, stops the agent's turn, and pressed again it kills it. Escape also closes
 * every menu, note and mode around the chat, so a press meant for one of those must never get as
 * far as the agent (owner, 23 December 2026: leaving Annotate "actually just exits the agent").
 *
 * A press is the turn's only when nothing else took it, it was made in the chat itself and not in a
 * pane beside it, and it does not follow straight on one that closed something: people press Escape
 * twice, and hold it down. That is counted from when they could see it closed, not from the press:
 * whoever sees nothing happen on a slow computer presses again.
 */

/** How long after something has closed the next press is still about that. */
export const ESCAPE_GRACE_MS = 400;
/** A mode that ends later than this after a press was ended by something else. */
const LATE_MS = 3000;
/** Two clocks this far apart are not the same one. */
const CLOCKS_MS = 10_000;

/** The panes beside the chat: the browser, the device, the game (shell.css) and the canvas. */
const BESIDE = ".ui-pane, .canvas-pane";

type Press = Pick<
  KeyboardEvent,
  "key" | "keyCode" | "repeat" | "isComposing" | "defaultPrevented" | "timeStamp" | "target"
>;

interface Pressed {
  readonly event: Press;
  /** When it was made. */
  readonly at: number;
  /** It came to whoever asks whether it is free. Some answers stop it on the way there. */
  asked: boolean;
  /** Until when the next press is still about what this one closed. */
  until: number;
}

const beside = (target: EventTarget | null): boolean =>
  typeof Element !== "undefined" && target instanceof Element && target.closest(BESIDE) !== null;

export class TurnEscape {
  readonly #now: () => number;
  readonly #painted: () => Promise<void>;
  /** The press under way, or the last one. */
  #last: Pressed | null = null;
  /** The last one before it that closed something. */
  #before: Pressed | null = null;

  constructor(now = () => performance.now(), painted: () => Promise<void> = afterPaint) {
    this.#now = now;
    this.#painted = painted;
  }

  /** Every key as it goes down, before anything has answered it. */
  pressed(event: Press): void {
    if (event.key !== "Escape" || event.repeat) return;
    const last = this.#last;
    // Whoever answered a press has said so on it by now, or kept it from being asked about.
    if (last && (!last.asked || last.event.defaultPrevented)) this.#before = last;
    // When it was made, for a slow computer hears it late. A Linux window's keys can carry another
    // clock's time.
    const now = this.#now();
    const ago = now - event.timeStamp;
    const at = ago >= 0 && ago < CLOCKS_MS ? event.timeStamp : now;
    this.#last = { event, at, asked: false, until: 0 };
    this.#hold(this.#last);
  }

  /** Whether a press that nobody has taken so far is free. Whoever takes it then prevents it. */
  free(event: Press): boolean {
    if (event.key !== "Escape" || event.repeat) return false;
    if (event.defaultPrevented || composing(event) || beside(event.target)) return false;
    if (this.#last?.event !== event) this.pressed(event);
    const press = this.#last;
    if (!press) return false;
    press.asked = true;
    return press.at >= (this.#before?.until ?? 0);
  }

  /**
   * A mode that Escape leaves is over. That can be long after the press: a page ends Annotate
   * itself first, and says so.
   */
  left(): void {
    const press = this.#last;
    if (press && this.#now() - press.at < LATE_MS) this.#hold(press);
  }

  /** Every next press is about this one until what it closed was seen to be gone, and a while on. */
  #hold(press: Pressed): void {
    press.until = Number.POSITIVE_INFINITY;
    void this.#painted().then(() => {
      press.until = this.#now() + ESCAPE_GRACE_MS;
    });
  }
}

/**
 * One keyboard, one record. What closed can be a view that hid the chat (Settings), so the chat
 * itself would not have heard the press it is about to be told the second one of.
 */
export const turnEscape = new TurnEscape();
if (typeof window !== "undefined")
  window.addEventListener("keydown", (event) => turnEscape.pressed(event), true);
