import { Component, type RefObject } from "react";
import { keptOrder, ways } from "../lib/room";
import { send } from "../lib/send";

/** Where each part of a list stood, in the order they stood in. */
type Places = ReadonlyMap<Element, DOMRect>;

interface MakeRoomProps {
  readonly list: RefObject<HTMLElement | null>;
  /** The parts of it that move, and the parts inside those: by default what is marked `data-room`. */
  readonly parts?: string;
  /** What the list holds, in its order. Nothing is measured until this changes. */
  readonly order: string;
  /** The list is being filled or searched: it changes at once. */
  readonly still?: boolean;
}

const MARKED = "[data-room]";

/** What the animations of a part on its way are called. */
export const ROOM = "room";

const milliseconds = (value: string) =>
  Number.parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000) || 0;

/** How a part goes, and how long a new one waits for the others. Null where nothing moves. */
export function roomTiming(): { way: KeyframeAnimationOptions; wait: number } | null {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const duration = milliseconds(style.getPropertyValue("--g-dur-glide"));
  // None with reduced motion, and none where the processor draws the window.
  if (duration === 0 || root.dataset.paint === "cpu") return null;
  return {
    way: { id: ROOM, duration, easing: style.getPropertyValue("--g-ease-glide").trim() },
    wait: milliseconds(style.getPropertyValue("--g-dur-micro")),
  };
}

/** A part still on its way was measured there; its new place is read without that way. */
export function atRest(parts: readonly Element[]): void {
  for (const part of parts)
    for (const animation of part.getAnimations()) if (animation.id === ROOM) animation.cancel();
}

/** Those of the parts that stood there before and have changed their order among their neighbours. */
function jumpers(parts: readonly Element[], stood: Places): ReadonlySet<Element> {
  const order = new Map([...stood.keys()].map((part, at) => [part, at]));
  const rows = new Map<Element | null, Element[]>();
  for (const part of parts) {
    if (!stood.has(part)) continue;
    const row = rows.get(part.parentElement);
    if (row) row.push(part);
    else rows.set(part.parentElement, [part]);
  }
  const jumped = new Set<Element>();
  for (const row of rows.values()) {
    const kept = keptOrder(row.map((part) => order.get(part) ?? 0));
    for (const [at, part] of row.entries()) if (!kept.has(at)) jumped.add(part);
  }
  return jumped;
}

/** Moves the list's parts from where they stood to where they are now (lib/room.ts). */
function makeRoom(list: HTMLElement, marks: string, stood: Places): void {
  const timing = roomTiming();
  if (!timing) return;
  const parts = [...list.querySelectorAll<HTMLElement | SVGElement>(marks)];
  atRest(parts);
  const view = list.getBoundingClientRect();
  if (view.width === 0 || view.height === 0) return;
  const jumped = jumpers(parts, stood);
  const index = new Map<Element, number>(parts.map((part, at) => [part, at]));
  const placed = parts.map((part) => {
    const now = part.getBoundingClientRect();
    const was = jumped.has(part) ? undefined : stood.get(part);
    const around = part.parentElement?.closest(marks) ?? null;
    return { part, now, was, around, within: (around && index.get(around)) ?? null };
  });
  const starts = ways(
    placed.map(({ now, was, within }) => ({
      x: was ? was.left - now.left : 0,
      y: was ? was.top - now.top : 0,
      within,
    })),
  );
  const seen = (box: DOMRect | undefined) =>
    box !== undefined &&
    box.bottom > view.top &&
    box.top < view.bottom &&
    box.right > view.left &&
    box.left < view.right;
  for (const [at, { part, now, was, around }] of placed.entries()) {
    if (!seen(now) && !seen(was)) continue;
    const start = starts[at];
    if (start)
      send(
        part,
        [{ transform: `translate(${start.x}px, ${start.y}px)` }, { transform: "none" }],
        timing.way,
      );
    // New here, or new in this place: it fades in as the others have made room for it. What comes
    // inside a part that is itself new comes with that part.
    if (!was && (around === null || stood.has(around)))
      send(
        part,
        [
          { opacity: 0, transform: "translateX(-12px)" },
          { opacity: 1, transform: "none" },
        ],
        { ...timing.way, delay: timing.wait, fill: "backwards" },
      );
  }
}

/**
 * Stands beside a list and makes its changes smooth: when a row comes, goes or changes its place, the
 * others glide to theirs. It draws nothing. A class, because only a class can look at the page in
 * the moment before React changes it.
 */
export class MakeRoom extends Component<MakeRoomProps, object, Places | null> {
  override getSnapshotBeforeUpdate(before: MakeRoomProps): Places | null {
    const { list, order, still, parts: marks = MARKED } = this.props;
    if (before.order === order || before.still || still || !list.current) return null;
    const parts = [...list.current.querySelectorAll(marks)];
    if (parts.length === 0) return null;
    return new Map(parts.map((part) => [part, part.getBoundingClientRect()]));
  }

  override componentDidUpdate(_before: MakeRoomProps, _state: object, stood: Places | null) {
    const { list, parts = MARKED } = this.props;
    if (stood && list.current) makeRoom(list.current, parts, stood);
  }

  override render() {
    return null;
  }
}
