import { brush, clamp, ease, lerp, type Point, type Stroke, wander } from "../ink.ts";

/**
 * The logo, flown and inked by hand, in its own units. It is a sheet in space that bends as it
 * beats, banks and rolls; a few strokes of the brush draw it wherever it stands, over the air it
 * pushes behind it. A drawing is a pure function of its moment, so home/Wing.tsx can put one in the
 * HTML and go on from it, and scripts/product-images.mjs can draw the same one on the link card.
 */
const TURN = Math.PI * 2;
/** The middle of the wing, which it turns about, and how far a tip is from it. */
const MIDDLE = [522, 232] as const;
const SPAN = 521;
/** How far away it is seen from. */
const DISTANCE = 2500;

/** The logo's corners, from the nose round its right side to the tail. */
const NOSE: Point = [522, 40];
const TIP: Point = [1043, 331];
const HEEL: Point = [1043, 353];
const FOOT: Point = [984, 393];
const NOTCH: Point = [789, 306];
const POINT: Point = [676, 387];
const INNER: Point = [606, 338];
const TAIL: Point = [522, 399];
const EDGE = [NOSE, TIP, HEEL, FOOT, NOTCH, POINT, INNER, TAIL] as const;

/** The page the wing is drawn on: itself, and the air it throws off. */
export const BOUNDS = "-50 0 1144 740";
/** The moment that stands still: between two beats, the last one's air rolling up behind. */
export const STILL = 3.05;

/** One beat, and how many of them swell and settle together, in seconds. */
export const BEAT = 3.4;
const PHRASE = BEAT * 4;
/** How long a roll takes, and how long the lines it draws last after it. */
export const ROLL = 1.7;
export const TRAIL = 0.62;

/** A turn over its own nose, begun at a moment, to its right or its left. */
export interface Roll {
  at: number;
  way: 1 | -1;
}

export interface Flight {
  /** Where it looked at each moment, across and down, each from -1 to 1. */
  look?: (time: number) => Point;
  /** How far its eyes are shut, from 0 to 1. */
  shut?: number;
  rolls?: readonly Roll[];
  /** How it holds itself: degrees it banks to the right, and how hard it beats. */
  bank?: number;
  effort?: number;
  /** How much of it has been drawn. */
  drawn?: number;
  /** Which drawing of the hand's this is. */
  take?: number;
  /** How heavy the brush is: more than 1 for a wing that is shown small, which has no folds. */
  heft?: number;
  /** Whether its beats throw off air. A roll always does. */
  sheds?: boolean;
}

/** The shape of the wing at a moment. */
interface Pose {
  beat: (out: number) => number;
  lift: number;
  pitch: number;
  roll: number;
  bank: number;
  x: number;
  y: number;
  look: Point;
}

/** Leans away, goes over, and comes to rest a little past level. */
const over = (at: number) =>
  ease((at - 0.1) / 0.8) -
  0.05 * Math.sin(Math.PI * clamp(at / 0.3)) +
  0.03 * Math.sin(Math.PI * clamp((at - 0.72) / 0.28));

const ahead = (): Point => [0, 0];

function pose(time: number, { look = ahead, rolls = [], bank = 0, effort = 1 }: Flight): Pose {
  const [aside, down] = look(time);
  const beat = (TURN * time) / BEAT;
  const sway = (TURN * time) / 9.2;
  let roll = aside * 0.3 + 0.1 * Math.sin(sway);
  let hop = 0;
  for (const { at: start, way } of rolls) {
    const at = (time - start) / ROLL;
    if (at <= 0 || at >= 1) continue;
    roll += way * TURN * over(at);
    hop += Math.sin(Math.PI * at);
  }
  return {
    // The tips follow the body, and go down faster than they come up.
    beat: (out) => {
      const phase = beat - 1.25 * out;
      return Math.sin(phase + 0.4 * Math.sin(phase));
    },
    lift:
      235 * effort * (0.8 + 0.2 * Math.sin((TURN * time) / PHRASE + 0.6)) * (1 - 0.65 * clamp(hop)),
    pitch: 0.4 + 0.05 * Math.sin(beat + 1.2) + down * 0.12,
    roll,
    bank: ((bank + 3.2 * Math.sin(sway + 0.5) + aside * 6) * Math.PI) / 180,
    x: 16 * Math.sin(sway - 0.6),
    y: 15 * Math.sin(beat + 2.5) - 54 * hop,
    look: [aside, down],
  };
}

