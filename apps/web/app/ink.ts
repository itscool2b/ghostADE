/**
 * A brush, for the drawings that are made while you watch. A stroke is a filled shape: it swells
 * and thins with the hand's weight, and where its ink runs out it splits into hairs that each stop
 * on their own. Everything here is a pure function of its arguments, so the still in the HTML and
 * the first moving drawing are the same drawing.
 */
export type Point = readonly [number, number];

export interface Stroke {
  /** Its widest, in the drawing's own units. */
  width: number;
  /** The hand's weight along the stroke, from 0 to 1, given how far along it is. */
  weight: (at: number) => number;
  /** Which stroke this is: it keeps its hairs from one drawing to the next. */
  seed: number;
  /** Which drawing this is: the hand strays a little differently in each. */
  take?: number;
  /** How far the hand strays from the line. */
  stray?: number;
  /** How many hairs it splits into, and over how much of its length they give out. */
  hairs?: number;
  dry?: number;
  /** How much of it has been drawn. */
  drawn?: number;
  /** How closely it follows its line. */
  steps?: number;
}

export const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
export const lerp = (from: number, to: number, at: number) => from + (to - from) * at;
/** From 0 to 1, at rest at both ends. Held there: rounding would take it a hair past 1. */
export const ease = (at: number) => {
  const t = clamp(at);
  return clamp(t * t * t * (t * (6 * t - 15) + 10));
};

/** Which of the hand's few takes of every stroke stands at a moment, in seconds. */
export const takeAt = (time: number) => Math.floor(time * 6) % 5;

/** Always the same number from 0 to 1 for the same pair. */
export const chance = (seed: number, index: number) => {
  const value = Math.sin(seed * 127.1 + index * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/** A smooth wander from -1 to 1. */
export function wander(seed: number, at: number) {
  const index = Math.floor(at);
  const t = at - index;
  const u = t * t * (3 - 2 * t);
  return lerp(chance(seed, index), chance(seed, index + 1), u) * 2 - 1;
}

/** The same line, at `count + 1` points an even distance apart. */
export function even(line: readonly Point[], count: number): Point[] {
  const reach = [0];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1] as Point;
    const [bx, by] = line[i] as Point;
    reach.push((reach[i - 1] as number) + Math.hypot(bx - ax, by - ay));
  }
  const total = reach[reach.length - 1] as number;
  const points: Point[] = [];
  let leg = 0;
  for (let i = 0; i <= count; i++) {
    const at = (i / count) * total;
    while (leg < line.length - 2 && (reach[leg + 1] as number) < at) leg++;
    const from = reach[leg] as number;
    const t = clamp((at - from) / ((reach[leg + 1] as number) - from || 1));
    const [ax, ay] = line[leg] as Point;
    const [bx, by] = line[leg + 1] as Point;
    points.push([lerp(ax, bx, t), lerp(ay, by, t)]);
  }
  return points;
}

/** Tenths of a unit are finer than a pixel at any size these are drawn. */
const tenth = (value: number) => Math.round(value * 10) / 10;

/**
 * A smooth closed outline through a stroke's two sides, in relative steps: each curve's handle is
 * the mirror of the one before (`t`), so a point costs two small numbers.
 */
function outline(out: readonly Point[], back: readonly Point[]) {
  let [x, y] = (out[0] as Point).map(tenth) as [number, number];
  let d = `M${x} ${y}`;
  const step = (px: number, py: number) => {
    const text = `${tenth(px - x)} ${tenth(py - y)}`;
    x = tenth(px);
    y = tenth(py);
    return text;
  };
  for (const [index, side] of [out, back].entries()) {
    if (index) d += `l${step(...(side[0] as Point))}`;
    let [hx, hy] = side[1] as Point;
    for (let i = 1; i < side.length - 1; i++) {
      const [nx, ny] = side[i + 1] as Point;
      if (i === 1) {
        const [fx, fy] = [tenth(hx - x), tenth(hy - y)];
        [hx, hy] = [x + fx, y + fy];
        d += `q${fx} ${fy} `;
      } else d += "t";
      d += step((hx + nx) / 2, (hy + ny) / 2);
      [hx, hy] = [2 * x - hx, 2 * y - hy];
    }
    d += `l${step(...(side[side.length - 1] as Point))}`;
  }
  return `${d}z`;
}

