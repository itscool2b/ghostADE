import { describe, expect, it } from "vitest";
import { glideFrom, glideLeft } from "./glide";

const box = (left: number, top: number, width = 60, height = 28) => ({ left, top, width, height });

describe("the wash of what is chosen", () => {
  it("starts exactly where the last one stood, at its size", () => {
    const [from, to] = [box(100, 40, 80), box(200, 40, 40)];
    const offset = glideFrom(from, to);
    // Their middles are 80 apart, and it is drawn twice as wide about its middle.
    expect(offset).toEqual({ x: -80, y: 0, wide: 2, tall: 1 });
  });

  it("is picked up from where it is when the choice changes again on the way", () => {
    const [a, b, c] = [box(0, 0), box(100, 0), box(200, 0)];
    const first = glideFrom(a, b);
    if (!first) throw new Error("it slides");
    // Half way from a to b it is drawn at 50, which is 150 short of c.
    expect(glideFrom(b, c, glideLeft(first, 0.5))).toEqual({ x: -150, y: 0, wide: 1, tall: 1 });
    // A spring that has gone past its end is drawn past it.
    expect(glideLeft(first, 1.04).x).toBeCloseTo(4);
  });

  it("does not streak across a long list, or slide from or to something not drawn", () => {
    expect(glideFrom(box(0, 0), box(0, 2000))).toBeNull();
    expect(glideFrom(box(0, 0, 0, 0), box(0, 40))).toBeNull();
    expect(glideFrom(box(0, 40), box(0, 40))).toBeNull();
  });
});
