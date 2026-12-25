/**
 * How the ghost flies from one place to another, in the app's tour, its setup and on the website.
 * Plain geometry, so it is tested without a window.
 */
import type { GhostStance } from "./ghostLife";
import { GHOST_MIDDLE, type Pair } from "./ghostPose";
import { LOGO_VIEWBOX } from "./logoPaths";

export interface FlightPoint {
  readonly x: number;
  readonly y: number;
}

/** Where the ghost is: the middle of its drawing, and how wide it is drawn. */
export interface FlightPose extends FlightPoint {
  readonly size: number;
}

export interface FlightOptions {
  /** Goes once round on the way. */
  readonly loop?: boolean;
  /** The furthest the arc bows from the straight way, in px. Default 160. */
  readonly bow?: number;
}

/** How the ghost's height follows from its width. */
export const GHOST_RATIO = LOGO_VIEWBOX[1] / LOGO_VIEWBOX[0];

/**
 * Where a point of the logo is drawn, for a ghost that stands there and hangs in the air like that.
 * Ghost.tsx does it with a transform; this is for what has to keep to the ghost's shape.
 */
export function ghostPoint(
  [across, down]: Pair,
  { x, y, size }: FlightPose,
  hangs: GhostStance,
): FlightPoint {
  const turn = (hangs.lean * Math.PI) / 180;
  const dx = (across - GHOST_MIDDLE[0]) * hangs.wide;
  const dy = (down - GHOST_MIDDLE[1]) * hangs.tall;
  const left = GHOST_MIDDLE[0] + hangs.x + dx * Math.cos(turn) - dy * Math.sin(turn);
  const top = GHOST_MIDDLE[1] + hangs.y + dx * Math.sin(turn) + dy * Math.cos(turn);
  const share = size / LOGO_VIEWBOX[0];
  return {
    x: x + (left - LOGO_VIEWBOX[0] / 2) * share,
    y: y + (top - LOGO_VIEWBOX[1] / 2) * share,
  };
}

/** Two places this close are joined by a slide, not a flight, in px. */
const NEAR = 24;
/** How long it lingers in a loop, in ms. */
const LOOP_MS = 520;
/** The share of the way at which a loop begins, and the share it takes. */
const LOOP_FROM = 0.18;
const LOOP_FOR = 0.6;

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(Math.max(low, high), value));
const mix = (from: number, to: number, k: number) => from + (to - from) * k;

/** Next door it is a hop; across the window there is time to see the arc. At most `longest` ms. */
export function flightTime(
  from: FlightPoint,
  to: FlightPoint,
  { loop = false, longest = 820 }: { loop?: boolean; longest?: number } = {},
): number {
  const way = Math.hypot(to.x - from.x, to.y - from.y);
  if (way < NEAR) return 160;
  return Math.min(longest, Math.round(360 + way * 0.32)) + (loop ? LOOP_MS : 0);
}

/** A `cubic-bezier()` as a function of time. */
export function bezierEase(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const curve = (a: number, b: number, u: number) =>
    3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // x(u) = t by bisection: x only grows for a curve CSS would take.
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (curve(x1, x2, middle) < t) low = middle;
      else high = middle;
    }
    return curve(y1, y2, (low + high) / 2);
  };
}

/** A flight in time: off gently, quick through the middle, a long settle. */
export const sail = bezierEase(0.45, 0.05, 0.15, 1);

/**
 * The point an arc bends round. A flight across the window bows upward; one up or down it bows to
 * the side with more room, so the ghost never flies along the window's edge.
 */
function bend(from: FlightPoint, to: FlightPoint, across: number, most: number): FlightPoint {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const way = Math.hypot(dx, dy) || 1;
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const inward = middle.x < across / 2 ? 1 : -1;
  // The two sides of the way are (dy, -dx) and its opposite.
  const side = dx * Math.abs(dx) + dy * inward * Math.abs(dy) >= 0 ? 1 : -1;
  const bow = Math.min(way * 0.28, most) * side;
  return { x: middle.x + (dy / way) * bow, y: middle.y - (dx / way) * bow };
}

/** A point of the arc between two places that bends round `by`. */
const arc = (from: FlightPoint, by: FlightPoint, to: FlightPoint, at: number): FlightPoint => ({
  x: (1 - at) ** 2 * from.x + 2 * (1 - at) * at * by.x + at * at * to.x,
  y: (1 - at) ** 2 * from.y + 2 * (1 - at) * at * by.y + at * at * to.y,
});

/** How wide a loop is, from its middle: a share of the way, within bounds. */
function loopOf(from: FlightPoint, to: FlightPoint): number {
  const way = Math.hypot(to.x - from.x, to.y - from.y);
  return clamp(way * 0.12, 28, 84);
}

/** How far round its loop the ghost is so much of the way, from 0 to a whole turn in radians. */
function turned(at: number): number {
  const round = clamp((at - LOOP_FROM) / LOOP_FOR, 0, 1);
  return 2 * Math.PI * round * round * (3 - 2 * round);
}

/**
 * Whether a loop so wide stays under the window's top from its first moment to its last. It is asked
 * of the whole flight, never of the moment: a loop that changed its mind on the way would jump.
 */
function roomOver(from: FlightPose, by: FlightPoint, to: FlightPose, wide: number): boolean {
  for (let step = 1; step < 12; step += 1) {
    const at = LOOP_FROM + (LOOP_FOR * step) / 12;
    const half = (mix(from.size, to.size, at) * GHOST_RATIO) / 2;
    if (arc(from, by, to, at).y - wide * (1 - Math.cos(turned(at))) < half) return false;
  }
  return true;
}

/**
 * The ghost `k` of the way (0 to 1, eased already) from `from` to `to`, along an arc in a room so
 * many pixels `across`. With `loop` it goes once round on the way.
 */
export function flightPose(
  from: FlightPose,
  to: FlightPose,
  k: number,
  across: number,
  { loop = false, bow = 160 }: FlightOptions = {},
): FlightPose {
  const at = clamp(k, 0, 1);
  const size = mix(from.size, to.size, at);
  if (Math.hypot(to.x - from.x, to.y - from.y) < NEAR)
    return { x: mix(from.x, to.x, at), y: mix(from.y, to.y, at), size };
  const by = bend(from, to, across, bow);
  const { x, y } = arc(from, by, to, at);
  if (!loop) return { x, y, size };
  const turn = turned(at);
  const wide = loopOf(from, to);
  const way = to.x >= from.x ? 1 : -1;
  // It climbs into the loop, unless the window's top is in the way: then it dives into it.
  const over = roomOver(from, by, to, wide) ? 1 : -1;
  return {
    x: x + wide * Math.sin(turn) * way,
    y: y - wide * (1 - Math.cos(turn)) * over,
    size,
  };
}
