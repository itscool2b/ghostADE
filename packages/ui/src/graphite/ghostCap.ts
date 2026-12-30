/**
 * The ghost's cap while the ghost turns round, as a pure function. The logo shows it from one side,
 * and what the others look like follows from that one drawing. Its crown is round, so it is as wide
 * from every side and only leans the other way from behind. The opening over the strap is a patch on
 * the crown. The brim is a plate, bent down along its two edges, which comes round over the face and
 * goes away behind the head. All of it stays flat: two colours, and nothing shaded. Turned by nothing
 * it is the logo's own cap, point for point (ghostCap.test.ts).
 */
import { lerp, type Pair, pairs, put, rounded, walked } from "./ghostShape";
import { AXIS } from "./ghostTwirl";
import { LOGO_CAP_PATH, LOGO_UNDER_PATH } from "./logoPaths";

/** The cap at a moment, a path for each of its layers, from the furthest away to the nearest. */
export interface GhostCap {
  /** The brim's top while it is behind the head, in the cap's own colour. */
  readonly back: string;
  /** The brim's underside and the button, behind the ghost, in the darker one. */
  readonly under: string;
  /** The crown, its opening cut out, and the brim's top while it is in front. */
  readonly cap: string;
}

/** The middle of the crown, which it turns about, and which sways round the ghost's own axis. */
const HEAD = 782;
/** How far up a thing on the crown goes, for each unit it comes nearer: the cap is seen from below. */
const TILT = 0.164;

const [CAP, UNDER] = [pairs(LOGO_CAP_PATH), pairs(LOGO_UNDER_PATH)];

