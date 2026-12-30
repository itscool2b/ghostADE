/**
 * What the tour asks you to do, seen from the window: a watcher reads whether it is done from the
 * control itself, and a keeper puts a pane you opened back as it was. The tour never presses what it
 * asks you to press, so whatever opens is opened by you.
 *
 * The words are the stops' own (lib/tour/stops.ts). Two steps are only rehearsed, because the real
 * press would do more than show: Enter in New chat's first prompt (NewChat's `rehearsal`) and
 * Terminal in a chat (ChatView's `rehearsesView`), which would start the agent's own interface.
 */

/** How far you are with what a stop asks: not begun, half way (now the other step), or done. */
export type Far = "todo" | "next" | "done";

/** The one element that is on screen for a selector. */
export function drawn(selector: string): HTMLElement | null {
  for (const node of document.querySelectorAll<HTMLElement>(selector))
    if (node.getClientRects().length > 0) return node;
  return null;
}

const isDrawn = (selector: string) => () => drawn(selector) !== null;

/** Done the moment it is there. */
const once = (there: () => boolean) => (): (() => Far) | null =>
  there() ? null : () => (there() ? "done" : "todo");

/** Done when it was there and is gone again: opened and closed, there and back. */
const thereAndBack =
  (there: () => boolean, possible: () => boolean = () => true) =>
  (): (() => Far) | null => {
    if (there() || !possible()) return null;
    let been = false;
    return () => {
      const now = there();
      been ||= now;
      return now ? "next" : been ? "done" : "todo";
    };
  };

const AGENTS = '[data-tour="agents"] details';
const TERMINAL = '[data-testid="chat-view-terminal"]';

/** Each asks anew what is true as the tour arrives, and is null where there is nothing to do. */
const WATCHERS: Readonly<Record<string, () => (() => Far) | null>> = {
  "new-chat": once(isDrawn('[data-testid="new-chat"]')),
  // Closing, its list is on its way out for a moment and still open to the document.
  agents: thereAndBack(isDrawn(`${AGENTS}[open]:not([data-closing])`), isDrawn(AGENTS)),
  search: thereAndBack(isDrawn("dialog.command-palette[open]")),
  "chat-view": thereAndBack(
    isDrawn(`${TERMINAL}[aria-pressed="true"]`),
    isDrawn(`${TERMINAL}:not([aria-disabled="true"])`),
  ),
  "side-chat": once(isDrawn('[data-tour="side-chat"][aria-expanded="true"]')),
  browser: once(isDrawn('[data-tour="browser"][aria-expanded="true"]')),
  terminal: once(isDrawn('[data-tour="terminal"][aria-expanded="true"]')),
};

/**
 * What to watch at a stop, or null where nothing is asked: it is so already, or this chat cannot.
 * `sent` says whether the first prompt was sent off in its rehearsal.
 */
export function watcher(stop: string, sent: () => boolean): (() => Far) | null {
  if (stop === "first-message") return () => (sent() ? "done" : "todo");
  return WATCHERS[stop]?.() ?? null;
}

/** How long what was done stays to be looked at before the tour goes on, in ms. */
export const HOLD_MS = 900;
/** The same for a pane, once it has something to show. */
export const HOLD_PANE_MS = 1_800;
/** A pane that shows nothing by then is waited for no longer, in ms. */
export const LATE_PANE_MS = 6_000;

/** What there is to look at in a pane you opened: a first shell says nothing for a second or two. */
const SIGHTS: Readonly<Record<string, () => boolean>> = {
  "side-chat": isDrawn(".side-chat-panel"),
  browser: isDrawn(".browser-panel"),
  terminal: () => /\S/.test(drawn(".terminal-panel .xterm-accessibility-tree")?.textContent ?? ""),
};
export const opensPane = (stop: string) => stop in SIGHTS;
/** Whether what a stop asked you to open has something to show. */
export const shows = (stop: string) => SIGHTS[stop]?.() ?? true;

/** The pane each control of the chat's header opens beside or under the conversation. */
export const PANES: Readonly<Record<string, string>> = {
  "side-chat": ".side-chat-panel",
  browser: ".browser-panel",
  "browser-divider": ".browser-panel",
  device: ".device-panel",
  game: ".game-panel",
  terminal: ".terminal-panel",
  changes: ".changes-panel",
};

/** The chat's own shells, so that one opened only to see it is closed again. */
export interface Shells {
  /** The tabs open now, by id. */
  readonly tabs: () => readonly string[];
  readonly close: (tab: string) => void;
}

/** On screen, or behind Settings, which leaves the chats where they are. */
const there = (selector: string) =>
  drawn(selector) ?? document.querySelector<HTMLElement>(selector);
/** The open chat, by its id. */
const openChat = () => there('[data-testid="chat-view"]')?.dataset.testChatId ?? null;
const toggleOf = (stop: string) => there(`[data-tour="${stop}"][aria-expanded]`);
const isOpen = (toggle: HTMLElement) => toggle.getAttribute("aria-expanded") === "true";

/**
 * Keeps the pane a stop's control opens: as the tour goes on it is put back as it was found. A pane
 * you began to use is yours and stays, and so does whatever a chat you went to yourself has open.
 */
export class PaneKeeper {
  #kept: {
    readonly stop: string;
    readonly chat: string | null;
    readonly open: boolean;
    readonly shells: readonly string[];
    used: boolean;
  } | null = null;
  readonly #shells: () => Shells | null;

  constructor(shells: () => Shells | null) {
    this.#shells = shells;
  }

  /** The tour stands at a stop: its pane is remembered, unless it came here with it open. */
  arrive(stop: string): void {
    const about = stop === "browser-divider" ? "browser" : stop;
    if (this.#kept?.stop === about) return;
    const toggle = toggleOf(about);
    if (!toggle || !(about in PANES)) return;
    this.#kept = {
      stop: about,
      chat: openChat(),
      open: isOpen(toggle),
      shells: about === "terminal" ? (this.#shells()?.tabs() ?? []) : [],
      used: false,
    };
  }

  /** You press or type inside the pane. */
  touch(target: EventTarget | null): void {
    const kept = this.#kept;
    if (kept && target instanceof Element && target.closest(PANES[kept.stop] ?? ""))
      kept.used = true;
  }

  /** The tour goes on, to `next` or home: from the browser to its divider the page stays open. */
  leave(next: string | null): void {
    const kept = this.#kept;
    if (!kept || next === kept.stop || (kept.stop === "browser" && next === "browser-divider"))
      return;
    this.#kept = null;
    const toggle = toggleOf(kept.stop);
    if (!toggle || kept.used || kept.chat !== openChat()) return;
    if (isOpen(toggle) !== kept.open) toggle.click();
    if (kept.stop !== "terminal" || kept.open) return;
    const shells = this.#shells();
    for (const tab of shells?.tabs() ?? []) if (!kept.shells.includes(tab)) shells?.close(tab);
  }
}
