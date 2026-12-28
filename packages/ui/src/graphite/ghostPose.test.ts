import { describe, expect, it } from "vitest";
import { GHOST_REST, type GhostPose, ghostPath } from "./ghostPose";
import { LOGO_PATH, LOGO_SMALL_PATH } from "./logoPaths";

const pose = (part: Partial<GhostPose>): GhostPose => ({ ...GHOST_REST, ...part });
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
    expect(ghostPath(GHOST_REST)).toBe(LOGO_PATH);
    expect(ghostPath(GHOST_REST, true)).toBe(LOGO_SMALL_PATH);
    // Time alone does not move it: only a ripple or wind does.
    expect(ghostPath(pose({ time: 12.4 }))).toBe(LOGO_PATH);
  });

  it("moves its feet and keeps its crown", () => {
    const rest = joins(LOGO_PATH);
    const now = joins(ghostPath(pose({ time: 1.3, ripple: 1.6, wind: [-120, 20] })));
    const travelled = now.map(({ knot }, i) =>
      Math.hypot(knot[0] - (rest[i]?.knot[0] ?? 0), knot[1] - (rest[i]?.knot[1] ?? 0)),
    );
    // Knots, in order: left flank, the left foot's top and bottom, notch, middle foot, notch, right
    // foot, the right side, the crown.
    expect(travelled[8]).toBe(0);
    expect(travelled[7]).toBe(0);
    expect(travelled[2]).toBeGreaterThan(60);
    expect(travelled[2]).toBeGreaterThan(travelled[0] ?? 0);
  });

  it("stays as smooth as the logo at every join, whatever the wind", () => {
    const still = joins(LOGO_PATH).map(bend);
    for (const wind of [
      [0, 0],
      [-180, 40],
      [90, -60],
    ] as const)
      for (let time = 0; time < 4; time += 0.37)
        joins(ghostPath(pose({ time, ripple: 2.4, wind }))).forEach((join, i) => {
          expect(bend(join), `join ${i} at ${time.toFixed(2)} s`).toBeLessThan(
            (still[i] ?? 0) + 1.2,
          );
        });
  });

  it("never lets its feet cross or its outline run off", () => {
    for (let time = 0; time < 6; time += 0.21)
      for (const wind of [
        [-220, 60],
        [120, 0],
      ] as const) {
        const values = numbers(ghostPath(pose({ time, ripple: 2.4, wind })));
        for (const value of values) {
          expect(Number.isFinite(value)).toBe(true);
          expect(value).toBeGreaterThan(-420);
          expect(value).toBeLessThan(1420);
        }
      }
  });

  it("shuts its eyes to a line, and curves them when it is glad", () => {
    const eyes = (part: Partial<GhostPose>) => ghostPath(pose(part)).split("Z").slice(1, 3);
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
    const [left, right] = ghostPath(pose({ look: [1, 1] }))
      .split("Z")
      .slice(1, 3)
      .map(numbers);
    const across = (values: number[] | undefined) => (values ?? []).filter((_, i) => i % 2 === 0);
    expect(Math.min(...across(left))).toBeGreaterThan(541.5);
    expect(Math.max(...across(right))).toBeLessThan(1000);
  });
});
