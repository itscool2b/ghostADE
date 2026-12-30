import { describe, expect, it } from "vitest";
import { turnedCap } from "./ghostCap";
import { type Pair, pairs } from "./ghostShape";
import { twirledOutline } from "./ghostTwirl";
import { LOGO_CAP_PATH, LOGO_UNDER_PATH } from "./logoPaths";

const TURNS = Array.from({ length: 72 }, (_, i) => (i / 72) * 2 * Math.PI);

/** The shapes of a path of quadratic or cubic curves and lines, each as points close together. */
const shapes = (d: string): Pair[][] =>
  d
    .split("Z")
    .filter(Boolean)
    .map((shape) => {
      let from: Pair = [0, 0];
      const walk: Pair[] = [];
      for (const [, command, rest] of shape.matchAll(/([MLQC])([^MLQC]+)/g)) {
        const [a, b = a, c = b] = pairs(rest ?? "") as [Pair, Pair?, Pair?];
        if (command === "M" || command === "L") {
          walk.push(a);
          from = a;
          continue;
        }
        const to = command === "Q" ? b : c;
        for (let step = 1; step <= 6; step += 1) {
          const t = step / 6;
          const at = (axis: 0 | 1) =>
            command === "Q"
              ? (1 - t) ** 2 * from[axis] + 2 * t * (1 - t) * a[axis] + t * t * to[axis]
              : (1 - t) ** 3 * from[axis] +
                3 * t * (1 - t) ** 2 * a[axis] +
                3 * t * t * (1 - t) * b[axis] +
                t ** 3 * to[axis];
          walk.push([at(0), at(1)]);
        }
        from = to;
      }
      return walk;
    });

/** How much a shape covers, below nothing when it runs against the clock. */
const covers = (shape: readonly Pair[]) =>
  shape.reduce((sum, [x, y], i) => {
    const [a, b] = shape[(i + 1) % shape.length] as Pair;
    return sum + (x * b - a * y) / 2;
  }, 0);

/** Where the edges of what is drawn cross a height, and whether each goes down (1) or up (-1) there. */
const crossed = (drawn: readonly (readonly Pair[])[], y: number) =>
  drawn.flatMap((shape) =>
    shape.flatMap(([ax, ay], i): Pair[] => {
      const [bx, by] = shape[(i + 1) % shape.length] as Pair;
      if (ay > y === by > y) return [];
      return [[ax + ((y - ay) / (by - ay)) * (bx - ax), by > ay ? 1 : -1]];
    }),
  );
/** Whether a place at that height is painted: how often what is drawn goes round it, as it fills. */
const filled = (edges: readonly Pair[], x: number) =>
  edges.reduce((round, [at, way]) => (x < at ? round + way : round), 0) !== 0;
const painted = (drawn: readonly (readonly Pair[])[], [x, y]: Pair) => filled(crossed(drawn, y), x);

const box = (points: readonly Pair[]) => {
  const [x, y] = [points.map(([value]) => value), points.map(([, value]) => value)];
  return {
    left: Math.min(...x),
    right: Math.max(...x),
    top: Math.min(...y),
    foot: Math.max(...y),
  };
};

