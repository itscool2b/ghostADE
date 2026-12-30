/**
 * The ghost turning round on the spot, as a pure function: its body is a sheet, so spun about its
 * upright axis its hem flares and lifts, the folds between its feet run round it, it sways from one
 * side of the axis to the other as something that leans does, and its eyes go round the side and
 * come back. Its head is round and keeps its shape, for its cap sits on it and turns with it
 * (ghostCap.ts). It stays one flat shape in one colour all the way. Turned by nothing it is the logo
 * (ghostTwirl.test.ts).
 */
import { lerp, type Pair, pairs, rounded, walked } from "./ghostShape";
import { LOGO_OUTLINE_PATH } from "./logoPaths";

/** Where the upright axis stands: the middle of the drawing's body. */
export const AXIS = 620;
/** How far down the cap comes on either side. Above that nothing flares. */
const RIM = { left: 290.9, right: 268.9 } as const;
/** The hem's corners: where a flank ends and the feet begin. */
const CORNER = { left: 836.6, right: 760 } as const;
/** How finely each of the outline's curves is walked. */
const STEPS = 18;
/** The feet and those behind them that a still ghost hides: six folds all the way round. */
const FOLDS = 6;
/** Where the feet stand in those, in radians of a fold. */
const FOOT = -0.91;

/** A place on the outline: on a flank, `at` is how far down it (0 to 1); on the hem, its angle. */
interface Knot {
  readonly x: number;
  readonly y: number;
  readonly side: -1 | 0 | 1;
  readonly at: number;
}

/**
 * The outline from the top of the head: down the left side, round the feet, and up the right side.
 * Where it comes out from under the cap and goes in again it has a corner, and those two points are
 * there twice, which keeps them sharp (`rounded`).
 */
const WALK: readonly Pair[] = (() => {
  // The path begins at the first of the two; its last curve leads there.
  const [, ...points] = pairs(LOGO_OUTLINE_PATH);
  return walked([...points.slice(-4), ...points.slice(0, -3)], STEPS).flatMap((point, i) =>
    i === STEPS || i === 12 * STEPS ? [point, point] : [point],
  );
})();

/** Three curves down the left side, seven round the feet; the next turns up into the right side. */
const HEM_FROM = 3 * STEPS + 1;
const HEM_TO = WALK.findIndex(([, y], i) => i > 10 * STEPS && y < CORNER.right);

const KNOTS: readonly Knot[] = (() => {
  let along = 0;
  const lengths = WALK.map((point, i) => {
    if (i <= HEM_FROM || i > HEM_TO) return along;
    const before = WALK[i - 1] as Pair;
    along += Math.hypot(point[0] - before[0], point[1] - before[1]);
    return along;
  });
  return WALK.map(([x, y], i) => {
    if (i >= HEM_FROM && i <= HEM_TO)
      return { x, y, side: 0, at: (((lengths[i] as number) / along) * 2 - 1) * (Math.PI / 2) };
    const side = i < HEM_FROM ? -1 : 1;
    const [rim, corner] = side < 0 ? [RIM.left, CORNER.left] : [RIM.right, CORNER.right];
    return { x, y, side, at: Math.min(1, Math.max(0, (y - rim) / (corner - rim))) };
  });
})();

/** How many times the corners are rounded, and how much each knot takes part: those near one. */
const ROUND = 18;
const CORNERS: readonly number[] = KNOTS.map(({ side, at }) => {
  const near = side === 0 ? 1 - (Math.PI / 2 - Math.abs(at)) / 0.5 : 1 - (1 - at) / 0.16;
  return Math.max(0, Math.min(1, near)) * 0.9;
});

