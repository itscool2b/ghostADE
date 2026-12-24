import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import graphiteCss from "./graphite.css?raw";
import {
  APP_ICON,
  LOCKUP,
  LOGO_COLOR,
  LOGO_EYE_PATHS,
  LOGO_OUTLINE_PATH,
  LOGO_PATH,
  LOGO_SMALL_EYE_PATHS,
  LOGO_SMALL_MAX,
  LOGO_SMALL_PATH,
  LOGO_TILE,
  LOGO_VIEWBOX,
  logoSvg,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "./logoPaths";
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
    ["full", LOGO_PATH],
    ["small", LOGO_SMALL_PATH],
  ])("%s path is one even-odd shape of closed subpaths inside its view box", (_, d) => {
    expect(d).toMatch(/^M[\d.]/);
    // Only commands the iPhone app's generator and the favicons' rasteriser read.
    expect(d).toMatch(/^[MCLZ\d. -]+$/);
    // The outline plus its holes, the two eyes.
    const subpaths = d.match(/M/g)?.length ?? 0;
    expect(subpaths).toBeGreaterThanOrEqual(3);
    expect(d.match(/Z/g)?.length).toBe(subpaths);
    // The drawing fills its box to a unit or two. (Its curves' handles reach a little outside.)
    const [w, h] = LOGO_VIEWBOX;
    const { left, right, top, bottom } = extent(d);
    for (const [edge, wall] of [
      [left, 0],
      [top, 0],
      [right, w],
      [bottom, h],
    ] as const)
      expect(Math.abs(edge - wall)).toBeLessThan(2);
  });

  it.each([
    ["full", LOGO_EYE_PATHS],
    ["small", LOGO_SMALL_EYE_PATHS],
  ])("%s eyes stand apart, well inside the ghost", (_, eyes) => {
    const [left, right] = eyes.map(extent);
    const body = extent(LOGO_OUTLINE_PATH);
    if (!left || !right) throw new Error("the ghost has two eyes");
    // They lean the same way and are one size.
    expect(right.right - right.left).toBeCloseTo(left.right - left.left, 0);
    expect(right.top).toBeCloseTo(left.top, 0);
    expect(left.left).toBeGreaterThan(body.left + 300);
    expect(right.right).toBeLessThan(body.right - 100);
  });

  it("is one ghost everywhere: the file for the brand, the token and the icon's blue", () => {
    const file = readFileSync(
      fileURLToPath(new URL("../../../../docs/design/brand/ghost.svg", import.meta.url)),
      "utf8",
    );
    expect(file).toContain(LOGO_PATH);
    expect(file).toContain(LOGO_COLOR);
    // One declaration: no theme and neither appearance recolours the ghost.
    expect(tokensCss.match(/--g-ghost:\s*([^;]+);/g)).toEqual([`--g-ghost: ${LOGO_COLOR};`]);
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

  it("writes a standalone icon SVG, the blue ghost on the sheet's near black tile", () => {
    const svg = logoSvg({ size: 512 });
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="512" height="512"/);
    expect(svg).toContain(`<rect width="512" height="512" rx="115" fill="${LOGO_TILE}"/>`);
    expect(svg).toContain(`fill="${LOGO_COLOR}" fill-rule="evenodd"`);
    expect(svg).toContain(LOGO_PATH);
  });

  it("uses the small variant for tiny icons and can drop the tile", () => {
    const bare = logoSvg({ size: LOGO_SMALL_MAX, padding: 0, background: null, color: "#000000" });
    expect(bare).not.toContain("<rect");
    expect(bare).toContain('fill="#000000"');
    expect(bare).toContain(LOGO_SMALL_PATH);
  });

  it("stands in the middle inside the padding, and on a tile as low as on the sheet's", () => {
    for (const [background, low] of [
      [null, 0],
      [LOGO_TILE, APP_ICON.low * 1000],
    ] as const) {
      const svg = logoSvg({ size: 1000, padding: 0.1, background });
      const match = svg.match(/translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)/);
      expect(match).not.toBeNull();
      const [, tx, ty, s] = match ?? [];
      const [w, h] = LOGO_VIEWBOX;
      const scale = Number(s);
      expect(scale * Math.max(w, h)).toBeCloseTo(800, 0);
      expect(Number(tx) + (w * scale) / 2).toBeCloseTo(500, 1);
      expect(Number(ty) + (h * scale) / 2 - low).toBeCloseTo(500, 1);
    }
  });
});
