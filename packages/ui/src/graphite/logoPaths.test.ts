import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import graphiteCss from "./graphite.css?raw";
import {
  LOCKUP,
  LOGO_CAP,
  LOGO_CAP_PATH,
  LOGO_COLOR,
  LOGO_EYE_PATHS,
  LOGO_EYES,
  LOGO_INK_PATH,
  LOGO_LINE_PATHS,
  LOGO_OUTLINE_PATH,
  LOGO_SMALL_EYE_PATHS,
  LOGO_TILE,
  LOGO_UNDER,
  LOGO_VIEWBOX,
  logoParts,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "./logoPaths";
import { contrastRatio, GRAPHITE_COLORS } from "./tokens";
import tokensCss from "./tokens.css?raw";

type Point = readonly [number, number];

/** Points along a path made of M, C, L and Z commands, as it is drawn. */
function drawn(d: string): Point[] {
  const out: Point[] = [];
  let from: Point = [0, 0];
  for (const [, command, rest] of d.matchAll(/([MCL])([^MCLZ]+)/g)) {
    const n = (rest ?? "").match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    const at = (i: number): Point => [n[i * 2] ?? 0, n[i * 2 + 1] ?? 0];
    if (command !== "C") {
      from = at(0);
      out.push(from);
      continue;
    }
    const [a, b, to] = [at(0), at(1), at(2)];
    for (let step = 1; step <= 24; step += 1) {
      const t = step / 24;
      const u = 1 - t;
      const part = (i: 0 | 1) =>
        u ** 3 * from[i] + 3 * u * u * t * a[i] + 3 * u * t * t * b[i] + t ** 3 * to[i];
      out.push([part(0), part(1)]);
    }
    from = to;
  }
  return out;
}

/** The shapes of a path, each with what it covers: below nothing when it runs against the clock. */
const shapes = (d: string) =>
  d
    .split(/(?=M)/)
    .map(drawn)
    .map((points) => ({
      points,
      covers: points.reduce((sum, [x, y], i) => {
        const [a, b] = points[(i + 1) % points.length] ?? [0, 0];
        return sum + (x * b - a * y) / 2;
      }, 0),
    }));

/** Whether a point is inside a shape. */
const inside = (points: readonly Point[], [x, y]: Point) =>
  points.reduce((odd, [ax, ay], i) => {
    const [bx, by] = points[(i + 1) % points.length] ?? [0, 0];
    return ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax) ? !odd : odd;
  }, false);

const extent = (d: string) => {
  const points = drawn(d);
  const [x, y] = [points.map((point) => point[0]), points.map((point) => point[1])];
  return {
    left: Math.min(...x),
    right: Math.max(...x),
    top: Math.min(...y),
    bottom: Math.max(...y),
  };
};

