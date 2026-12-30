/**
 * The logo, alive: the ghost's shape at a moment, as a pure function, so it can be drawn into HTML,
 * moved by the frame clock (Ghost.tsx) and tested without a window.
 *
 * It is the logo's flat parts, one on the other. The head keeps still under its cap and the feet are
 * cloth: a wave runs down the body and out along the hem, wider the further down it goes, and wind
 * blows the feet back. The curves are bent by a smooth field and their handles by that field's slope,
 * so every join stays as smooth as it is in the logo. Its eyes look about, shut to a line, and curve
 * when it is glad. It can turn round on the spot (ghostTwirl.ts), its cap with it (ghostCap.ts). With
 * nothing going on it is exactly the logo (ghostPose.test.ts).
 */
import { type GhostCap, turnedCap } from "./ghostCap";
import { type Pair, pairs, put } from "./ghostShape";
import { twirledEye, twirledOutline } from "./ghostTwirl";
import {
  LOGO_CAP_PATH,
  LOGO_EYE_PATHS,
  LOGO_OUTLINE_PATH,
  LOGO_SMALL_EYE_PATHS,
  LOGO_UNDER_PATH,
  type LogoPart,
} from "./logoPaths";

export type { Pair } from "./ghostShape";

export interface GhostPose {
  /** Its own clock, in seconds: where the waves in its hem have got to. */
  readonly time: number;
  /** How much the hem moves: 0 hangs still, 1 drifts, 2 and more is a stiff wind. */
  readonly ripple: number;
  /** How far its feet are blown, in the logo's own units, across and down. */
  readonly wind: Pair;
  /** Where it looks, across and down, each from -1 to 1. */
  readonly look: Pair;
  /** How far its eyes are shut, from 0 to 1. */
  readonly shut: number;
  /** How glad it is, from 0 to 1: its eyes curve up. Below 0 they curve down, asleep. */
  readonly glad: number;
  /** How far round it has turned about its upright axis, in radians: its eyes go to the right. */
  readonly turn: number;
  /** How far the turning has thrown its hem out, from 0 to 1. */
  readonly flare: number;
}

/** What the drawing turns and stretches about: the middle of its body, in the logo's units. */
export const GHOST_MIDDLE: Pair = [590, 520];

/** Hanging still, looking ahead: the logo. */
export const GHOST_REST: GhostPose = {
  time: 0,
  ripple: 0,
  wind: [0, 0],
  look: [0, 0],
  shut: 0,
  glad: 0,
  turn: 0,
  flare: 0,
};

/** How far the ghost's body leans, head to feet, in radians. */
const LEAN = (24.2 * Math.PI) / 180;
/** Down the body from the crown, and across it. */
const DOWN: Pair = [-Math.sin(LEAN), Math.cos(LEAN)];
const ACROSS: Pair = [Math.cos(LEAN), Math.sin(LEAN)];
/** The middle of its face, which the feet hang from. */
const FACE: Pair = [840, 360];

/** How far a full look moves the eyes, across and down. */
const LOOK: Pair = [44, 30];

/** A quarter and an eighth of a circle as cubic curves. */
const QUARTER = 0.5522847498;
const EIGHTH = 0.2652164898;

type Curve = readonly [Pair, Pair, Pair];

/** The outline as where it starts and the curves from there. */
const [START, CURVES] = (() => {
  const [start, ...rest] = pairs(LOGO_OUTLINE_PATH);
  const curves: Curve[] = [];
  for (let i = 0; i + 2 < rest.length; i += 3)
    curves.push([rest[i] as Pair, rest[i + 1] as Pair, rest[i + 2] as Pair]);
  return [start as Pair, curves];
})();

const smooth = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

/** How far the cloth has moved at a point of the logo. */
function moved([x, y]: Pair, { time, ripple, wind }: GhostPose): Pair {
  const dx = x - FACE[0];
  const dy = y - FACE[1];
  const down = dx * DOWN[0] + dy * DOWN[1];
  // Nothing moves where the cap sits, or it would come away from the head.
  const loose = smooth((down - 110) / 720);
  if (loose === 0) return [0, 0];
  const across = dx * ACROSS[0] + dy * ACROSS[1];
  const beat = time * 2.1;
  // The body sways and the sway runs down it; the hem lifts and falls and that runs along it.
  const sway = loose * ripple * 34 * Math.sin(beat - down / 300);
  const lift = loose * ripple * 26 * Math.sin(beat * 1.6 - across / 165 + 0.7);
  const blown = loose ** 1.4;
  return [
    ACROSS[0] * sway + DOWN[0] * lift + wind[0] * blown,
    ACROSS[1] * sway + DOWN[1] * lift + wind[1] * blown,
  ];
}

