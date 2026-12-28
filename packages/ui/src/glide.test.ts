import { describe, expect, it } from "vitest";
import { glideBox, glideFrom, glideLeft, glideScale } from "./glide";

const box = (left: number, top: number, width = 60, height = 28) => ({ left, top, width, height });

describe("the wash of what is chosen", () => {
  it("starts exactly where the last one stood, at its size", () => {
    const [from, to] = [box(100, 40, 80), box(200, 40, 40)];
    const offset = glideFrom(from, to);
    // Their middles are 80 apart, and it is drawn twice as wide about its middle.
    expect(offset).toEqual({ x: -80, y: 0, wide: 2, tall: 1 });
  });

  it("starts there as well in a part that is drawn smaller", () => {
    // 80 apart in the part's own px, which the window shows at three quarters of that.
    const [from, to] = [box(75, 30, 60, 21), box(135, 30, 60, 21)];
    const scale = glideScale(to.width, 80);
    expect(glideFrom(glideBox(from, scale), glideBox(to, scale))).toEqual({
      x: -80,
      y: 0,
      wide: 1,
      tall: 1,
    });
    // A width with a fraction is not a part drawn larger, and neither is one without a width.
    expect(glideScale(64.4, 64)).toBe(1);
    expect(glideScale(12.5, 13)).toBe(1);
    expect(glideScale(64.4, 0)).toBe(1);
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