describe("the logo", () => {
  it.each([
    ["full", logoParts()],
    ["small", logoParts(true)],
  ])(
    "%s logo is four flat parts, the cap over the ghost, that fill the view box together",
    (_, parts) => {
      expect(parts.map(([part]) => part)).toEqual(["under", "body", "eyes", "cap"]);
      for (const [part, d] of parts) {
        // Only commands the iPhone app's generator and the favicons' rasteriser read.
        expect(d, part).toMatch(/^M[MCLZ\d. -]+Z$/);
        expect(d.match(/Z/g)?.length, part).toBe(d.match(/M/g)?.length);
      }
      // To a unit or two. (The curves' handles reach a little outside.)
      const [w, h] = LOGO_VIEWBOX;
      const { left, right, top, bottom } = extent(parts.map(([, d]) => d).join(""));
      for (const [edge, wall] of [
        [left, 0],
        [top, 0],
        [right, w],
        [bottom, h],
      ] as const)
        expect(Math.abs(edge - wall)).toBeLessThan(2);
    },
  );

  it("has holes that run the other way round, so they are holes by either rule of filling", () => {
    // The crown and brim in one, and the opening over the strap.
    const [cap, opening, ...more] = shapes(LOGO_CAP_PATH);
    expect(more).toHaveLength(0);
    expect(cap?.covers).toBeGreaterThan(100_000);
    expect(opening?.covers).toBeLessThan(-8_000);
    // In one colour: the cap with its opening, and the ghost with its eyes.
    const [crown, strap, ghost, ...eyes] = shapes(LOGO_INK_PATH);
    expect(eyes).toHaveLength(2);
    expect(Math.sign(strap?.covers ?? 0)).toBe(-Math.sign(crown?.covers ?? 0));
    for (const eye of eyes) expect(Math.sign(eye.covers)).toBe(-Math.sign(ghost?.covers ?? 0));
    expect(LOGO_INK_PATH).toMatch(/^M[MCLZ\d. -]+Z$/);
  });

  it("wears its cap: the head fills the opening and never shows past the crown", () => {
    const [crown, opening] = shapes(LOGO_CAP_PATH).map(({ points }) => points);
    if (!crown || !opening) throw new Error("the cap is a crown with an opening");
    const head = drawn(LOGO_OUTLINE_PATH).filter(([, y]) => y < 265);
    expect(head.length).toBeGreaterThan(20);
    for (const point of head) expect(inside(crown, point), String(point)).toBe(true);
    for (const point of opening) expect(inside(drawn(LOGO_OUTLINE_PATH), point)).toBe(true);
  });

  it("keeps its cap to be seen on white and on near black", () => {
    expect(contrastRatio(LOGO_CAP.light, "#ffffff")).toBeGreaterThan(10);
    expect(contrastRatio(LOGO_CAP.dark, GRAPHITE_COLORS.window)).toBeGreaterThanOrEqual(3);
    for (const look of ["light", "dark"] as const) {
      // The ghost stands out from its cap, and the cap's darker side is the darker one.
      expect(contrastRatio(LOGO_CAP[look], LOGO_COLOR), look).toBeGreaterThan(3);
      expect(contrastRatio(LOGO_UNDER[look], LOGO_COLOR), look).toBeGreaterThan(
        contrastRatio(LOGO_CAP[look], LOGO_COLOR),
      );
    }
  });

  it("is drawn in seven strokes: the ghost, its cap with three things on it, and two eyes", () => {
    expect(LOGO_LINE_PATHS).toHaveLength(7);
    const [ghost, ...rest] = LOGO_LINE_PATHS.map(extent);
    // The ghost first, as large as it is seen, and nothing past the box.
    expect(ghost?.top).toBeGreaterThan(200);
    expect(ghost?.bottom).toBeCloseTo(LOGO_VIEWBOX[1], 0);
    for (const { left, right, top, bottom } of rest) {
      expect(left).toBeGreaterThan(280);
      expect(right).toBeLessThan(1100);
      expect(top).toBeGreaterThan(-1);
      expect(bottom).toBeLessThan(440);
    }
  });

  it.each([
    ["full", LOGO_EYE_PATHS],
    ["small", LOGO_SMALL_EYE_PATHS],
  ])("%s eyes stand apart, well inside the ghost", (_, eyes) => {
    const [left, right] = eyes.map(extent);
    const body = extent(LOGO_OUTLINE_PATH);
    if (!left || !right) throw new Error("the ghost has two eyes");
    // They stand upright, level with each other, and are one size.
    expect(right.right - right.left).toBeCloseTo(left.right - left.left, 0);
    expect(right.top).toBeCloseTo(left.top, 0);
    expect(right.left - left.right).toBeGreaterThan(70);
    expect(left.left).toBeGreaterThan(body.left + 300);
    expect(right.right).toBeLessThan(body.right - 100);
  });

  it("is one ghost everywhere: the file for the brand, and the tokens in light and in dark", () => {
    const file = readFileSync(
      fileURLToPath(new URL("../../../../docs/design/brand/ghost.svg", import.meta.url)),
      "utf8",
    );
    for (const [, d] of logoParts()) expect(file).toContain(d);
    for (const colour of [LOGO_COLOR, LOGO_EYES, LOGO_CAP.light, LOGO_UNDER.light])
      expect(file).toContain(`fill="${colour}"`);
    // One declaration: neither light nor dark recolours the ghost or its eyes.
    const said = (token: string) =>
      [...tokensCss.matchAll(new RegExp(`--g-${token}:\\s*([^;]+);`, "g"))].map(
        ([, value]) => value,
      );
    expect(said("ghost")).toEqual([LOGO_COLOR]);
    expect(said("ghost-eyes")).toEqual([LOGO_EYES]);
    // The cap has two: dark first, then light, chosen or the system's own.
    expect(said("ghost-cap")).toEqual([LOGO_CAP.dark, LOGO_CAP.light, LOGO_CAP.light]);
    expect(said("ghost-under")).toEqual([LOGO_UNDER.dark, LOGO_UNDER.light, LOGO_UNDER.light]);
    expect(LOGO_TILE).toBe("#ffffff");
  });

  it("letters the name as one outline, standing on its line and as wide as its box", () => {
    expect(WORDMARK_PATH).toMatch(/^[MLQZ\d -]+$/);
    // G h o s t A D E: the o, the A and the D have a counter each.
    expect(WORDMARK_PATH.match(/M/g)?.length).toBeGreaterThanOrEqual(11);
    expect(WORDMARK_PATH.match(/Z/g)?.length).toBe(WORDMARK_PATH.match(/M/g)?.length);
    const numbers = WORDMARK_PATH.match(/-?\d+/g)?.map(Number) ?? [];
    const x = numbers.filter((_, i) => i % 2 === 0);
    const y = numbers.filter((_, i) => i % 2 === 1);
    expect(Math.min(...x)).toBeGreaterThan(0);
    expect(Math.max(...x)).toBeLessThan(WORDMARK_WIDTH);
    expect(Math.max(...y)).toBeLessThan(20);
    expect(Math.min(...y)).toBeGreaterThan(-740);
    // The stylesheet gives it the same box, so it takes the room its type would.
    expect(graphiteCss).toContain(`width: ${WORDMARK_WIDTH / 1000}em;`);
  });

  it("stands before the name and over it with the sheet's room between them", () => {
    const gaps = [...graphiteCss.matchAll(/\.g-wordmark(?=[:\s])[^{]*\{[^}]*?gap: ([\d.]+)em/g)];
    // The capitals start this far down in the lettering's box, which is what the stylesheet spaces.
    const inside = 0.855 - 0.71;
    expect(gaps.map(([, gap]) => Number(gap))).toEqual([
      LOCKUP.before.gap,
      Number((LOCKUP.over.gap - inside).toFixed(3)),
    ]);
  });
});