const write = ([x, y]: Pair) => `${put(x)} ${put(y)}`;

/** The outline with its feet where the pose has them. */
function outline(pose: GhostPose): string {
  if (pose.turn !== 0 || pose.flare !== 0)
    return twirledOutline(pose.turn, pose.flare, (point) => moved(point, pose));
  if (pose.ripple === 0 && pose.wind[0] === 0 && pose.wind[1] === 0) return LOGO_OUTLINE_PATH;
  const at = (point: Pair): Pair => {
    const [x, y] = moved(point, pose);
    return [point[0] + x, point[1] + y];
  };
  /** A handle keeps to its knot: it turns and stretches as the cloth does just there. */
  const held = (knot: Pair, handle: Pair, now: Pair): Pair => {
    const hx = handle[0] - knot[0];
    const hy = handle[1] - knot[1];
    const step = 0.02;
    const [ax, ay] = moved([knot[0] + hx * step, knot[1] + hy * step], pose);
    const [bx, by] = moved([knot[0] - hx * step, knot[1] - hy * step], pose);
    return [now[0] + hx + (ax - bx) / (2 * step), now[1] + hy + (ay - by) / (2 * step)];
  };
  let from = START;
  let fromNow = at(START);
  let d = `M${write(fromNow)}`;
  for (const [out, back, to] of CURVES) {
    const toNow = at(to);
    d += `C${write(held(from, out, fromNow))} ${write(held(to, back, toNow))} ${write(toNow)}`;
    from = to;
    fromNow = toNow;
  }
  return `${d}Z`;
}

/** An eye of the logo: its middle, half its width, and half the length of its straight sides. */
interface Eye {
  readonly middle: Pair;
  readonly wide: number;
  readonly half: number;
}

/** Reads an eye back from the logo's own path, so the two cannot disagree. */
const eyeOf = (d: string): Eye => {
  const points = pairs(d);
  const top = points[3] as Pair;
  const bottom = points[10] as Pair;
  const [x1, y1] = points[0] as Pair;
  const [x2, y2] = points[6] as Pair;
  const wide = Math.hypot(x2 - x1, y2 - y1) / 2;
  return {
    middle: [(top[0] + bottom[0]) / 2, (top[1] + bottom[1]) / 2],
    wide,
    half: Math.hypot(top[0] - bottom[0], top[1] - bottom[1]) / 2 - wide,
  };
};
const EYES = LOGO_EYE_PATHS.map(eyeOf);
const SMALL_EYES = LOGO_SMALL_EYE_PATHS.map(eyeOf);

/** Whether its eyes are the logo's: open, and looking ahead. */
const ahead = ({ look, shut, glad, turn }: GhostPose) =>
  look[0] === 0 && look[1] === 0 && shut === 0 && glad === 0 && turn === 0;

/**
 * The points of an open eye and of a glad one, up the eye and across it, in the same order: the
 * outside of the arch, one foot of it, the inside, the other foot.
 */
function open({ wide: r, half: h }: Eye): Pair[] {
  const k = QUARTER * r;
  const e = EIGHTH * r;
  const s = r * Math.SQRT1_2;
  const foot: Pair = [-h - r, 0];
  return [
    [h, -r],
    [h + k, -r],
    [h + r, -k],
    [h + r, 0],
    [h + r, k],
    [h + k, r],
    [h, r],
    [-h, r],
    [-h - e, r],
    [-h - s + e * Math.SQRT1_2, s + e * Math.SQRT1_2],
    [-h - s, s],
    [-h - s - e * Math.SQRT1_2, s - e * Math.SQRT1_2],
    [-h - r, e],
    foot,
    foot,
    foot,
    foot,
    foot,
    foot,
    foot,
    foot,
    foot,
    [-h - r, -e],
    [-h - s - e * Math.SQRT1_2, -s + e * Math.SQRT1_2],
    [-h - s, -s],
    [-h - s + e * Math.SQRT1_2, -s - e * Math.SQRT1_2],
    [-h - e, -r],
    [-h, -r],
  ];
}