/** The same line in so many even steps. */
function evenly(line: readonly Pair[], steps: number): Pair[] {
  const far = [0];
  for (let i = 1; i < line.length; i += 1) {
    const [a, b] = [line[i - 1] as Pair, line[i] as Pair];
    far.push((far[i - 1] as number) + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const whole = far.at(-1) as number;
  let next = 1;
  return Array.from({ length: steps + 1 }, (_, step) => {
    const at = (step / steps) * whole;
    while (next < line.length - 1 && (far[next] as number) < at) next += 1;
    const [a, b] = [line[next - 1] as Pair, line[next] as Pair];
    const [from, to] = [far[next - 1] as number, far[next] as number];
    const k = Math.min(1, (at - from) / Math.max(1e-6, to - from));
    return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
  });
}
/** Curves that follow each other, as a line in so many even steps, its end included. */
const line = (curves: readonly Pair[], steps: number) =>
  evenly([...walked(curves, 24), curves.at(-1) as Pair], steps);

/**
 * The crown's edge from one end of the rim over the top to the other, and the rim back again. Where
 * the brim hides the crown's side in the logo, the side goes on as the rest of the crown does. Its
 * two corners are there twice, which keeps them sharp (`rounded`).
 */
const OVER = line(
  [...CAP.slice(21, 25), [470, 222], [478, 192.5], CAP[0] as Pair, ...CAP.slice(1, 13)],
  44,
);
const RIM = line(CAP.slice(12, 22), 24);
const CROWN: readonly Pair[] = [...OVER, ...RIM];
/** Where each point of the crown is once the cap has gone half round: the one across from it. */
const ACROSS: readonly Pair[] = (() => {
  const other = ([x, y]: Pair): Pair => [2 * HEAD - x, y];
  return [...[...OVER].reverse().map(other), ...[...RIM].reverse().map(other)];
})();

/** How far from its middle the crown goes at a height. */
const reach = (y: number) => 318 * Math.sqrt(Math.max(0, 1 - ((280 - y) / 253) ** 2));
/** The opening over the strap, on the crown: how far round it each of its points is, and how high. */
const OPENING = [...line(CAP.slice(37, 41), 10), ...line(CAP.slice(40, 47), 16)].map(
  ([x, y]): Pair => [Math.asin((x - HEAD) / reach(y)), y],
);
/** As much of a shape as is on the near side of `most` across. */
const until = (shape: readonly Pair[], most: number): Pair[] =>
  shape.flatMap((to, i) => {
    const from = shape[(i || shape.length) - 1] as Pair;
    const kept: Pair[] = [];
    if (from[0] > most !== to[0] > most)
      kept.push([most, lerp(from[1], to[1], (most - from[0]) / (to[0] - from[0]))]);
    if (to[0] <= most) kept.push(to);
    return kept;
  });

/** A point of the brim: how far it stands out from the middle, how far to its side, how high. */
type Plate = readonly [out: number, aside: number, high: number];
/** How many steps of the brim there are from the crown to its tip. */
const LONG = 14;
/** How far to its side the brim goes, so far out: rounded off toward its tip. */
const BRIM = { root: 252, tip: 493.6, half: 200 } as const;
const half = (out: number) => {
  const k = Math.max(0, Math.min(1, (out - BRIM.root) / (BRIM.tip - BRIM.root)));
  return BRIM.half * Math.sqrt(1 - k * k);
};
/** Each line of the brim begins inside the crown, where nothing of it is ever seen. */
const INSIDE = { out: 150, aside: 140, middle: 140, edge: 200 } as const;
/** An edge of the brim from the drawing: `side` is 1 for the near one, -1 for the far one. */
const edge = (curves: readonly Pair[], side: 1 | -1): Plate[] => [
  [INSIDE.out, INSIDE.aside, INSIDE.edge],
  ...line(curves, LONG).map(([x, y]): Plate => {
    const aside = half(HEAD - x);
    return [HEAD - x, aside, y + side * TILT * aside];
  }),
];
/** Its middle, from where it leaves the crown to its tip. */
const RIDGE: readonly Plate[] = [
  [INSIDE.out, 0, INSIDE.middle],
  ...line(CAP.slice(33, 37).reverse(), LONG).map(([x, y]): Plate => [HEAD - x, 0, y]),
];
/** Its near edge, from in front of the crown, where the logo has them in one, to the tip. */
const NEAR = edge([[530, 247], [507, 248], [484, 249.5], ...CAP.slice(24, 34)], 1);
/** Its far edge, from behind the head, where the rim is as low as it gets. */
const FAR = edge(
  [[530, 313], [492, 334], [440, 343.7], ...UNDER.slice(0, 4).reverse(), ...CAP.slice(31, 34)],
  -1,
);

/** The button on top, a little off the middle. */
const BUTTON = UNDER.slice(13);

/** So far round either way, the brim is beside the head, and what is under it behind the ghost. */
const BESIDE = 0.55;

/** One line and then another as a shape, their ends there twice, which keeps the corners sharp. */
const cornered = (...lines: readonly Pair[][]) =>
  lines.flatMap((line) => [line[0] as Pair, ...line, line.at(-1) as Pair]);

/** How much a shape covers, below nothing when it runs against the clock. */
const across = (shape: readonly Pair[]) =>
  shape.reduce((sum, [x, y], i) => {
    const [a, b] = shape[(i + 1) % shape.length] as Pair;
    return sum + x * b - a * y;
  }, 0);

/**
 * The cap turned by `turn` radians about the ghost's upright axis, as its eyes go: to the right
 * first. Every shape in a path runs the same way round, and the opening the other.
 */
export function turnedCap(turn: number): GhostCap {
  const [front, side] = [Math.cos(turn), Math.sin(turn)];
  const middle = AXIS + (HEAD - AXIS) * front;
  const over = (1 - front) / 2;
  const crown = CROWN.map(([x, y], i): Pair => {
    const [a, b] = ACROSS[i] as Pair;
    return [middle + lerp(x, a, over) - HEAD, lerp(y, b, over)];
  });
  let cap = rounded(crown);
  // As much of the opening as has not gone round the side, or has come back from there already.
  const round = Math.atan2(side, front);
  const near = Math.PI / 2;
  const shown = until(
    until(OPENING, near - round).map(([at, y]): Pair => [-at, y]),
    near + round,
  );
  const opening = shown.map(
    ([at, y]): Pair => [
      middle + reach(y) * Math.sin(round - at),
      y + TILT * reach(y) * (Math.cos(at) - Math.cos(round - at)),
    ],
  );
  // At the very side it is a sliver that shows its other face: nothing to see through yet.
  if (across(opening) < 0) cap += rounded(opening);

  let [back, under] = ["", ""];
  // Coming round over the face it hangs in a bow from one side of the crown to the other, a little
  // larger, as what is near is.
  const close = Math.max(0, side);
  const at = ([out, aside, high]: Plate, way: 1 | -1): Pair => {
    const far = Math.max(0, (out - BRIM.root) / (BRIM.tip - BRIM.root));
    const root = out === INSIDE.out ? high : aside > 0 ? 243 : lerp(high, 243, far);
    return [
      middle - out * front + way * aside * side * (1 + 0.25 * close),
      lerp(
        high - TILT * (way * aside * front + (1 - far) * out * side),
        root + 88 * far * far,
        close,
      ),
    ];
  };
  const ridge = RIDGE.map((point) => at(point, 1));
  for (const way of [1, -1] as const) {
    // Half round the far edge is the near one, and has its shape by then.
    const [own, other] = way > 0 ? [NEAR, FAR] : [FAR, NEAR];
    const rim = own.map((point, i) => {
      const that = other[i] as Plate;
      return at(
        [
          lerp(point[0], that[0], over),
          lerp(point[1], that[1], over),
          lerp(point[2], that[2], over),
        ],
        way,
      );
    });
    // Strip by strip its top is seen or its underside, and strips that go together are one shape.
    let run: number[] = [];
    let top = false;
    const end = () => {
      if (run.length > 1) {
        const [there, home] = [ridge, rim].map((line) => run.map((i) => line[i] as Pair));
        const strip = cornered(there as Pair[], (home as Pair[]).reverse());
        if (across(strip) < 0) strip.reverse();
        const d = rounded(strip);
        if (!top) under += d;
        else if (side < -BESIDE) back += d;
        else cap += d;
      }
      run = [];
    };
    for (let i = 0; i <= LONG; i += 1) {
      const strip = [ridge[i], ridge[i + 1], rim[i + 1], rim[i]] as Pair[];
      const seen = across(strip) * way < 0;
      if (run.length && seen !== top) end();
      if (!run.length) run = [i];
      top = seen;
      run.push(i + 1);
    }
    end();
  }
  return { back, under: under + button(middle), cap };
}

/** The button: two straight sides and a round top, always the same way round. */
function button(middle: number): string {
  const [from, up, ...rest] = BUTTON.map(([x, y]) => `${put(middle + x - HEAD)} ${put(y)}`) as [
    string,
    string,
    ...string[],
  ];
  return `M${from}L${up}C${rest.slice(0, 3).join(" ")}C${rest.slice(3, 6).join(" ")}L${rest[6]}Z`;
}
