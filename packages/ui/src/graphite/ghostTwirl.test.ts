import { describe, expect, it } from "vitest";
import { GHOST_REST, type GhostPose, ghostPath, type Pair } from "./ghostPose";
import { twirledEye, twirledOutline } from "./ghostTwirl";
import { LOGO_OUTLINE_PATH } from "./logoPaths";

const still = (): Pair => [0, 0];
const pairs = (d: string): Pair[] => {
  const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  return Array.from({ length: numbers.length >> 1 }, (_, i) => [
    numbers[i * 2] as number,
    numbers[i * 2 + 1] as number,
  ]);
};
/** Points along a path of cubic (C) or quadratic (Q) curves, close together. */
const along = (d: string, fine = 24): Pair[] => {
  const points = pairs(d);
  const order = d.includes("Q") ? 2 : 3;
  const walk: Pair[] = [];
  for (let i = 0; i + order < points.length; i += order)
    for (let step = 0; step < fine; step += 1) {
      const t = step / fine;
      const [a, b, c, e] = points.slice(i, i + 4) as [Pair, Pair, Pair, Pair];
      const at = (axis: 0 | 1) =>
        order === 2
          ? (1 - t) ** 2 * a[axis] + 2 * t * (1 - t) * b[axis] + t * t * c[axis]
          : (1 - t) ** 3 * a[axis] +
            3 * t * (1 - t) ** 2 * b[axis] +
            3 * t * t * (1 - t) * c[axis] +
            t ** 3 * e[axis];
      walk.push([at(0), at(1)]);
    }
  return walk;
};
const box = (points: readonly Pair[]) => {
  const x = points.map(([value]) => value);
  const y = points.map(([, value]) => value);
  return {
    left: Math.min(...x),
    right: Math.max(...x),
    top: Math.min(...y),
    foot: Math.max(...y),
  };
};
const TURNS = Array.from({ length: 48 }, (_, i) => (i / 48) * 2 * Math.PI);

describe("the ghost turning round", () => {
  it("is the logo, within half a hundredth of its width, when nothing has turned it", () => {
    const logo = along(LOGO_OUTLINE_PATH, 300);
    for (const [x, y] of along(twirledOutline(0, 0, still))) {
      const near = Math.min(...logo.map(([a, b]) => Math.hypot(a - x, b - y)));
      expect(near).toBeLessThan(5);
    }
  });

  it("stays one body all the way round: as tall, near as wide, and in one place", () => {
    for (const flare of [0, 0.4, 1])
      for (const turn of TURNS) {
        const { left, right, top, foot } = box(along(twirledOutline(turn, flare, still)));
        expect(top).toBeGreaterThan(-12);
        expect(top).toBeLessThan(30);
        expect(foot).toBeGreaterThan(820);
        expect(foot).toBeLessThan(1010);
        expect(right - left).toBeGreaterThan(780);
        expect(right - left).toBeLessThan(1420);
        // It sways about its middle and does not wander off.
        expect(Math.abs((left + right) / 2 - 560)).toBeLessThan(190);
      }
  });

  it("throws its hem out the wider the faster it goes", () => {
    const wide = (flare: number) => {
      const { left, right } = box(along(twirledOutline(Math.PI / 2, flare, still)));
      return right - left;
    };
    expect(wide(1)).toBeGreaterThan(wide(0.5) + 40);
    expect(wide(0.5)).toBeGreaterThan(wide(0) + 20);
  });

  it("never jumps as it turns", () => {
    const step = 0.05;
    for (const flare of [0, 0.5, 1])
      for (let turn = 0; turn < 2 * Math.PI; turn += step) {
        const next = pairs(twirledOutline(turn + step, flare, still));
        pairs(twirledOutline(turn, flare, still)).forEach(([x, y], i) => {
          const [a, b] = next[i] as Pair;
          expect(Math.hypot(a - x, b - y)).toBeLessThan(40);
        });
      }
  });

  it("takes its eyes round the side and back, inside its body", () => {
    const face: Pair = [620, 230];
    expect(twirledEye(face, 1e-6)?.x).toBeCloseTo(620, 0);
    // To the right first, then away behind, and in again from the left.
    expect(twirledEye(face, 0.5)?.x).toBeGreaterThan(640);
    expect(twirledEye(face, Math.PI)).toBeNull();
    expect(twirledEye(face, 5.4)?.x).toBeLessThan(600);
    for (const turn of TURNS) {
      const at = twirledEye(face, turn);
      if (!at) continue;
      expect(at.narrow).toBeGreaterThan(0);
      expect(at.narrow).toBeLessThanOrEqual(1.15);
      const { left, right } = box(along(twirledOutline(turn, 0, still)));
      expect(at.x).toBeGreaterThan(left);
      expect(at.x).toBeLessThan(right);
    }
  });

  it("draws no eyes on its back", () => {
    const holes = (part: Partial<GhostPose>) =>
      ghostPath({ ...GHOST_REST, ...part }).split("M").length - 2;
    expect(holes({})).toBe(2);
    expect(holes({ turn: Math.PI, flare: 1 })).toBe(0);
    expect(holes({ turn: 0.4, flare: 0.5 })).toBe(2);
  });
});
