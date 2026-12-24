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

/** What is round a control and should be seen as well, wherever there is room beside it. */
export interface Company {
  /** The larger box it is a part of: a message box, a chat's header, the sidebar. */
  readonly whole?: Box | null;
  /** The list or the pane it has opened, or is about to: then nothing has to move for it. */
  readonly open?: Box | null;
}

export interface Placement {
  /** The side of the control the card is on. */
  readonly side: TourSide;
  readonly ghost: Pose;
  /** The card's top left corner. */
  readonly card: Point;
  /** How much of what should be seen is covered all the same. 0 where there was room. */
  readonly covers: number;
}

const right = (box: Box) => box.left + box.width;
const foot = (box: Box) => box.top + box.height;

/** How much of `a` lies on `b`, in square px. */
function shared(a: Box, b: Box): number {
  const wide = Math.min(right(a), right(b)) - Math.max(a.left, b.left);
  const tall = Math.min(foot(a), foot(b)) - Math.max(a.top, b.top);
  return wide > 0 && tall > 0 ? wide * tall : 0;
}

/** The px between two boxes, nothing where they touch. */
const between = (a: Box, b: Box): number =>
  Math.hypot(
    Math.max(0, a.left - right(b), b.left - right(a)),
    Math.max(0, a.top - foot(b), b.top - foot(a)),
  );

/** One box round two. */
export function around(a: Box, b: Box): Box {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(right(a), right(b)) - left,
    height: Math.max(foot(a), foot(b)) - top,
  };
}

const TALL = GHOST_SIZE * GHOST_RATIO;
const level = (side: TourSide) => side === "left" || side === "right";

/** The box a ghost beside a stop takes up. */
const ghostBox = ({ x, y, size }: Pose): Box => ({
  left: x - size / 2,
  top: y - (size * GHOST_RATIO) / 2,
  width: size,
  height: size * GHOST_RATIO,
});

/** The ghost just off one side of `clear`, level with the control. */
function perch(clear: Box, target: Box, side: TourSide, window: Size): Pose {
  const x = level(side)
    ? side === "right"
      ? right(clear) + GAP + GHOST_SIZE / 2
      : clear.left - GAP - GHOST_SIZE / 2
    : target.left + target.width / 2;
  const y = level(side)
    ? target.top + target.height / 2
    : side === "below"
      ? foot(clear) + GAP + TALL / 2
      : clear.top - GAP - TALL / 2;
  return {
    x: clamp(x, EDGE + GHOST_SIZE / 2, window.width - EDGE - GHOST_SIZE / 2),
    y: clamp(y, EDGE + TALL / 2, window.height - EDGE - TALL / 2),
    size: GHOST_SIZE,
  };
}

/**
 * Where a card can lie off one side of `clear`, `reach` px from it: beginning at `from` along that
 * side, and moved along it to either end of `open`. Its top left corner, inside the window and on
 * whole pixels, so its words are drawn sharp.
 */
function corners(
  clear: Box,
  side: TourSide,
  reach: number,
  from: number,
  card: Size,
  window: Size,
  open: Box | null,
): readonly Point[] {
  const [size, start, end] = level(side)
    ? [card.height, open?.top, open && foot(open)]
    : [card.width, open?.left, open && right(open)];
  const along = [from];
  if (start !== undefined && end !== null) along.push(start - GAP - size, end + GAP);
  return along.map((at) => {
    const x = level(side)
      ? side === "right"
        ? right(clear) + reach
        : clear.left - reach - card.width
      : at;
    const y = level(side)
      ? at
      : side === "below"
        ? foot(clear) + reach
        : clear.top - reach - card.height;
    return {
      x: Math.round(clamp(x, EDGE, window.width - card.width - EDGE)),
      y: Math.round(clamp(y, EDGE, window.height - card.height - EDGE)),
    };
  });
}

/** The ghost stands this near to its control, and its card this near to it, in px. */
const NEAR = 120;
/** What a pixel further than that costs, in square px of something covered. */
const FAR = 40;

