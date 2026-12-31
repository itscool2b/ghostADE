/**
 * Keyboard focus never falls to nothing (owner, 17 November 2026: after a shortcut in the
 * terminal, "I have to click back into the terminal to press another key"). When focus ends on the
 * page itself, with no control holding it, the control that held it last and is still on screen
 * takes it back: the terminal, after Settings or the Dashboard closes, after a chat switch, after
 * a palette or menu goes away, and when the window comes back to the front.
 *
 * In a list marked `data-goes-on` a row can leave with the keyboard on it (a chat brought back, one
 * set aside). The keyboard then goes on with the same control of the row in its place. When no row
 * is left, or what left stood in none, it goes on with the list's last control: the way back.
 *
 * Focus the person moved on purpose is left alone: a click on something that takes no focus (text
 * to select, the empty part of a pane) leaves focus where the click put it, and dialogs return
 * focus to whatever opened them themselves.
 */

const HISTORY = 8;
/** A focus loss this soon after a press is the press's doing. */
const PRESS_MS = 400;

export interface FocusReturn {
  /** Gives focus back if it fell to nothing; whether it did. */
  restore(): boolean;
  /** Restores once the page has painted what changed, after a view or a chat switch. */
  restoreSoon(): void;
  /** What held focus has left the page. Not every engine says so, and a press is left alone. */
  left(): void;
  dispose(): void;
}

/** A control that had focus, and where it stood in a list that goes on: `at` is its row, or -1. */
interface Held {
  readonly element: HTMLElement;
  readonly list: Element | null;
  readonly kind: string;
  readonly at: number;
}

const rowsOf = (list: Element, kind: string) =>
  [...list.querySelectorAll("li")].filter((row) => row.className === kind);

function hold(element: HTMLElement): Held {
  const list = element.closest("[data-goes-on]");
  const row = list && element.closest("li");
  const kind = row?.className ?? "";
  return { element, list, kind, at: row ? rowsOf(list, kind).indexOf(row) : -1 };
}

/** What stands in for a control that has left a list that goes on. */
function inItsPlace({ element, list, kind, at }: Held): HTMLElement | null {
  if (element.isConnected || !list?.isConnected) return null;
  const rows = at < 0 ? [] : rowsOf(list, kind);
  const row = rows[Math.min(at, rows.length - 1)];
  const buttons = [...(row ?? list).querySelectorAll("button")];
  return (
    (row ? buttons.find((button) => button.className === element.className) : buttons.at(-1)) ??
    null
  );
}

/** Whether `element` can take focus where it is now: in the page, shown, not inert or disabled. */
export function focusable(element: HTMLElement, win: Pick<Window, "getComputedStyle">): boolean {
  if (!element.isConnected) return false;
  if (element.closest("[hidden], [inert]")) return false;
  if ((element as HTMLButtonElement).disabled === true) return false;
  if (element.getClientRects().length === 0) return false;
  return win.getComputedStyle(element).visibility !== "hidden";
}

export function createFocusReturn(doc: Document = document, win: Window = window): FocusReturn {
  let recent: Held[] = [];
  let pressedAt = Number.NEGATIVE_INFINITY;
  let queued = false;
  let disposed = false;

  const empty = () => {
    const active = doc.activeElement;
    return active === null || active === doc.body || active === doc.documentElement;
  };

  const restore = (): boolean => {
    if (disposed || !empty()) return false;
    // A dialog returns focus to its opener itself.
    if (doc.querySelector("dialog[open]")) return false;
    for (const held of recent) {
      const element = inItsPlace(held) ?? held.element;
      if (!focusable(element, win)) continue;
      element.focus({ preventScroll: true });
      if (doc.activeElement === element) return true;
    }
    return false;
  };

  const restoreSoon = () => {
    if (queued || disposed) return;
    queued = true;
    // After React has committed and the browser laid out what changed.
    win.requestAnimationFrame(() => {
      win.setTimeout(() => {
        queued = false;
        restore();
      }, 0);
    });
  };

  const onFocusIn = (event: FocusEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.focus !== "function" || target === doc.body) return;
    // The tour reads out one heading after another. None of them is a place to go back to, and a
    // chapter of them would push out the one that is.
    if (target.closest(".tour")) return;
    const others = recent.filter(({ element }) => element !== target);
    recent = [hold(target), ...others].slice(0, HISTORY);
  };
  const onPress = () => {
    pressedAt = win.performance.now();
  };
  const left = () => {
    if (win.performance.now() - pressedAt >= PRESS_MS) restoreSoon();
  };
  const onFocusOut = (event: FocusEvent) => {
    if (event.relatedTarget === null) left();
  };
  const onWindowFocus = () => restoreSoon();

  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("focusout", onFocusOut, true);
  doc.addEventListener("pointerdown", onPress, true);
  win.addEventListener("focus", onWindowFocus);

  return {
    restore,
    restoreSoon,
    left,
    dispose: () => {
      disposed = true;
      doc.removeEventListener("focusin", onFocusIn, true);
      doc.removeEventListener("focusout", onFocusOut, true);
      doc.removeEventListener("pointerdown", onPress, true);
      win.removeEventListener("focus", onWindowFocus);
      recent = [];
    },
  };
}

let shared: FocusReturn | null = null;

/** The window's one focus return, installed by the app at start. */
export function installFocusReturn(): FocusReturn {
  shared ??= createFocusReturn();
  return shared;
}

/** Gives focus back after a view change, when the app installed it. */
export function restoreFocusSoon(): void {
  shared?.restoreSoon();
}

/** The control that had focus has left the page, and nothing took it over. */
export function focusLeft(): void {
  shared?.left();
}
