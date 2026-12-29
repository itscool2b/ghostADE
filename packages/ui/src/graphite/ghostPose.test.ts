import { describe, expect, it } from "vitest";
import { GHOST_LAYERS, GHOST_REST, type GhostPose, ghostParts } from "./ghostPose";
import { LOGO_OUTLINE_PATH, logoParts } from "./logoPaths";

const pose = (part: Partial<GhostPose>): GhostPose => ({ ...GHOST_REST, ...part });
const body = (part: Partial<GhostPose>) => ghostParts(pose(part)).body;
/** Its eyes, left then right, as what is drawn of each. */
const eyes = (part: Partial<GhostPose>) => ghostParts(pose(part)).eyes.split("Z").slice(0, -1);
const numbers = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

/** The outline's knots with the handle before and after each. */
function joins(d: string) {
  const at = numbers(d.slice(0, d.indexOf("Z")));
  const points = Array.from({ length: at.length / 2 }, (_, i) => [at[i * 2], at[i * 2 + 1]]) as [
    number,
    number,
  ][];
  const last = points.length - 1;
  return Array.from({ length: last / 3 }, (_, i) => ({
    before: points[i === 0 ? last - 1 : i * 3 - 1] as [number, number],
    knot: points[i * 3] as [number, number],
    after: points[i * 3 + 1] as [number, number],
  }));
}

/** How far a join is from straight, in degrees. */
const bend = ({ before, knot, after }: ReturnType<typeof joins>[number]) => {
  const into = Math.atan2(knot[1] - before[1], knot[0] - before[0]);
  const out = Math.atan2(after[1] - knot[1], after[0] - knot[0]);
  const turn = Math.abs(((((out - into) * 180) / Math.PI + 540) % 360) - 180);
  return Math.min(turn, 360 - turn);
};

describe("the living ghost", () => {
  it("is exactly the logo while nothing moves it", () => {
    for (const small of [false, true]) {
      const parts = ghostParts(GHOST_REST, small);
      const drawn = GHOST_LAYERS.filter(([layer]) => parts[layer]);
      expect(drawn.map(([layer, part]) => [part, parts[layer]])).toEqual(logoParts(small));
      // Only in a turn is any of its cap behind it in the cap's own colour.
      expect(parts.back).toBe("");
    }
    // Time alone does not move it: only a ripple or wind does.
    expect(ghostParts(pose({ time: 12.4 }))).toEqual(ghostParts(GHOST_REST));
  });

  it("moves its feet, and nothing where its cap sits", () => {
    const rest = joins(LOGO_OUTLINE_PATH);
    for (const wind of [
      [-120, 20],
      [220, -60],
    ] as const) {
      const now = joins(body({ time: 1.3, ripple: 1.6, wind }));
      const travelled = now.map(({ knot }, i) =>
        Math.hypot(knot[0] - (rest[i]?.knot[0] ?? 0), knot[1] - (rest[i]?.knot[1] ?? 0)),
      );
      // Knots, in order: where the back leaves the cap, the left side, its corner, the left foot, a
      // fold's two, the middle foot, a fold's two, the right foot, the right side, where that goes
      // under the cap, the top of the head.
      expect(travelled).toHaveLength(13);
      expect(travelled[0]).toBeLessThan(0.2);
      expect(travelled[11]).toBe(0);
      expect(travelled[12]).toBe(0);
      expect(travelled[3]).toBeGreaterThan(60);
      expect(travelled[3]).toBeGreaterThan(travelled[1] ?? 0);
    }
  });

  it("stays as smooth as the logo at every join, whatever the wind, and its folds stay folds", () => {
    const still = joins(LOGO_OUTLINE_PATH).map(bend);
    const folds = still.flatMap((turn, i) => (turn > 90 ? [i] : []));
    expect(folds).toEqual([4, 7]);
    for (const wind of [
      [0, 0],
      [-180, 40],
      [90, -60],
    ] as const)
      for (let time = 0; time < 4; time += 0.37)
        joins(body({ time, ripple: 2.4, wind })).forEach((join, i) => {
          expect(
            Math.abs(bend(join) - (still[i] ?? 0)),
            `join ${i} at ${time.toFixed(2)} s`,
          ).toBeLessThan(folds.includes(i) ? 15 : 1.2);
        });
  });

  it("never lets its feet cross or its outline run off", () => {
    for (let time = 0; time < 6; time += 0.21)
      for (const wind of [
        [-220, 60],
        [120, 0],
      ] as const) {
        const values = numbers(body({ time, ripple: 2.4, wind }));
        for (const value of values) {
          expect(Number.isFinite(value)).toBe(true);
          expect(value).toBeGreaterThan(-420);
          expect(value).toBeLessThan(1420);
        }
      }
  });

  it("shuts its eyes to a line, and curves them when it is glad", () => {
    const tall = (d: string | undefined) => {
      const y = numbers(d ?? "").filter((_, i) => i % 2 === 1);
      return Math.max(...y) - Math.min(...y);
    };
    expect(tall(eyes({ shut: 1 })[0])).toBeLessThan(tall(eyes({})[0]) * 0.3);
    // A glad eye is an arch: shorter than an open one, and made of more curves.
    expect(tall(eyes({ glad: 1 })[0])).toBeLessThan(tall(eyes({})[0]) * 0.75);
    expect(eyes({ glad: 0.001 })[0]?.match(/C/g)?.length).toBe(8);
    // It becomes glad from where its eyes were, without a jump.
    const open = numbers(eyes({})[0] ?? "");
    const begins = numbers(eyes({ glad: 0.0001 })[0] ?? "");
    expect(begins[0]).toBeCloseTo(open[0] ?? 0, 0);
    expect(begins[1]).toBeCloseTo(open[1] ?? 0, 0);
  });

  it("looks with both eyes, and keeps them inside its face", () => {
    const across = (values: number[] | undefined) => (values ?? []).filter((_, i) => i % 2 === 0);
    const down = (values: number[] | undefined) => (values ?? []).filter((_, i) => i % 2 === 1);
    const [still] = eyes({}).map(numbers);
    const [left, right] = eyes({ look: [1, 1] }).map(numbers);
    expect(Math.min(...across(left))).toBeGreaterThan(Math.min(...across(still)) + 30);
    expect(Math.max(...across(right))).toBeLessThan(1060);
    // As far up as it looks, they stay under the edge of its cap.
    for (const glad of [0, 1])
      for (const eye of eyes({ look: [0, -1], glad }).map(numbers))
        expect(Math.min(...down(eye))).toBeGreaterThan(236);
  });
});
