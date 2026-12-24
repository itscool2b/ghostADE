/**
 * The ghost goes from one part of the window to the next without ever blinking out: setup leaves it
 * where it last stood as it closes, and whoever comes on next (the tour's offer, or the sidebar's
 * foot) picks it up there and flies on.
 *
 * It is a place, not a component, because the two are never on the page together.
 */

/** Where the ghost stands: the middle of its box and how wide it is drawn, in window pixels. */
export interface GhostPlace {
  x: number;
  y: number;
  size: number;
}

/** A place nobody came for is forgotten: a ghost must not fly in from a page closed minutes ago. */
const KEPT_MS = 4_000;

let left: { place: GhostPlace; at: number } | null = null;

/** Called by whoever is leaving, with the place the ghost was last drawn at. */
export function leaveGhost(at: GhostPlace): void {
  left = { place: { ...at }, at: performance.now() };
}

/** Takes the ghost over, once: the next to ask gets null. */
export function takeGhost(): GhostPlace | null {
  const found = left;
  left = null;
  if (!found || performance.now() - found.at > KEPT_MS) {
    return null;
  }
  return found.place;
}
