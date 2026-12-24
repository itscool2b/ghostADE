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