function arch({ wide }: Eye): Pair[] {
  const line = wide * 0.5;
  const out = wide * 1.14 + line;
  const inside = wide * 1.14 - line;
  const middle = wide * 1.14;
  const q = QUARTER;
  const legs = -wide * 0.42;
  return [
    [0, -out],
    [q * out, -out],
    [out, -q * out],
    [out, 0],
    [out, q * out],
    [q * out, out],
    [0, out],
    [legs, out],
    [legs - q * line, out],
    [legs - line, middle + q * line],
    [legs - line, middle],
    [legs - line, middle - q * line],
    [legs - q * line, inside],
    [legs, inside],
    [0, inside],
    [q * inside, inside],
    [inside, q * inside],
    [inside, 0],
    [inside, -q * inside],
    [q * inside, -inside],
    [0, -inside],
    [legs, -inside],
    [legs - q * line, -inside],
    [legs - line, -middle + q * line],
    [legs - line, -middle],
    [legs - line, -middle - q * line],
    [legs - q * line, -out],
    [legs, -out],
  ];
}

/** Whether each point of those two lists is reached by a line (1) or by a curve (3 points). */
const STEPS = [3, 3, 1, 3, 3, 1, 3, 3, 1, 3, 3] as const;

function eye(shape: Eye, side: number, { look, shut, glad, turn }: GhostPose): string {
  const { wide, half } = shape;
  // Turned, it has gone round the side with the rest of its face, or is behind.
  const round =
    turn === 0
      ? { x: shape.middle[0], y: shape.middle[1], narrow: 1 }
      : twirledEye(shape.middle, turn);
  if (!round) return "";
  const middle: Pair = [round.x, round.y];
  // The eye on the far side of a look narrows a little, as on something round.
  const narrow = (1 - 0.1 * Math.max(0, look[0] * side)) * round.narrow;
  const up = 1 - 0.93 * Math.max(0, Math.min(1, shut));
  // Curved, they stand a little further apart, so the two arches never meet.
  const apart = Math.min(1, Math.abs(glad)) * wide * 0.32 * side;
  const cx = middle[0] + look[0] * LOOK[0] + apart;
  const cy = middle[1] + look[1] * LOOK[1];
  const at = ([along, across]: Pair) => write([cx + across * narrow, cy - along * up]);
  if (glad === 0) {
    const r = wide;
    const h = half;
    const k = QUARTER * r;
    return (
      `M${at([h, -r])}C${at([h + k, -r])} ${at([h + r, -k])} ${at([h + r, 0])}` +
      `C${at([h + r, k])} ${at([h + k, r])} ${at([h, r])}L${at([-h, r])}` +
      `C${at([-h - k, r])} ${at([-h - r, k])} ${at([-h - r, 0])}` +
      `C${at([-h - r, -k])} ${at([-h - k, -r])} ${at([-h, -r])}Z`
    );
  }
  const way = Math.sign(glad);
  const much = Math.min(1, Math.abs(glad));
  const from = open(shape);
  const to = arch(shape);
  const points = from.map(([along, across], i) => {
    const [a, b] = to[i] as Pair;
    return at([along + (a * way - along) * much, across + (b * way - across) * much]);
  });
  let next = 1;
  let d = `M${points[0]}`;
  for (const step of STEPS) {
    d += (step === 1 ? "L" : "C") + points.slice(next, next + step).join(" ");
    next += step;
  }
  return `${d}Z`;
}

/** The ghost at a moment, a path for each of its layers, from the furthest away to the nearest. */
export interface GhostParts extends GhostCap {
  readonly body: string;
  readonly eyes: string;
}
/** The layers in the order they are drawn, and what each is coloured as. */
export const GHOST_LAYERS = [
  ["back", "cap"],
  ["under", "under"],
  ["body", "body"],
  ["eyes", "eyes"],
  ["cap", "cap"],
] as const satisfies readonly (readonly [keyof GhostParts, LogoPart])[];

/** The logo's own cap, on a ghost that has not turned. */
const WORN: GhostCap = { back: "", under: LOGO_UNDER_PATH, cap: LOGO_CAP_PATH };

export function ghostParts(pose: GhostPose, small = false): GhostParts {
  const eyes = ahead(pose)
    ? small
      ? LOGO_SMALL_EYE_PATHS
      : LOGO_EYE_PATHS
    : (small ? SMALL_EYES : EYES).map((shape, i) => eye(shape, i ? 1 : -1, pose));
  const { back, under, cap } = pose.turn === 0 ? WORN : turnedCap(pose.turn);
  return { back, under, body: outline(pose), eyes: eyes.join(""), cap };
}
