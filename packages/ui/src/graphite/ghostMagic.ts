/**
 * What flies about the ghost when it does its magic, as flat as the ghost itself: a ribbon that runs
 * round it as it turns, and the stars and dots it throws off when it twirls, pops out of the air or
 * pops into it. Pure: a moment in, paths out, in the logo's own units (ghostLife.ts, Ghost.tsx).
 */
import type { Pair } from "./ghostPose";

/** The magic at a moment, as three paths: two behind the ghost and one over it. */
export interface GhostMagic {
  /** The far half of the ribbon and the stars in the deeper blue. */
  readonly behind: string;
  /** The stars in the ghost's own blue. */
  readonly stars: string;
  /** The near half of the ribbon. */
  readonly before: string;
}

/** Something thrown off: where from, how fast, how big, for how long. */
export interface Spark {
  /** When it was thrown, by the ghost's own clock, and how long it lives, in seconds. */
  readonly born: number;
  readonly lives: number;
  readonly from: Pair;
  /** Units a second at the start. The air slows it, and it sinks a little. */
  readonly speed: Pair;
  readonly size: number;
  readonly spin: number;
  readonly dot: boolean;
  /** In the ghost's own blue, or in the deeper one that shows on it. */
  readonly pale: boolean;
}

/** How quickly the air stops a spark, and how much it sinks, in units a second squared. */
const DRAG = 3.4;
const SINK = 620;

const put = (value: number) => Math.round(value * 10) / 10;

/** A star of four points with its sides drawn in. */
export function star([x, y]: Pair, size: number, lean = 0): string {
  const at = (step: number, far: number) => {
    const angle = lean + (step * Math.PI) / 4;
    return `${put(x + Math.sin(angle) * far)} ${put(y - Math.cos(angle) * far)}`;
  };
  let d = `M${at(0, size)}`;
  for (let i = 0; i < 4; i += 1) d += `Q${at(i * 2 + 1, size * 0.17)} ${at(i * 2 + 2, size)}`;
  return `${d}Z`;
}

/** A dot, as two halves of a circle. */
const dot = ([x, y]: Pair, size: number) =>
  `M${put(x - size)} ${put(y)}a${put(size)} ${put(size)} 0 1 0 ${put(size * 2)} 0a${put(size)} ${put(size)} 0 1 0 ${put(-size * 2)} 0Z`;

/** The sparks alive at this moment, the blue ones and the deeper ones. */
export function sparksAt(sparks: readonly Spark[], clock: number): readonly [string, string] {
  let pale = "";
  let deep = "";
  for (const spark of sparks) {
    const age = clock - spark.born;
    const k = age / spark.lives;
    if (k <= 0 || k >= 1) continue;
    const gone = (1 - Math.exp(-DRAG * age)) / DRAG;
    const at: Pair = [
      spark.from[0] + spark.speed[0] * gone,
      spark.from[1] + spark.speed[1] * gone + (SINK * age * age) / 2,
    ];
    // Out quickly, and away slowly.
    const size = spark.size * Math.min(1, k / 0.16) * Math.sqrt(1 - Math.max(0, (k - 0.3) / 0.7));
    if (size < 1.5) continue;
    const d = spark.dot ? dot(at, size) : star(at, size, spark.spin * age);
    if (spark.pale) pale += d;
    else deep += d;
  }
  return [pale, deep];
}

/** The ribbon's path round the ghost: its middle, how wide and how deep the ring is, its tilt. */
const RING = { x: 520, y: 640, wide: 690, deep: 170, tilt: -0.16 } as const;
const STEPS = 34;

/**
 * The ribbon with its head at `turn` and `long` radians of tail, from 0 (none) to `thick` units wide
 * at its fullest. The half of the ring in front of the ghost and the half behind it are apart.
 */
export function ribbonAt(turn: number, long: number, thick: number): readonly [string, string] {
  if (long < 0.05 || thick < 0.5) return ["", ""];
  const paths = ["", ""];
  let run: { front: boolean; top: string[]; foot: string[] } | null = null;
  const close = () => {
    if (run && run.top.length > 1)
      paths[run.front ? 0 : 1] += `M${run.top.join("L")}L${run.foot.reverse().join("L")}Z`;
    run = null;
  };
  for (let i = 0; i <= STEPS; i += 1) {
    const k = i / STEPS;
    const angle = turn - long * (1 - k);
    const x = RING.x + RING.wide * Math.sin(angle);
    const y = RING.y + RING.deep * Math.cos(angle) + (x - RING.x) * RING.tilt;
    // A thin tail, full near the head, and round at its very end.
    const half = (thick / 2) * k ** 0.8 * Math.sqrt(1 - Math.max(0, (k - 0.92) / 0.08) ** 2);
    const front = Math.cos(angle) > 0;
    const top = `${put(x)} ${put(y - half)}`;
    const foot = `${put(x)} ${put(y + half)}`;
    if (run && run.front !== front) {
      // Both halves share the place where it goes round the side, so there is no gap.
      run.top.push(top);
      run.foot.push(foot);
      close();
    }
    run ??= { front, top: [], foot: [] };
    run.top.push(top);
    run.foot.push(foot);
  }
  close();
  return [paths[0] as string, paths[1] as string];
}
