/**
 * A list that makes room (components/MakeRoom.tsx): what stays in it starts where it stood and glides
 * to its new place, and what is new, or has jumped past the rest, fades in where it belongs. Nothing
 * dense ever slides over something dense: a row that changed its order does not cross the others.
 */

/** How far a part starts from its new place, in pixels. */
export interface Way {
  readonly x: number;
  readonly y: number;
}

/** A part of the list: how far it has to go in all, and which part it lies in, if any. */
export interface Part {
  readonly x: number;
  readonly y: number;
  /** The index of the part around it, which is always an earlier one. */
  readonly within: number | null;
}

/** Further than this a part is somewhere else in a long list, and a slide would only be a streak. */
export const FAR = 560;

/**
 * Where each part starts, measured in the part around it, which may be on its own way. Null for one
 * that only goes along, or has nowhere to go.
 */
export function ways(parts: readonly Part[]): (Way | null)[] {
  // How far each part is off its place on the screen, its own way and those of the parts around it.
  const off: Way[] = [];
  return parts.map(({ x, y, within }, index) => {
    const carried = (within === null ? undefined : off[within]) ?? { x: 0, y: 0 };
    const way = { x: x - carried.x, y: y - carried.y };
    const goes = Math.abs(way.x) + Math.abs(way.y) >= 0.5 && Math.hypot(way.x, way.y) <= FAR;
    off[index] = goes ? { x, y } : carried;
    return goes ? way : null;
  });
}

/** A part's box in the window. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** How a part moves when a pane opens, closes or folds beside it (components/PaneRoom.tsx). */
export type Manner = "glides" | "follows" | "right" | "over" | "below" | "fades";

/** Where a part starts, measured from its place, and whether it is seen from the start. */
export interface Start extends Way {
  readonly seen: boolean;
}

/** How far from its place a part starts that only comes in. */
export const STRETCH = 24;

/** Where a part starts, given where it stood, if it did; null when it is simply there. */
export function startOf(manner: Manner, now: Box, was: Box | undefined): Start | null {
  if (!was) {
    if (manner === "right") return { x: STRETCH, y: 0, seen: false };
    // Whole, from the window's edge: no words are ever seen through it.
    if (manner === "over") return { x: now.width, y: 0, seen: true };
    // By its own height: the message box rides up on it, as on a phone's keyboard.
    if (manner === "below") return { x: 0, y: now.height, seen: true };
    return manner === "fades" ? { x: 0, y: 0, seen: false } : null;
  }
  const x = was.left - now.left;
  if (manner === "follows") {
    const way = Math.sign(x) * Math.min(Math.abs(x), STRETCH);
    return Math.abs(x) < 0.5 ? null : { x: way, y: 0, seen: false };
  }
  // Taller than it was: its head rises from where it stood.
  if (manner === "below")
    return was.top - now.top < 0.5 ? null : { x: 0, y: was.top - now.top, seen: true };
  if (manner !== "glides") return null;
  // Another width sets its words anew: where its top stood says nothing any more.
  const y = Math.abs(was.width - now.width) < 0.5 ? was.top - now.top : 0;
  return Math.abs(x) + Math.abs(y) < 0.5 ? null : { x, y, seen: true };
}

/**
 * Given where each of a list's parts stood before, in the order they stand in now, the indices of
 * those that kept their order among themselves: the longest run that only rises. The others jumped.
 */
export function keptOrder(stood: readonly number[]): ReadonlySet<number> {
  /** For each length, the index of the smallest value a run of that length ends in. */
  const ends: number[] = [];
  const before: (number | undefined)[] = [];
  const at = (index: number | undefined) => (index === undefined ? -1 : (stood[index] ?? -1));
  for (const [index, place] of stood.entries()) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (at(ends[middle]) < place) low = middle + 1;
      else high = middle;
    }
    before[index] = ends[low - 1];
    ends[low] = index;
  }
  const kept = new Set<number>();
  for (let index = ends.at(-1); index !== undefined; index = before[index]) kept.add(index);
  return kept;
}
