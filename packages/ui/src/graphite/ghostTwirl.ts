/**
 * The ghost turning round on the spot, as a pure function: its body is a sheet, so spun about its
 * upright axis its hem flares and lifts, the folds between its feet run round it, it sways from one
 * side of the axis to the other as something that leans does, and its eyes go round the side and
 * come back. It stays one flat shape in one colour all the way. Turned by nothing it is the logo
 * (ghostTwirl.test.ts).
 */
import { LOGO_OUTLINE_PATH } from "./logoPaths";

type Pair = readonly [number, number];

/** Where the upright axis stands: the middle of the drawing's body. */
const AXIS = 560;
/** The hem's corners: where a flank ends and the feet begin. */
const CORNER = { left: 856, right: 880 } as const;
/** How finely each of the outline's nine curves is walked. */
const STEPS = 22;
/** The feet and those behind them that a still ghost hides: six folds all the way round. */
const FOLDS = 6;
/** Where the middle foot stands, in radians of a fold. */
const FOOT = 0.31;

const lerp = (from: number, to: number, k: number) => from + (to - from) * k;

/** A place on the outline: on a flank, `at` is how far down it (0 to 1); on the hem, its angle. */
interface Knot {
  readonly x: number;
  readonly y: number;
  readonly side: -1 | 0 | 1;
  readonly at: number;
}

const WALK: readonly Pair[] = (() => {
  const numbers = (LOGO_OUTLINE_PATH.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const point = (i: number): Pair => [numbers[i * 2] as number, numbers[i * 2 + 1] as number];
  const walk: Pair[] = [];
  for (let from = 0; from + 3 < numbers.length / 2; from += 3) {
    const [a, b, c, d] = [point(from), point(from + 1), point(from + 2), point(from + 3)];
    for (let step = 0; step < STEPS; step += 1) {
      const t = step / STEPS;
      const [i, j, k, l] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      walk.push([
        i * a[0] + j * b[0] + k * c[0] + l * d[0],
        i * a[1] + j * b[1] + k * c[1] + l * d[1],
      ]);
    }
  }
  return walk;
})();

/** The outline's curves, in order: the left flank, five round the feet, then up the right side. */
const HEM_FROM = STEPS;
const HEM_TO = (() => {
  // The right foot's outside turns up into the flank where it first passes the corner's height.
  for (let i = 6 * STEPS; i < WALK.length; i += 1)
    if ((WALK[i] as Pair)[0] > 880 && (WALK[i] as Pair)[1] < CORNER.right) return i;
  return 6 * STEPS;
})();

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
    const side = i < HEM_FROM || i >= 8 * STEPS ? -1 : 1;
    return {
      x,
      y,
      side,
      at: Math.min(1, Math.max(0, y / (side < 0 ? CORNER.left : CORNER.right))),
    };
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
    KNOTS.filter((knot) => knot.side === side || knot.side === 0)
      .filter(({ x, side: own }) => own !== 0 || (side < 0 ? x < 60 : x > 860))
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
const core = (y: number) => body(Math.max(y, 130))[0];
/** Where the body's middle is at a height, once it is turned: a leaning thing sways as it spins. */
const middle = (y: number, turn: number) => AXIS + (core(y) - AXIS) * Math.cos(turn);

const put = (value: number) => Math.round(value * 10) / 10;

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
    if (flare === 0) return [hung, down];
    const rim = 838;
    const tilt = 46 * round;
    const wide = (at: number) =>
      (body(at * CORNER.left)[1] || 0) * (1 - 0.06 * Math.sin(Math.PI * at) + 0.36 * at ** 3);
    let x: number;
    let y: number;
    if (knot.side === 0) {
      const front = Math.cos(knot.at);
      x = middle(CORNER.left, turn) + wide(1) * Math.sin(knot.at);
      y =
        rim -
        tilt * Math.sin(knot.at) +
        64 * front +
        56 * Math.sqrt(Math.max(0, front)) * Math.cos(FOLDS * (knot.at - turn) + FOOT);
    } else {
      x = middle(knot.at * CORNER.left, turn) + knot.side * wide(knot.at);
      y = knot.at * (rim - tilt * knot.side);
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
  // Through the middle of every step, with its corner as the handle: smooth, whatever it bends to.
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

/** Where an eye has gone to, and how much of its width is left, or null while it is behind. */
export function twirledEye(
  [x, y]: Pair,
  turn: number,
): { readonly x: number; readonly y: number; readonly narrow: number } | null {
  const [at, wide] = body(y);
  // It goes round a little inside the body's edge, so it never cuts through that.
  const reach = wide * 0.84;
  const own = Math.asin(Math.max(-1, Math.min(1, (x - at) / reach)));
  const front = Math.cos(own + turn);
  if (front <= 0.06) return null;
  return {
    x: middle(y, turn) + reach * Math.sin(own + turn),
    y,
    narrow: Math.min(1.15, front / Math.cos(own)),
  };
}