/** Where a point of the logo stands on the page. */
function place([x, y]: Point, at: Pose): Point {
  const out = x - MIDDLE[0];
  const along = y - MIDDLE[1];
  const far = Math.abs(out) / SPAN;
  const rise = at.lift * far ** 1.7 * at.beat(far + (along + 190) / 900);
  // A wing that bends does not grow.
  const span = out * (1 - 0.42 * (rise / SPAN) ** 2);
  const px = span * Math.cos(at.roll) + rise * Math.sin(at.roll);
  const pz = rise * Math.cos(at.roll) - span * Math.sin(at.roll);
  const near = DISTANCE / (DISTANCE - along * Math.sin(at.pitch) - pz * Math.cos(at.pitch));
  const sx = px * near;
  const sy = (along * Math.cos(at.pitch) - pz * Math.sin(at.pitch)) * near;
  return [
    MIDDLE[0] + sx * Math.cos(at.bank) - sy * Math.sin(at.bank) + at.x,
    MIDDLE[1] + sx * Math.sin(at.bank) + sy * Math.cos(at.bank) + at.y,
  ];
}

const mirror = ([x, y]: Point): Point => [2 * MIDDLE[0] - x, y];
/** The point `by` of the way from one to the other, or past it. */
const toward = (from: Point, to: Point, by: number): Point => [
  lerp(from[0], to[0], by),
  lerp(from[1], to[1], by),
];
const legs = (corners: readonly Point[], steps: number) =>
  corners.slice(1).flatMap((corner, i) => {
    const from = corners[i] as Point;
    return Array.from({ length: steps + (i ? 0 : 1) }, (_, k) =>
      toward(from, corner, (k + (i ? 1 : 0)) / steps),
    );
  });

const press = (at: number) => 0.25 + 0.75 * at ** 0.8;
const lift = (at: number) => 1 - 0.72 * at;
const flick = (at: number) => (1 - at) ** 0.9;

interface Mark extends Omit<Stroke, "seed" | "take" | "drawn"> {
  line: readonly Point[];
  /** When it is drawn, as the drawing goes from nothing (0) to done (1). */
  from: number;
  to: number;
}

/** Every stroke of one side. The other is its mirror, drawn by the same hand again. */
const MARKS: readonly Mark[] = [
  {
    // The leading edge: one loaded sweep from the nose that runs dry before the tip.
    line: legs([toward(NOSE, TIP, -0.008), toward(NOSE, TIP, 1.01)], 18),
    width: 21,
    weight: (at) => (0.42 + 0.58 * Math.min(1, at / 0.18)) * (1 - 0.72 * at ** 1.3),
    hairs: 7,
    dry: 0.4,
    stray: 1.3,
    from: 0,
    to: 0.5,
  },
  {
    line: legs([toward(HEEL, TIP, 0.6), HEEL, toward(HEEL, FOOT, 1.05)], 6),
    width: 7.5,
    weight: (at) => 0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, at * 1.05)) ** 0.8,
    stray: 0.8,
    steps: 12,
    from: 0.42,
    to: 0.56,
  },
  {
    line: legs([toward(FOOT, NOTCH, -0.015), toward(FOOT, NOTCH, 1.03)], 10),
    width: 8,
    weight: lift,
    hairs: 3,
    dry: 0.25,
    steps: 14,
    from: 0.52,
    to: 0.68,
  },
  {
    line: legs([NOTCH, toward(NOTCH, POINT, 1.05)], 7),
    width: 7.5,
    weight: press,
    steps: 10,
    from: 0.64,
    to: 0.76,
  },
  {
    line: legs([POINT, toward(POINT, INNER, 1.06)], 6),
    width: 7.5,
    weight: lift,
    steps: 8,
    from: 0.73,
    to: 0.82,
  },
  {
    line: legs([INNER, toward(INNER, TAIL, 1.03)], 6),
    width: 7.5,
    weight: press,
    steps: 9,
    from: 0.79,
    to: 0.9,
  },
  // Two folds, let go before they arrive.
  {
    line: legs(
      [
        [785, 300],
        [690, 205],
      ],
      8,
    ),
    width: 3.2,
    weight: flick,
    stray: 1.8,
    steps: 9,
    from: 0.72,
    to: 0.86,
  },
  {
    line: legs(
      [
        [603, 332],
        [574, 268],
      ],
      6,
    ),
    width: 3.2,
    weight: flick,
    stray: 1.5,
    steps: 7,
    from: 0.8,
    to: 0.92,
  },
];
const CREASE = legs([[522, 250], TAIL], 8);

