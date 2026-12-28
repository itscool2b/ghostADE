/**
 * What a press opens in a chat comes under the line that was pressed, and that line stays where it
 * was. The list goes along only as far as it takes to show what opens, and never carries the line
 * into the upper quarter of its window: from there on there is something to read, and more of it
 * below. Until 26 December 2026 a chat that stood at its end stayed there, and the line went up and
 * away, out of the window with a long one.
 *
 * Free of the DOM, so it is tested as it is. Every place is one in the list, from its top.
 */

/** What opens in the log itself. A menu opens over it. */
const OPENS = "summary, [aria-expanded]:not([aria-haspopup]), [data-more]";

/** The control that was pressed, if it opens something: a fold's line, a step's, "Show all". */
export function opener(target: EventTarget | null): HTMLElement | null {
  const control = target instanceof Element ? target.closest<HTMLElement>(OPENS) : null;
  if (control === null || control.matches("[data-more]")) return control;
  const fold = control.matches("summary") ? control.closest("details") : null;
  const closed = fold
    ? !fold.open || fold.dataset.reveal === "close"
    : control.getAttribute("aria-expanded") === "false";
  return closed ? control : null;
}

/** What was pressed, as it stood then. */
export interface Pressed {
  /** Where its line begins and ends in its row. */
  readonly head: number;
  readonly foot: number;
  /** How much of the list came after it. */
  readonly below: number;
  /** How far under the line the window ended. */
  readonly room: number;
  /** Its reader followed the end of the list. */
  readonly followed: boolean;
}

/** The list as it is now. */
export interface Opening {
  /** Where the row of what was pressed begins. */
  readonly row: number;
  readonly total: number;
  /** The height of the window, whether or not a prompt's line takes some of it. */
  readonly window: number;
  /** How far the opening has come, from 0 to 1. */
  readonly part: number;
  /** What opens glides open, or it is there at once and only the list takes its time. */
  readonly glides: boolean;
  /** How many pixels of it are to come. */
  readonly rest: number;
  /** The agent is at work, and writes on at the end. */
  readonly running: boolean;
}

/** So little after it is a turn's last line and the space under it: they stay in view as well. */
const LAST = 96;
/** The space under what opened. */
const AIR = 16;
/** The part of the window that what opened may take, its line included. */
const MOST = 0.75;

/** Where the window ends while it opens. */
export function windowEnd(pressed: Pressed, now: Opening): number {
  const line = now.row + pressed.head;
  const from = line + pressed.room;
  // Nobody pressed what is below the window. Whoever reads above it stays where they are.
  if (pressed.room <= 0) return from;
  const opened = now.total - pressed.below;
  // Whoever follows an agent at work goes on doing so past something small.
  const small = now.running && opened + now.rest - (now.row + pressed.foot) <= LAST;
  const follows = pressed.followed && (pressed.below <= LAST || small);
  const wanted = Math.max(0, (follows ? now.total : opened + AIR * now.part) - from);
  const most = Math.max(0, line + now.window * MOST - from);
  return (
    from + (now.glides ? Math.min(wanted, most * now.part) : Math.min(wanted, most) * now.part)
  );
}