describe("the cap in a turn", () => {
  it("is the logo's own cap when nothing has turned it, to less than a hundredth of its width", () => {
    const drawn = turnedCap(0);
    expect(drawn.back).toBe("");
    const [cap, under] = [shapes(drawn.cap), shapes(drawn.under)];
    const [logoCap, logoUnder] = [shapes(LOGO_CAP_PATH), shapes(LOGO_UNDER_PATH)];
    // Every place a few units inside the logo's cap is in this one, and the other way about.
    const near: readonly Pair[] = [
      [-5, 0],
      [5, 0],
      [0, -5],
      [0, 5],
    ];
    const deep = (shape: readonly Pair[][], point: Pair, as: boolean) =>
      near.every(([x, y]) => painted(shape, [point[0] + x, point[1] + y]) === as);
    let seen = 0;
    for (let x = 270; x <= 1110; x += 12)
      for (let y = 10; y <= 300; y += 12) {
        const point: Pair = [x, y];
        if (deep(logoCap, point, true)) {
          expect(painted(cap, point), `${point} is in the logo's cap`).toBe(true);
          seen += 1;
        } else if (deep(logoCap, point, false))
          expect(painted(cap, point), `${point} is not`).toBe(false);
        // What is behind may go on where the ghost hides it, and is whole where it does not.
        if (deep(logoUnder, point, true) && !painted(logoCap, point))
          expect(painted(under, point), `${point} is under its brim`).toBe(true);
      }
    expect(seen).toBeGreaterThan(500);
  });

  it("keeps the crown on the head all the way round, as high and as wide", () => {
    for (const turn of TURNS) {
      const [crown] = shapes(turnedCap(turn).cap);
      const { left, right, top, foot } = box(crown as Pair[]);
      expect(top).toBeCloseTo(26.7, 0);
      expect(right - left).toBeGreaterThan(630);
      expect(right - left).toBeLessThan(650);
      expect(foot).toBeLessThan(292);
      // The body comes out from under it where its rim ends, on both sides, however fast it spins.
      for (const flare of [0, 1]) {
        const body = shapes(twirledOutline(turn, flare, () => [0, 0]))[0] as Pair[];
        const neck = box(body.filter(([, y]) => Math.abs(y - 280) < 5));
        expect(Math.abs(neck.left - left)).toBeLessThan(9);
        expect(Math.abs(neck.right - right)).toBeLessThan(9);
      }
    }
  });

  it("takes its opening round the side with the face, and has none from behind", () => {
    const opening = (turn: number) =>
      shapes(turnedCap(turn).cap).filter((shape) => covers(shape) < 0);
    const middle = (turn: number) => {
      const { left, right } = box(opening(turn)[0] as Pair[]);
      return (left + right) / 2;
    };
    expect(opening(0)).toHaveLength(1);
    expect(middle(0.6)).toBeGreaterThan(middle(0.01) + 40);
    expect(middle(-0.6)).toBeLessThan(middle(0.01) - 40);
    for (const turn of [1.6, 2.4, Math.PI, 4]) expect(opening(turn), String(turn)).toHaveLength(0);
    // A hole in the crown and not past its edge, and the head is behind all of it.
    for (const turn of TURNS)
      for (const hole of opening(turn)) {
        const [crown] = shapes(turnedCap(turn).cap) as [Pair[]];
        const body = shapes(twirledOutline(turn, 0, () => [0, 0]));
        const { left, right, top, foot } = box(hole);
        const centre: Pair = [(left + right) / 2, (top + foot) / 2];
        if (right - left < 12) continue;
        expect(painted([crown], centre), `${turn}`).toBe(true);
        expect(painted(body, centre), `${turn}`).toBe(true);
      }
  });

  it("brings its brim round over the face and takes it away behind the head", () => {
    // At rest and from behind the brim is at the side, a quarter round it is over the face.
    const brow = (turn: number) => painted(shapes(turnedCap(turn).cap), [620, 300]);
    expect([0.2, Math.PI / 2, Math.PI].map(brow)).toEqual([false, true, false]);
    // From the left side to the right, and what is behind the head is drawn behind it.
    expect(box(shapes(turnedCap(0).cap).flat()).left).toBeLessThan(300);
    expect(box(shapes(turnedCap(Math.PI).cap).flat()).right).toBeGreaterThan(930);
    // Only the crown is in front then. Straight behind, all that is seen of the brim is what is
    // under it.
    for (const turn of [4, 4.4, 1.5 * Math.PI, 5, 5.5]) {
      const away = turnedCap(turn);
      expect(shapes(away.cap).filter((shape) => covers(shape) > 0)).toHaveLength(1);
      expect(shapes(away.under).length).toBeGreaterThan(1);
      if (turn === 4 || turn === 5.5) expect(away.back).not.toBe("");
    }
  });

  it("never jumps, wherever it is", () => {
    // The whole of it, sampled: how much of the picture is another colour a hundredth of a turn on.
    const across = Array.from({ length: 54 }, (_, i) => 100 + 20 * i);
    const down = Array.from({ length: 19 }, (_, i) => 20 * i);
    const seen = (turn: number) => {
      const { back, under, cap } = turnedCap(turn);
      const body = twirledOutline(turn, 1, () => [0, 0]);
      const layers = [cap, body, under, back].map(shapes);
      return down.flatMap((y) => {
        const edges = layers.map((layer) => crossed(layer, y));
        // The back is the cap's colour too.
        return across.map((x) => edges.findIndex((layer) => filled(layer, x)) % 3);
      });
    };
    let before = seen(0);
    for (let step = 1; step <= 100; step += 1) {
      const now = seen((step / 100) * 2 * Math.PI);
      const changed = now.filter((what, i) => what !== before[i]).length / now.length;
      expect(changed, `step ${step}`).toBeLessThan(0.05);
      before = now;
    }
  });
});
