/**
 * Where the tour stands beside a control: the ghost next to it, the card beyond the ghost, and the
 * shape of the light on it. Plain geometry, so it is tested without a window. The way the ghost
 * flies from one place to the next is the design system's (`ghostFlier` in @ghost/ui).
 */
import { bezierEase, type FlightPoint, type FlightPose, GHOST_RATIO } from "@ghost/ui/graphite";
import type { TourSide } from "./stops";

export type Point = FlightPoint;
/** Where the ghost is: the middle of its drawing, and how wide it is drawn. */
export type Pose = FlightPose;

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A clear place in the mist: a control or a pane, with its corners. */
export interface Hole extends Box {
  readonly radius: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** The ghost's width beside a stop. */
export const GHOST_SIZE = 44;
/** The light in time: `--g-ease-glide`, so it is on the next control before the ghost is. */
export const glide = bezierEase(0.32, 0.72, 0, 1);

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(Math.max(low, high), value));
export const mix = (from: number, to: number, k: number) => from + (to - from) * k;

/* ------------------------------------------------------------------------------ standing */

/** Space between a control and the ghost, and between the ghost and the card. */
const GAP = 8;
/** How far the window's edge keeps the card and the ghost away. */
const EDGE = 12;
/** How far out from its control the ring runs. */
export const RING = 4;

const OPPOSITE: Readonly<Record<TourSide, TourSide>> = {
  right: "left",
  left: "right",
  above: "below",
  below: "above",
};

export interface Placement {
  /** The side used: the one asked for, or another when the card would cover something there. */
  readonly side: TourSide;
  readonly ghost: Pose;
  /** The card's top left corner. */
  readonly card: Point;
  /** How much of what should be seen is covered all the same. 0 where there was room. */
  readonly covers: number;
}

/** How much of `a` lies on `b`, in square px. */
function shared(a: Box, b: Box): number {
  const wide = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const tall = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return wide > 0 && tall > 0 ? wide * tall : 0;
}

/** One box round two. */
export function around(a: Box, b: Box): Box {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
}

/** The box a ghost beside a stop takes up. */
const ghostBox = ({ x, y, size }: Pose): Box => ({
  left: x - size / 2,
  top: y - (size * GHOST_RATIO) / 2,
  width: size,
  height: size * GHOST_RATIO,
});

/** The ghost and the card off one side of `clear`, level with `target`, kept inside the window. */
function off(
  clear: Box,
  target: Box,
  side: TourSide,
  card: Size,
  window: Size,
): Pick<Placement, "ghost" | "card"> {
  const tall = GHOST_SIZE * GHOST_RATIO;
  const right = clear.left + clear.width;
  const foot = clear.top + clear.height;
  const beside = side === "right" || side === "left";
  const reach = GAP * 2 + (beside ? GHOST_SIZE : tall);
  const middle = { x: target.left + target.width / 2, y: target.top + target.height / 2 };
  const ghost: Point = beside
    ? {
        x: side === "right" ? right + GAP + GHOST_SIZE / 2 : clear.left - GAP - GHOST_SIZE / 2,
        y: middle.y,
      }
    : { x: middle.x, y: side === "below" ? foot + GAP + tall / 2 : clear.top - GAP - tall / 2 };
  const corner: Point = beside
    ? {
        x: side === "right" ? right + reach : clear.left - reach - card.width,
        // The card's top a little over the ghost: it is level with what it brings.
        y: middle.y - 40,
      }
    : {
        x: middle.x - card.width / 2,
        y: side === "below" ? foot + reach : clear.top - reach - card.height,
      };
  return {
    ghost: {
      x: clamp(ghost.x, EDGE + GHOST_SIZE / 2, window.width - EDGE - GHOST_SIZE / 2),
      y: clamp(ghost.y, EDGE + tall / 2, window.height - EDGE - tall / 2),
      size: GHOST_SIZE,
    },
    // On whole pixels, so its words are drawn sharp.
    card: {
      x: Math.round(clamp(corner.x, EDGE, window.width - card.width - EDGE)),
      y: Math.round(clamp(corner.y, EDGE, window.height - card.height - EDGE)),
    },
  };
}

/**
 * Where the ghost and the card stand for a control at `target`: the ghost just off its `side`,
 * between the two, and the card beyond it. `lit` is what else has to be seen, a list or a pane the
 * control opened. The side asked for comes first, then the others, and where none is clear of the
 * control itself they stand off the two together. In a window with no free side at all, where they
 * cover least: what moves the tour on stays in reach either way.
 */
