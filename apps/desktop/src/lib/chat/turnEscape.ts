import { composing } from "../composing";

/**
 * Escape, in a chat, stops the agent's turn, and pressed again it kills it. Escape also closes
 * every menu, note and mode around the chat, so a press meant for one of those must never get as
 * far as the agent (owner, 23 December 2026: leaving Annotate "actually just exits the agent").
 *
 * A press is the turn's only when nothing else took it, it was made in the chat itself and not in a
 * pane beside it, and it does not follow straight on one that closed something: people press Escape
 * twice, and hold it down.
 */

/** How long after a press that closed something the next one is still about that. */
export const ESCAPE_GRACE_MS = 400;

/** The panes beside the chat: the browser, the device, the game (shell.css) and the canvas. */
const BESIDE = ".ui-pane, .canvas-pane";

type Press = Pick<
  KeyboardEvent,
  "key" | "keyCode" | "repeat" | "isComposing" | "defaultPrevented" | "timeStamp" | "target"
>;

const beside = (target: EventTarget | null): boolean =>
  typeof Element !== "undefined" && target instanceof Element && target.closest(BESIDE) !== null;

export class TurnEscape {
  /** When a press was last taken by something other than the turn. */
  #taken = Number.NEGATIVE_INFINITY;
  /** The press under way: what it leaves behind if the turn does not get it. */
  #before = Number.NEGATIVE_INFINITY;

  /** Every key as it goes down, before anything has answered it (the window's capture phase). */
  pressed(event: Press): void {
    if (event.key !== "Escape" || event.repeat) return;
    this.#before = this.#taken;
    // Taken until the window hears it unanswered: some answers stop it on the way here.
    this.#taken = event.timeStamp;
  }

  /** Whether a press that reached the window stops the turn. */
  stops(event: Press): boolean {
    if (event.key !== "Escape" || event.repeat) return false;
    if (event.defaultPrevented || composing(event) || beside(event.target)) return false;
    // Nobody took this one, so it holds back none after it: a third press gets through.
    this.#taken = this.#before;
    return event.timeStamp - this.#before >= ESCAPE_GRACE_MS;
  }
}