/** The body's middle and half its width at a height, read back from the two flanks. */
const LEVELS = 44;
const BODY: readonly Pair[] = (() => {
  const flank = (side: -1 | 1) =>
    KNOTS.filter((knot) => knot.side === side || (knot.side === 0 && side > 0 && knot.x > 900))
      .map(({ x, y }): Pair => [y, x])
      .sort((a, b) => a[0] - b[0]);
  const [left, right] = [flank(-1), flank(1)];
  const at = (line: readonly Pair[], y: number) => {
    const next = line.findIndex(([height]) => height >= y);
    if (next <= 0) return (line[next < 0 ? line.length - 1 : 0] as Pair)[1];
    const [a, b] = [line[next - 1] as Pair, line[next] as Pair];
    return lerp(a[1], b[1], (y - a[0]) / Math.max(1e-6, b[0] - a[0]));
  };
  return Array.from({ length: LEVELS + 1 }, (_, i) => {
    const y = (i / LEVELS) * CORNER.left;
    const [l, r] = [at(left, y), at(right, y)];
    return [(l + r) / 2, (r - l) / 2];
  });
})();
const body = (y: number): Pair => {
  const level = Math.min(1, Math.max(0, y / CORNER.left)) * LEVELS;
  const low = Math.min(LEVELS - 1, Math.floor(level));
  const [a, b] = [BODY[low] as Pair, BODY[low + 1] as Pair];
  return [lerp(a[0], b[0], level - low), lerp(a[1], b[1], level - low)];
};

/** The middle of the body, read below the crown, where its two sides still have one between them. */
const core = (y: number) => body(Math.max(y, 170))[0];
/** Where the body's middle is at a height, once it is turned: a leaning thing sways as it spins. */
const middle = (y: number, turn: number) => AXIS + (core(y) - AXIS) * Math.cos(turn);

/**
 * The outline turned by `turn` radians, with its hem out by `flare`, from 0 (as it hangs) to 1 (at
 * full spin). `also` moves each point of the logo a little first: the ripple that runs through it.
 */
export function twirledOutline(turn: number, flare: number, also: (point: Pair) => Pair): string {
  const round = Math.cos(turn);
  const points = KNOTS.map((knot): Pair => {
    const [dx, dy] = also([knot.x, knot.y]);
    // As it hangs, swayed over to where the turn has got to.
    const hung = knot.x + dx + middle(knot.y, turn) - core(knot.y);
    const down = knot.y + dy;
    if (flare === 0 || (knot.side !== 0 && knot.at === 0)) return [hung, down];
    const foot = 800;
    const tilt = 44 * round;
    let x: number;
    let y: number;
    if (knot.side === 0) {
      const front = Math.cos(knot.at);
      x = middle(CORNER.left, turn) + 1.24 * body(CORNER.left)[1] * Math.sin(knot.at);
      y =
        foot -
        tilt * Math.sin(knot.at) +
        64 * front +
        60 * Math.max(0, front) ** 0.8 * Math.cos(FOLDS * (knot.at - turn) + FOOT);
    } else {
      const { at, side } = knot;
      const rim = side < 0 ? RIM.left : RIM.right;
      const level = lerp(rim, CORNER.left, at);
      const wide = 1 - 0.06 * Math.sin(Math.PI * at) + 0.24 * at ** 3;
      x = middle(level, turn) + side * wide * body(level)[1];
      y = lerp(rim, foot - tilt * side, at);
    }
    return [lerp(hung, x, flare), lerp(down, y, flare)];
  });
  // The corners of the hem are as round as the logo's feet, the more so the further out it is.
  for (let pass = 0; pass < ROUND && flare > 0; pass += 1) {
    const before = points.slice();
    for (let i = 0; i < points.length; i += 1) {
      const pull = (CORNERS[i] as number) * flare;
      if (pull === 0) continue;
      const [a, b, c] = [
        before[(i || points.length) - 1] as Pair,
        before[i] as Pair,
        before[(i + 1) % points.length] as Pair,
      ];
      points[i] = [lerp(b[0], (a[0] + c[0]) / 2, pull), lerp(b[1], (a[1] + c[1]) / 2, pull)];
    }
  }
  return rounded(points);
}

/** Where an eye has gone to, and how much of its width is left, or null while it is behind. */
export function twirledEye(
  [x, y]: Pair,
  turn: number,
): { readonly x: number; readonly y: number; readonly narrow: number } | null {
  const [at, wide] = body(y);
  // It goes round a little inside the body's edge, so it never cuts through that.
  const reach = wide * 0.82;
  const own = Math.asin(Math.max(-1, Math.min(1, (x - at) / reach)));
  const front = Math.cos(own + turn);
  if (front <= 0.1) return null;
  return {
    x: middle(y, turn) + reach * Math.sin(own + turn),
    y,
    narrow: Math.min(1.15, front / Math.cos(own)),
  };
}
