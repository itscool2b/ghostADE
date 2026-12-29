/**
 * The logo's outlines as points, and points as a path: what the ghost and its cap share when they
 * are moved (ghostPose.ts, ghostTwirl.ts, ghostCap.ts).
 */

/** A point, or a way to go: across, then down. */
export type Pair = readonly [number, number];

export const lerp = (from: number, to: number, k: number) => from + (to - from) * k;

/** A coordinate as it is written: a tenth of the logo's units is a hundredth of a pixel on screen. */
export const put = (value: number) => Math.round(value * 10) / 10;

/** Every coordinate pair of a path made of M, C, L and Z commands. */
export const pairs = (d: string): Pair[] => {
  const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  return Array.from({ length: numbers.length >> 1 }, (_, i) => [
    numbers[i * 2] as number,
    numbers[i * 2 + 1] as number,
  ]);
};

/** Points along curves that follow each other, so many for each: a start, then three a curve. */
export function walked(curves: readonly Pair[], steps: number): Pair[] {
  const walk: Pair[] = [];
  for (let from = 0; from + 3 < curves.length; from += 3) {
    const [a, b, c, d] = curves.slice(from, from + 4) as [Pair, Pair, Pair, Pair];
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      const [i, j, k, l] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      walk.push([
        i * a[0] + j * b[0] + k * c[0] + l * d[0],
        i * a[1] + j * b[1] + k * c[1] + l * d[1],
      ]);
    }
  }
  return walk;
}

/** Through the middle of every step, with its corner as the handle: smooth, whatever it bends to. */
export function rounded(points: readonly Pair[]): string {
  const halfway = (i: number): Pair => {
    const [a, b] = [points[i] as Pair, points[(i + 1) % points.length] as Pair];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  };
  const [sx, sy] = halfway(points.length - 1);
  let d = `M${put(sx)} ${put(sy)}`;
  for (let i = 0; i < points.length; i += 1) {
    const [px, py] = points[i] as Pair;
    const [hx, hy] = halfway(i);
    d += `Q${put(px)} ${put(py)} ${put(hx)} ${put(hy)}`;
  }
  return `${d}Z`;
}