/** The logo's right eye: its corners, and how far from each the hand begins to turn. */
const EYE: readonly (readonly [number, number, number])[] = [
  [535.5, 191.5, 3.6],
  [638, 164.3, 17],
  [617.6, 223.9, 5],
  [535.5, 223.9, 3.6],
];

const spot = ([x, y]: Point) => `${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`;
const shape = (points: readonly Point[]) => `M${points.map(spot).join("L")}Z`;

/** Sets the logo down on another page: its middle at a point, `wide` across, leaning to the right. */
export const setDown = ([x, y]: Point, wide: number, lean: number) =>
  `translate(${spot([x, y])}) rotate(${Math.round(lean * 10) / 10}) scale(${(wide / (2 * SPAN)).toFixed(4)}) translate(${-MIDDLE[0]} ${-MIDDLE[1]})`;

export interface Drawing {
  /** The air, behind the wing. */
  air: string;
  /** The wing itself, in the page's own black, which hides the air behind it. */
  body: string;
  ink: string;
  eyes: string;
}

/** The wing as the hand draws it at this moment, in seconds. */
export function draw(time: number, flight: Flight = {}): Drawing {
  const { drawn = 1, take = 0, heft = 1 } = flight;
  const now = pose(time, flight);
  const stand = (line: readonly Point[]) => line.map((point) => place(point, now));
  const half = legs(EDGE, 7);
  let ink = "";
  for (const side of [0, 1]) {
    for (const [index, { line, from, to, width, ...stroke }] of MARKS.entries()) {
      if (heft > 1 && stroke.weight === flick) continue;
      ink += brush(stand(side ? line.map(mirror) : line), {
        ...stroke,
        hairs: heft > 1 ? Math.min(3, stroke.hairs ?? 1) : stroke.hairs,
        width: width * heft,
        seed: 1 + index * 5 + side * 57,
        take,
        drawn: ease((drawn - from - side * 0.03) / (to - from)),
      });
    }
  }
  ink += brush(stand(CREASE), {
    width: 3 * heft,
    weight: (along) => 0.15 + 0.85 * along,
    seed: 90,
    take,
    stray: 1.5,
    steps: 9,
    drawn: ease((drawn - 0.82) / 0.16),
  });
  return {
    air: (flight.sheds === false ? "" : curls(time, flight, take)) + trails(time, flight, take),
    body: shape(stand([...half, ...half.slice(1, -1).reverse().map(mirror)])),
    ink,
    eyes: drawn < 0.86 ? "" : eye(1, now, flight) + eye(-1, now, flight),
  };
}

/** One eye, cut out with the same hand as the strokes. Shut, it is a line. */
function eye(side: 1 | -1, now: Pose, { shut = 0, drawn = 1, take = 0 }: Flight) {
  const open = Math.max(0.08, Math.min(1 - shut, ease((drawn - 0.86) / 0.14)));
  const corners = EYE.map(
    ([x, y], i): Point => [
      MIDDLE[0] +
        side * (x - MIDDLE[0]) +
        now.look[0] * 13 +
        1.5 * wander(take * 5 + side, i * 0.9),
      202 + (y - 202) * open + now.look[1] * 7 + 1.2 * wander(take * 5 + side + 40, i * 0.9),
    ],
  );
  const near = (from: Point, to: Point, by: number) =>
    spot(
      place(
        toward(from, to, Math.min(0.45, by / Math.hypot(to[0] - from[0], to[1] - from[1]))),
        now,
      ),
    );
  const d = corners.map((corner, i) => {
    const turn = EYE[i]?.[2] ?? 0;
    const before = corners[(i + 3) % 4] as Point;
    const after = corners[(i + 1) % 4] as Point;
    return `${near(corner, before, turn)}Q${spot(place(corner, now))} ${near(corner, after, turn)}`;
  });
  return `M${d.join("L")}Z`;
}

