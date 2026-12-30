import { describe, expect, it } from "vitest";
import { GHOST_REST, type GhostPose, ghostParts, type Pair } from "./ghostPose";
import { pairs } from "./ghostShape";
import { AXIS, twirledEye, twirledOutline } from "./ghostTwirl";
import { LOGO_OUTLINE_PATH } from "./logoPaths";

const still = (): Pair => [0, 0];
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
    let off = 0;
    for (const [x, y] of along(twirledOutline(0, 0, still))) {
      let near = Number.POSITIVE_INFINITY;
      for (const [a, b] of logo) near = Math.min(near, (a - x) ** 2 + (b - y) ** 2);
      off = Math.max(off, Math.sqrt(near));
    }
    expect(off).toBeLessThan(5);
  });

  it("stays one body all the way round: as tall, near as wide, and in one place", () => {
    for (const flare of [0, 0.4, 1])
      for (const turn of TURNS) {
        const { left, right, top, foot } = box(along(twirledOutline(turn, flare, still)));
        // Its head is as high as it was: the cap sits on it.
        expect(top).toBeGreaterThan(40);
        expect(top).toBeLessThan(46);
        expect(foot).toBeGreaterThan(820);
        expect(foot).toBeLessThan(1010);
        expect(right - left).toBeGreaterThan(780);
        expect(right - left).toBeLessThan(1420);
        // It sways about its middle and does not wander off.
        expect(Math.abs((left + right) / 2 - AXIS)).toBeLessThan(190);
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
    for (const flare of [0, 0.5, 1]) {
      let before = pairs(twirledOutline(0, flare, still));
      for (let turn = step; turn < 2 * Math.PI + step; turn += step) {
        const now = pairs(twirledOutline(turn, flare, still));
        const gone = now.map(([x, y], i) => {
          const [a, b] = before[i] as Pair;
          return Math.hypot(a - x, b - y);
        });
        expect(Math.max(...gone), `${flare} at ${turn}`).toBeLessThan(40);
        before = now;
      }
    }
  });

  it("takes its eyes round the side and back, inside its body", () => {
    const face: Pair = [840, 360];
    expect(twirledEye(face, 1e-6)?.x).toBeCloseTo(840, 0);
    // To the right first, then away behind, and in again from the left.
    expect(twirledEye(face, 0.5)?.x).toBeGreaterThan(900);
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
    const eyes = (part: Partial<GhostPose>) =>
      ghostParts({ ...GHOST_REST, ...part }).eyes.split("M").length - 1;
    expect(eyes({})).toBe(2);
    expect(eyes({ turn: Math.PI, flare: 1 })).toBe(0);
    expect(eyes({ turn: 0.4, flare: 0.5 })).toBe(2);
  });
});