export function place(
  target: Box,
  side: TourSide,
  card: Size,
  window: Size,
  lit: Box | null = null,
): Placement {
  const ring: Box = {
    left: target.left - RING,
    top: target.top - RING,
    width: target.width + RING * 2,
    height: target.height + RING * 2,
  };
  const sides = [...new Set<TourSide>([side, OPPOSITE[side], "above", "below", "right", "left"])];
  // Taller than the window, some of the card is out of it wherever it stands.
  const cut = Math.max(0, card.height + EDGE * 2 - window.height) * card.width;
  let best: Placement | null = null;
  for (const clear of lit ? [target, around(target, lit)] : [target]) {
    for (const at of sides) {
      const stands = off(clear, target, at, card, window);
      const body: Box = { left: stands.card.x, top: stands.card.y, ...card };
      const ghost = ghostBox(stands.ghost);
      const covers =
        cut +
        // The control first, then what it opened, then the ghost its own card.
        (shared(body, ring) + shared(ghost, ring)) * 16 +
        (lit ? shared(body, lit) + shared(ghost, lit) : 0) +
        shared(body, ghost) / 4;
      if (!best || covers < best.covers) best = { side: at, ...stands, covers };
      if (covers === 0) return best;
    }
  }
  return best as Placement;
}

/* ------------------------------------------------------------------------------ the light */

/** The hole that leaves no mist at all: the window and its corners. */
export const wide = ({ width, height }: Size): Hole => ({
  left: -40,
  top: -40,
  width: width + 80,
  height: height + 80,
  radius: 40,
});

export const mixHole = (from: Hole, to: Hole, k: number): Hole => ({
  left: mix(from.left, to.left, k),
  top: mix(from.top, to.top, k),
  width: mix(from.width, to.width, k),
  height: mix(from.height, to.height, k),
  radius: mix(from.radius, to.radius, k),
});

/** How far the furthest edge of one hole is from the same edge of another. */
export const apart = (a: Hole, b: Hole): number =>
  Math.max(
    Math.abs(a.left - b.left),
    Math.abs(a.top - b.top),
    Math.abs(a.left + a.width - b.left - b.width),
    Math.abs(a.top + a.height - b.top - b.height),
  );

const n = (value: number) => Number(value.toFixed(2));

/** Top left, top right, bottom right and bottom left. */
type Corners = readonly [number, number, number, number];

function outline({ left, top, width, height }: Box, corners: Corners): string {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const [a, b, c, d] = corners.map((r) => Math.max(0, Math.min(r, w / 2, h / 2))) as [
    number,
    number,
    number,
    number,
  ];
  const turn = (r: number, x: number, y: number) =>
    r > 0 ? `a${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y)}` : "";
  return (
    `M${n(left + a)} ${n(top)}H${n(left + w - b)}${turn(b, b, b)}V${n(top + h - c)}` +
    `${turn(c, -c, c)}H${n(left + d)}${turn(d, -d, -d)}V${n(top + a)}${turn(a, a, -a)}z`
  );
}

/**
 * What two holes have in common, as a third: the even-odd rule would bring the mist back where they
 * cross, and a third time over leaves it clear. A corner that is one of theirs is as round as
 * theirs; where a side of one crosses a side of the other it is square.
 */
function crossing(a: Hole, b: Hole): string {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const foot = Math.min(a.top + a.height, b.top + b.height);
  if (right <= left || foot <= top) return "";
  const round = (x: number, y: number) =>
    Math.max(
      ...[a, b].map((hole) =>
        (x === hole.left || x === hole.left + hole.width) &&
        (y === hole.top || y === hole.top + hole.height)
          ? hole.radius
          : 0,
      ),
    );
  return outline({ left, top, width: right - left, height: foot - top }, [
    round(left, top),
    round(right, top),
    round(right, foot),
    round(left, foot),
  ]);
}

/** The mist over a window, clear at its one or two holes (`fill-rule: evenodd`). */
export function mistPath({ width, height }: Size, ring: Hole, lit: Hole | null): string {
  const clear = (hole: Hole) => outline(hole, [hole.radius, hole.radius, hole.radius, hole.radius]);
  return (
    `M0 0H${n(width)}V${n(height)}H0z${clear(ring)}` + (lit ? clear(lit) + crossing(ring, lit) : "")
  );
}

/* ------------------------------------------------------------------------------ the trail */

/** Where the ghost was, and how long ago as a share of the time a trail lasts (0 to 1). */
export interface Wake extends Point {
  readonly age: number;
}

/**
 * The trail as one flat shape: as wide as `width` where the ghost is and nothing where its last
 * place fades out. Newest first. Empty while it has hardly moved.
 */
export function trailPath(wake: readonly Wake[], width: number): string {
  const points = wake.filter(
    (point, i) =>
      i === 0 ||
      Math.hypot(point.x - (wake[i - 1] as Wake).x, point.y - (wake[i - 1] as Wake).y) > 0.5,
  );
  if (points.length < 3) return "";
  const one: string[] = [];
  const other: string[] = [];
  for (const [i, { x, y, age }] of points.entries()) {
    const ahead = points[Math.max(0, i - 1)] as Wake;
    const behind = points[Math.min(points.length - 1, i + 1)] as Wake;
    const dx = ahead.x - behind.x;
    const dy = ahead.y - behind.y;
    const way = Math.hypot(dx, dy) || 1;
    const half = (width / 2) * Math.max(0, 1 - age) ** 1.4;
    one.push(`${n(x + (dy / way) * half)} ${n(y - (dx / way) * half)}`);
    other.push(`${n(x - (dy / way) * half)} ${n(y + (dx / way) * half)}`);
  }
  return `M${one.join("L")}L${other.reverse().join("L")}z`;
}
