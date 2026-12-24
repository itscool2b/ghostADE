import { Component, type RefObject } from "react";
import { type Manner, startOf } from "../lib/room";
import { send } from "../lib/send";
import { atRest, ROOM, roomTiming } from "./MakeRoom";

/**
 * What moves when a pane opens, closes or folds, all of it, and how (lib/room.ts).
 *
 * - `glides` goes from where it stood to where it stands.
 * - `follows` would have a whole pane to cross: it comes into its new place over the last stretch.
 * - `right`, `below` and `fades` are the panes themselves, and the sidebar's words. They come when
 *   they were not there before, and never move otherwise, but for a terminal that grows from its one
 *   question to its height: the browser's page is a window of its own that is laid over its place, so
 *   its pane only fades in.
 */
const MOVES = {
  glides: [
    ".chat-header-who",
    ".chat-sticky-prompt",
    ".chat-virtual-rows",
    ".chat-latest",
    ".chat-dock",
    ".canvas-pane",
    ".terminal-chat",
    ".terminal-panel-tabs",
    ".terminal-panel-body",
    ".new-chat",
    ".launch-art-ghost",
    ".chat-sidebar-toggle",
    ":is(.chat-nav-create, .chat-nav-action) > svg",
  ],
  follows: [
    ".chat-header-controls",
    ".chat-find",
    ".chat-nav-search",
    ".chat-sidebar-footer-actions",
  ],
  right: [".changes-panel", ".ui-pane:not(.browser-panel)"],
  below: [".terminal-panel"],
  fades: [
    ".browser-panel",
    ".chat-rail",
    ".chat-project-scroll",
    ".chat-sidebar-search",
    ".chat-nav-actions > .chat-keys",
    ":is(.chat-nav-create, .chat-nav-action) > span",
    ".chat-sidebar-footer-logo",
  ],
} as const;

const partsOf = (within: Element) =>
  (Object.keys(MOVES) as (keyof typeof MOVES)[]).flatMap((manner) =>
    [...within.querySelectorAll<HTMLElement | SVGElement>(MOVES[manner].join())].map((part) => ({
      part,
      manner,
    })),
  );

/** In a narrow window Changes and a task lie over the chat; a tool's pane takes its place there. */
const mannerOf = (part: Element, manner: keyof typeof MOVES): Manner =>
  manner === "right" &&
  !part.hasAttribute("data-full") &&
  getComputedStyle(part).position === "absolute"
    ? "over"
    : manner;

/** On a part while it is on its way. */
const GLIDING = "data-gliding";

/** On the words' scroller, while a pane comes up from below: how much of it that is yet to cover. */
const RISING = "--pane-rising";

const gliding = (part: Element) => part.getAnimations().some((animation) => animation.id === ROOM);

interface PaneRoomProps {
  /** What the panes stand in. */
  readonly within: RefObject<HTMLElement | null>;
  /** Which panes are open. Nothing is measured until this changes. */
  readonly order: string;
}

/** Where every part stood that was drawn at all. */
type Places = ReadonlyMap<Element, DOMRect>;

/**
 * Stands beside the panes and makes their coming and going smooth: a pane comes in from its edge,
 * and the chat's column glides to its new middle instead of being there. It draws nothing. It acts
 * only when a pane opens or closes while it is there, so a chat that opens with its pane open is
 * simply there, and dragging a pane's edge follows the hand.
 */
export class PaneRoom extends Component<PaneRoomProps, object, Places | null> {
  #stood: Places | null = null;
  #settled: ResizeObserver | null = null;

  override getSnapshotBeforeUpdate(before: PaneRoomProps): Places | null {
    const { within, order } = this.props;
    if (before.order === order || !within.current) return null;
    const stood = new Map<Element, DOMRect>();
    for (const { part } of partsOf(within.current)) {
      const box = part.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) stood.set(part, box);
    }
    return stood;
  }

  override componentDidUpdate(_before: PaneRoomProps, _state: object, stood: Places | null) {
    const within = this.props.within.current;
    if (!stood || !within || typeof ResizeObserver === "undefined") return;
    // Two changes before anything was painted are one: it starts where it was last seen.
    this.#stood ??= stood;
    this.#settled?.disconnect();
    // Told of its size, this observer comes after all that follow theirs (a transcript held at its
    // bottom) and before the window is painted: nothing is seen in its new place first.
    this.#settled = new ResizeObserver(() => {
      this.#settled?.disconnect();
      this.#settled = null;
      const places = this.#stood;
      this.#stood = null;
      if (places) this.#move(within, places);
    });
    this.#settled.observe(within);
  }

  override componentWillUnmount() {
    this.#settled?.disconnect();
  }

  #move(within: HTMLElement, stood: Places) {
    const timing = roomTiming();
    if (!timing) return;
    const parts = partsOf(within);
    atRest(parts.map(({ part }) => part));
    // All are measured before the first of them moves.
    const starts = parts.map(({ part, manner }) => {
      const now = part.getBoundingClientRect();
      return now.width > 0 && now.height > 0
        ? startOf(mannerOf(part, manner), now, stood.get(part))
        : null;
    });
    // A pane that rises takes what stands in it along.
    const risen = parts.find(({ manner }, at) => manner === "below" && starts[at])?.part;
    const sent: { readonly part: Element; readonly way: Animation }[] = [];
    let rising = 0;
    for (const [at, { part, manner }] of parts.entries()) {
      const start = starts[at];
      if (!start || (part !== risen && risen?.contains(part))) continue;
      const { x, y, seen } = start;
      const goes = x !== 0 || y !== 0;
      const from = {
        ...(seen ? {} : { opacity: 0 }),
        ...(goes ? { transform: `translate(${x}px, ${y}px)` } : {}),
      };
      const to = { ...(seen ? {} : { opacity: 1 }), ...(goes ? { transform: "none" } : {}) };
      sent.push({ part, way: send(part, [from, to], timing.way) });
      part.setAttribute(GLIDING, "");
      if (manner === "below") rising = y;
    }
    const words = within.querySelector<HTMLElement>(".chat-transcript");
    const glides = () => Boolean(words?.querySelector(`[${GLIDING}]`));
    if (rising && glides()) words?.style.setProperty(RISING, `${rising}px`);
    // Everything is where it belongs, unless it has been sent on another way meanwhile.
    void Promise.allSettled(sent.map(({ way }) => way.finished)).then(() => {
      for (const { part } of sent) if (!gliding(part)) part.removeAttribute(GLIDING);
      if (!glides()) words?.style.removeProperty(RISING);
    });
  }

  override render() {
    return null;
  }
}
