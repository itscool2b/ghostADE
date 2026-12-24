import { describe, expect, it } from "vitest";
import { ribbonAt, type Spark, sparksAt, star } from "./ghostMagic";

const spark = (part: Partial<Spark> = {}): Spark => ({
  born: 1,
  lives: 1,
  from: [0, 0],
  speed: [1000, 0],
  size: 100,
  spin: 0,
  dot: false,
  pale: false,
  ...part,
});
const numbers = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
const reach = (d: string) => {
  const x = numbers(d).filter((_, i) => i % 2 === 0);
  return { left: Math.min(...x), right: Math.max(...x) };
};

describe("the ghost's magic", () => {
  it("draws a star with four points and its sides drawn in", () => {
    const d = star([100, 100], 50);
    expect(d.match(/Q/g)).toHaveLength(4);
    expect(d.startsWith("M100 50")).toBe(true);
    expect(d).toContain("150 100");
  });

  it("flies a spark out, slower and slower, and lets it go out", () => {
    const at = (clock: number) => sparksAt([spark()], clock)[1];
    expect(at(0.9)).toBe("");
    expect(at(2.1)).toBe("");
    const middle = (clock: number) => {
      const { left, right } = reach(at(clock));
      return (left + right) / 2;
    };
    expect(middle(1.2)).toBeGreaterThan(80);
    expect(middle(1.4) - middle(1.2)).toBeGreaterThan(middle(1.8) - middle(1.6));
    const wide = (clock: number) => {
      const { left, right } = reach(at(clock));
      return right - left;
    };
    expect(wide(1.3)).toBeGreaterThan(wide(1.95) * 1.5);
  });

  it("keeps the two blues apart", () => {
    const [pale, deep] = sparksAt([spark({ pale: true }), spark({ dot: true })], 1.3);
    expect(pale).toContain("Q");
    expect(deep).toContain("a");
  });

  it("runs its ribbon round the ghost, one half before it and one behind", () => {
    expect(ribbonAt(0, 0, 40)).toEqual(["", ""]);
    // A short one right in front, right behind, and one going round the side.
    const [front, none] = ribbonAt(0.3, 0.6, 40);
    expect(front).not.toBe("");
    expect(none).toBe("");
    const [never, behind] = ribbonAt(Math.PI + 0.3, 0.6, 40);
    expect(never).toBe("");
    expect(behind).not.toBe("");
    const [near, far] = ribbonAt(Math.PI / 2 + 0.6, 1.4, 40);
    expect(near).not.toBe("");
    expect(far).not.toBe("");
    // The two halves meet at the side.
    expect(Math.abs(reach(near).right - reach(far).right)).toBeLessThan(12);
  });
});