/**
 * Where the ghost and the card stand for a control at `target`: the ghost beside it on the `side`
 * asked for, and the card beyond the ghost. They keep off the control, off what it opens and off
 * all of the box it is a part of, and take another side where there is no room on that one. Then
 * they stand round a corner from each other, the ghost off one side and the card off the next. In a
 * window with no such place at all they cover least: what moves the tour on stays in reach.
 */
export function place(
  target: Box,
  side: TourSide,
  card: Size,
  window: Size,
  { whole = null, open = null }: Company = {},
): Placement {
  const ring: Box = {
    left: target.left - RING,
    top: target.top - RING,
    width: target.width + RING * 2,
    height: target.height + RING * 2,
  };
  const body = whole ? around(target, whole) : target;
  const sides = [...new Set<TourSide>([side, OPPOSITE[side], "above", "below", "right", "left"])];
  // Taller than the window, some of the card is out of it wherever it stands.
  const cut = Math.max(0, card.height + EDGE * 2 - window.height) * card.width;
  let least: Placement | null = null;
  /** The first of these places that covers nothing, the nearest to the ghost before the others. */
  const free = (at: TourSide, ghost: Pose, places: readonly Point[]) => {
    const own = ghostBox(ghost);
    const away = Math.max(0, between(own, target) - NEAR);
    let found: { readonly stands: Placement; readonly gap: number } | null = null;
    for (const corner of places) {
      const words: Box = { left: corner.x, top: corner.y, ...card };
      const gap = between(own, words);
      const covers =
        cut +
        // The control first, then what it opens, then the rest of its box, then its own ghost.
        (shared(words, ring) + shared(own, ring)) * 16 +
        (open ? shared(words, open) + shared(own, open) : 0) * 4 +
        (whole ? shared(words, whole) + shared(own, whole) : 0) +
        shared(words, own) / 4 +
        (away + Math.max(0, gap - NEAR)) * FAR;
      const stands: Placement = { side: at, ghost, card: corner, covers };
      if (!least || covers < least.covers) least = stands;
      if (covers === 0 && (!found || gap < found.gap)) found = { stands, gap };
    }
    return found;
  };
  /** The two off the same side, one beyond the other. */
  const beyond = (clear: Box, at: TourSide) =>
    free(
      at,
      perch(clear, target, at, window),
      corners(
        clear,
        at,
        GAP * 2 + (level(at) ? GHOST_SIZE : TALL),
        // The card's top a little over the ghost: it is level with what it brings.
        level(at)
          ? target.top + target.height / 2 - 40
          : target.left + (target.width - card.width) / 2,
        card,
        window,
        open,
      ),
    );
  for (const at of sides)
    for (const clear of whole ? [target, body] : [target]) {
      const found = beyond(clear, at);
      if (found) return found.stands;
    }
  let nearest: ReturnType<typeof free> = null;
  for (const by of sides) {
    const ghost = perch(body, target, by, window);
    for (const at of sides) {
      if (level(at) === level(by)) continue;
      // From the corner the ghost is at.
      const from = level(at)
        ? by === "above"
          ? body.top
          : foot(body) - card.height
        : by === "left"
          ? body.left
          : right(body) - card.width;
      const found = free(at, ghost, corners(body, at, GAP, from, card, window, open));
      if (found && (!nearest || found.gap < nearest.gap)) nearest = found;
    }
  }
  if (nearest) return nearest.stands;
  if (open)
    for (const at of sides) {
      const found = beyond(around(body, open), at);
      if (found) return found.stands;
    }
  return least as unknown as Placement;
}

/* ------------------------------------------------------------------------------ flying */

/** The furthest an arc bows from the straight way (ghostFlight.ts), in px. */
const BOW = 160;

/**
 * How far the ghost's arc may bow on its way: a flight across the window bows up, and one along the
 * chat's header no further than leaves all of the ghost under the window's top.
 */
export function bowUnder(from: Pose, to: Pose): number {
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  if (dx <= dy) return BOW;
  const up = dx / Math.hypot(dx, dy);
  let most = BOW;
  for (let step = 1; step < 10; step += 1) {
    const t = step / 10;
    const half = (mix(from.size, to.size, t) * GHOST_RATIO) / 2;
    const over = mix(from.y, to.y, t) - half - RING;
    most = Math.min(most, over / (2 * t * (1 - t) * up));
  }
  return Math.max(0, most);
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
