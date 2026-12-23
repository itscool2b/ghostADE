import { brush, clamp, even, lerp, type Point, type Stroke } from "../ink.ts";
import { draw, type Flight, setDown } from "./flight.ts";

/** A way for a small wing to fly, on a page of its own units. */
export interface Route {
  /** Where it is, given how far along it is, from 0 to 1. */
  at: (far: number) => Point;
  /** How far along it is after so much of its time, each from 0 to 1. */
  after: (time: number) => number;
}

const POINTS = 160;

/** From a point through curves, each two handles and an end. It slows as it climbs, and falls faster. */
export function route(start: Point, curves: readonly (readonly [Point, Point, Point])[]): Route {
  let from = start;
  const samples: Point[] = [start];
  for (const [first, second, end] of curves) {
    for (let i = 1; i <= 24; i++) {
      const t = i / 24;
      const [a, b, c, d] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
      samples.push([
        a * from[0] + b * first[0] + c * second[0] + d * end[0],
        a * from[1] + b * first[1] + c * second[1] + d * end[1],
      ]);
    }
    from = end;
  }
  const line = even(samples, POINTS);
  const heights = line.map(([, y]) => y);
  const top = Math.min(...heights);
  const drop = Math.max(...heights) - top || 1;
  const clock = [0];
  for (let i = 1; i <= POINTS; i++)
    clock.push(
      (clock[i - 1] as number) + 1 / Math.sqrt(0.3 + ((heights[i] as number) - top) / drop),
    );
  return {
    at: (far) => {
      const along = clamp(far) * POINTS;
      const near = Math.min(POINTS - 1, Math.floor(along));
      const [ax, ay] = line[near] as Point;
      const [bx, by] = line[near + 1] as Point;
      return [lerp(ax, bx, along - near), lerp(ay, by, along - near)];
    },
    after: (time) => {
      const goal = clamp(time) * (clock[POINTS] as number);
      const next = Math.max(
        1,
        clock.findIndex((reached) => reached >= goal),
      );
      const from = clock[next - 1] as number;
      return (next - 1 + (goal - from) / ((clock[next] as number) - from)) / POINTS;
    },
  };
}

/** The line a wing leaves between two places on its way: full where the wing is, dry where it began. */
export function wake(
  { at }: Route,
  tail: number,
  head: number,
  stroke: Pick<Stroke, "width" | "seed" | "take">,
): string {
  if (head - tail < 0.02) return "";
  const line = Array.from({ length: 91 }, (_, i) => at(lerp(head, tail, i / 90)));
  return brush(line, {
    weight: (along) => Math.min(1, along / 0.05) * (1 - 0.6 * along),
    stray: 1.4,
    hairs: 3,
    dry: 0.3,
    steps: 60,
    ...stroke,
  });
}

/** How far it leans into the way it is going, upright as it is. */
const LEAN = 32;

/** A small wing on its way, `wide` units across: its shapes, and where on the page they stand. */
export function wingOn(
  { at }: Route,
  far: number,
  wide: number,
  time: number,
  { leaning = 1, ...flight }: Flight & { leaning?: number },
) {
  const [ax, ay] = at(far - 0.02);
  const [bx, by] = at(far + 0.02);
  const lean = leaning * LEAN * Math.cos(Math.atan2(by - ay, bx - ax));
  return {
    ...draw(time, { heft: 2, sheds: false, ...flight }),
    transform: setDown(at(far), wide, lean),
  };
}