/** A line that leaves a wingtip and rolls itself up, at even steps. */
function curl([x, y]: Point, side: 1 | -1, size: number): Point[] {
  const points: Point[] = [[x, y]];
  let heading = TURN / 4 - 0.62;
  let px = 0;
  let py = 0;
  for (const [length, round] of [
    [210, 0.13],
    [230, 0.36],
    [150, 0.55],
    [90, 0.6],
  ] as const) {
    const steps = Math.round(length / 9);
    for (let i = 0; i < steps; i++) {
      heading += (round * TURN) / steps;
      px += (Math.cos(heading) * length * size) / steps;
      py += (Math.sin(heading) * length * size) / steps;
      points.push([x + side * px, y + py]);
    }
  }
  return points;
}

/** How long a curl lasts, in seconds. */
const CURL = 2.7;
/** The air has thinned away by here, which leaves what stands under the wing its room. */
const FLOOR = 850;
const thin = (line: readonly Point[]) => (along: number) => {
  const [, y] = line[Math.round(clamp(along) * (line.length - 1))] as Point;
  return clamp((FLOOR - y) / 190) ** 0.7;
};

/** The air each beat lets go of: it curls away from the tips, falls behind, and is gone. */
function curls(time: number, flight: Flight, take: number): string {
  let d = "";
  const beat = Math.floor(time / BEAT);
  for (let past = beat - 1; past <= beat; past++) {
    for (const side of [1, -1] as const) {
      const which = past * 2 + (side > 0 ? 0 : 1);
      const shed = (past + 0.6) * BEAT + (side > 0 ? 0 : 0.16) + 0.1 * wander(3, which);
      const age = time - shed;
      if (age <= 0 || age >= CURL) continue;
      // A roll takes the air with it.
      if (flight.rolls?.some(({ at }) => shed > at && shed < at + ROLL)) continue;
      const tip = place(side > 0 ? FOOT : mirror(FOOT), pose(shed, flight));
      const line = curl(
        [tip[0], tip[1] + 22 + 96 * age],
        side,
        1 + 0.24 * wander(5, which) * (flight.effort ?? 1),
      );
      const last = line.length - 1;
      const head = 1 - (1 - clamp(age / 1.15)) ** 2.2;
      const tail = ease((age - 0.75) / (CURL - 0.75));
      const part = line.slice(Math.floor(tail * last), Math.ceil(head * last) + 1);
      if (part.length < 4) continue;
      const left = thin(part);
      d += brush(part, {
        width: 9,
        weight: (along) =>
          left(along) *
          Math.sin(Math.PI * clamp(lerp(tail, head, along) * 0.9 + 0.07)) ** 0.8 *
          Math.min(1, along / 0.12, (1 - along) / 0.08),
        seed: 200 + which,
        take,
        stray: 0.9,
        steps: Math.min(44, part.length - 1),
      });
    }
  }
  return d;
}

/** The two lines the tips draw as it goes over: its own path, falling behind it. */
function trails(time: number, flight: Flight, take: number): string {
  let d = "";
  for (const { at: start } of flight.rolls ?? []) {
    if (time <= start || time >= start + ROLL + TRAIL) continue;
    const speed = (then: number) =>
      clamp((over((then - start) / ROLL + 0.02) - over((then - start) / ROLL - 0.02)) / 0.05);
    for (const side of [1, -1] as const) {
      const line = Array.from({ length: 27 }, (_, i): Point => {
        const age = (i / 26) * TRAIL;
        const [x, y] = place(side > 0 ? HEEL : mirror(HEEL), pose(time - age, flight));
        return [x, y + 14 + 560 * age];
      });
      const left = thin(line);
      d += brush(line, {
        width: 11 * (flight.heft ?? 1),
        weight: (along) =>
          left(along) *
          speed(time - along * TRAIL) *
          Math.min(1, along / 0.05) *
          (1 - along) ** 1.1,
        seed: 300 + side,
        take,
        stray: 1,
        steps: 26,
      });
    }
  }
  return d;
}