/** One stroke of the brush along a line, as the shape of its ink. Empty until it is begun. */
export function brush(line: readonly Point[], stroke: Stroke): string {
  const { width, weight, seed, take = 0, stray = 1.2, hairs = 1, dry = 0, drawn = 1 } = stroke;
  const steps = stroke.steps ?? 20;
  if (drawn <= 0.04) return "";
  const points = even(line, steps);
  let length = 0;
  const normals = points.map(([x, y], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)] as Point;
    const [bx, by] = points[Math.min(steps, i + 1)] as Point;
    if (i) length += Math.hypot(x - ax, y - ay);
    const reach = Math.hypot(bx - ax, by - ay) || 1;
    return [(ay - by) / reach, (bx - ax) / reach] as const;
  });
  if (length < 3) return "";
  const hand = seed + take * 7.3;
  let d = "";
  for (let hair = 0; hair < hairs; hair++) {
    const place = (hair + 0.5) / hairs - 0.5;
    // The hairs at the edge of the brush are the first to run dry.
    const end = (1 - dry * (0.7 * Math.abs(place) + 0.65 * chance(seed + 7, hair))) * drawn;
    const count = Math.max(4, Math.round(steps * end));
    const out: Point[] = [];
    const back: Point[] = [];
    for (let i = 0; i <= count; i++) {
      const at = (i / count) * end;
      const near = Math.min(steps - 1, Math.floor(at * steps));
      const t = at * steps - near;
      const [ax, ay] = points[near] as Point;
      const [bx, by] = points[near + 1] as Point;
      const [anx, any] = normals[near] as Point;
      const [bnx, bny] = normals[near + 1] as Point;
      const run = at * length;
      const heft = width * weight(at);
      const parched = hairs > 1 ? clamp((at - 0.42) / 0.58) : 0;
      const wide =
        hairs > 1
          ? (heft / hairs) *
            lerp(1.6, 0.5, parched ** 0.7) *
            (1 + (0.15 + 0.4 * parched) * wander(seed + 31 + hair, run / 55)) *
            Math.min(1, 0.25 + (count - i) / 3)
          : heft;
      const off =
        place * heft * (hairs > 1 ? 1 + 0.45 * parched : 0) +
        stray * (wander(hand, run / 110) + 0.22 * wander(hand + 11, run / 30));
      const [nx, ny] = [lerp(anx, bnx, t), lerp(any, bny, t)];
      const [x, y] = [lerp(ax, bx, t), lerp(ay, by, t)];
      out.push([x + nx * (off + wide / 2), y + ny * (off + wide / 2)]);
      back.push([x + nx * (off - wide / 2), y + ny * (off - wide / 2)]);
    }
    d += outline(out, back.reverse());
  }
  return d;
}

/** A ring drawn round something: once about its middle, and a little past where it began. */
export function ring(
  [x, y]: Point,
  across: number,
  down: number,
  stroke: Pick<Stroke, "width" | "seed" | "take" | "drawn">,
): string {
  const line = Array.from({ length: 61 }, (_, i): Point => {
    const turn = -2.3 + (i / 60) * Math.PI * 2.16;
    const wide = 1 + i / 1200;
    return [
      x + across * wide * Math.cos(turn),
      y + down * (wide * Math.sin(turn) + 0.07 * Math.sin(turn * 2 + 1)),
    ];
  });
  return brush(line, {
    weight: (along) => Math.min(1, 0.3 + along / 0.12) * (1 - 0.55 * along),
    stray: 0.2 * stroke.width,
    hairs: 3,
    dry: 0.12,
    steps: 46,
    ...stroke,
  });
}
