import { describe, expect, it } from "vitest";
import { type Box, lettersAt, lettersWay } from "./useLetters";

/** The boxes setup has at each size: its heading's lettering, the corner's, the steps and the title. */
const WINDOWS = [
  { size: "960 by 640", heading: [411, 187.1, 250.7], steps: [287, 56.5, 673, 87.5], title: 136 },
  { size: "1280 by 800", heading: [548, 258.4, 334.3], steps: [447, 56.5, 833, 87.5], title: 172 },
  {
    size: "1440 by 900",
    heading: [620.5, 308.8, 361.6],
    steps: [527, 56.5, 913, 87.5],
    title: 222,
  },
  { size: "720 by 600", heading: [304.7, 166.3, 200.9], steps: [199, 56.5, 521, 87.5], title: 120 },
] as const;

const box = ([left, top, width]: readonly [number, number, number]): Box => ({ left, top, width });
/** What is seen of it: its capitals, in a box one em high and 5.022 em wide. */
const seen = ({ left, top, width }: Box) => {
  const em = width / 5.022;
  return { left, right: left + width, top: top + 0.145 * em, bottom: top + 0.855 * em };
};

describe("the lettering's way between the heading and the corner", () => {
  for (const { size, heading, steps, title } of WINDOWS) {
    const from = box(heading);
    const corner: Box = { left: size === "720 by 600" ? 16 : 32, top: 63.5, width: 85.4 };
    const [left, top, right, bottom] = steps;

    it(`starts and ends where it stands, at ${size}`, () => {
      expect(lettersAt(from, corner, { left, bottom }, 0)).toEqual(from);
      const end = lettersAt(from, corner, { left, bottom }, 1);
      expect(end.left).toBeCloseTo(corner.left);
      expect(end.top).toBeCloseTo(corner.top);
      expect(end.width).toBeCloseTo(corner.width);
    });

    it(`never passes over the names of the steps, nor over the page's title, at ${size}`, () => {
      let before = Number.POSITIVE_INFINITY;
      for (let k = 0; k <= 1.0001; k += 0.01) {
        const it = seen(lettersAt(from, corner, { left, bottom }, Math.min(1, k)));
        const over = it.right > left && it.left < right && it.bottom > top && it.top < bottom;
        expect(over, `at ${k.toFixed(2)}`).toBe(false);
        // The title's words begin at the page's left edge and are half its width at most.
        if (it.left < 260 && it.top < 300)
          expect(it.bottom, `at ${k.toFixed(2)}`).toBeLessThan(title);
        expect(it.top, "it only rises").toBeLessThanOrEqual(before + 0.01);
        before = it.top;
      }
    });
  }

  it("goes the same way back", () => {
    const heading = box(WINDOWS[0].heading);
    const corner: Box = { left: 32, top: 63.5, width: 85.4 };
    const steps = { left: 287, bottom: 87.5 };
    const there = lettersWay(heading, corner, steps);
    const back = lettersWay(corner, heading, steps);
    expect(there.at(-1)?.transform).toBe("translate(0.00px, 0.00px) scale(1.0000)");
    expect(back.at(-1)?.transform).toBe("translate(0.00px, 0.00px) scale(1.0000)");
    expect(there[0]?.transform).toContain("translate(379.00px, 123.60px)");
    expect(back[0]?.transform).toContain("translate(-379.00px, -123.60px)");
  });

  it("goes straight there when there are no steps to pass", () => {
    const heading = box(WINDOWS[1].heading);
    const corner: Box = { left: 32, top: 63.5, width: 85.4 };
    expect(lettersAt(heading, corner, null, 0)).toEqual(heading);
    expect(lettersAt(heading, corner, null, 1).top).toBeCloseTo(63.5);
  });
});
