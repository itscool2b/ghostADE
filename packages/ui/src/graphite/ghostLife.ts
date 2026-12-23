/**
 * How the ghost behaves, without a window: it hears where to look, how fast it is being carried and
 * what to be glad about, and answers with its pose (ghostPose.ts) and how it hangs in the air, a
 * moment at a time. Ghost.tsx draws it.
 *
 * It floats, its hem ripples, it glances about and blinks when it likes. Carried along, it leans
 * into the way it goes, its feet stream behind and the ripple quickens; set down, it gives a little
 * and settles. Everything goes through a spring or an easing, so nothing it does can jump.
 */
import type { GhostPose, Pair } from "./ghostPose";

/** `idle` floats and looks about, `wait` bobs a little quicker, `asleep` has its eyes shut. */
export type GhostMood = "idle" | "wait" | "asleep";

/** How it hangs in the air: in the logo's own units, degrees and shares of its size. */
export interface GhostStance {
  readonly x: number;
  readonly y: number;
  readonly lean: number;
  /** Its width, which goes through nothing to the other side as it turns round. */
  readonly wide: number;
  readonly tall: number;
}

export interface GhostMoment {
  readonly pose: GhostPose;
  readonly stance: GhostStance;
  /** Something quick is going on, so every frame counts; otherwise half of them will do. */
  readonly quick: boolean;
  /**
   * How many seconds nothing about it will change by itself: until the next blink or glance, for a
   * calm ghost that has settled. 0 for one that floats, which is never quite still.
   */
  readonly rest: number;
}

interface Spring {
  at: number;
  speed: number;
}

/** Moves a spring on. Stepped finely, so a long frame cannot make it fly apart. */
function spring(state: Spring, to: number, stiff: number, damp: number, passed: number): number {
  let left = passed;
  while (left > 0) {
    const dt = Math.min(left, 1 / 240);
    state.speed += ((to - state.at) * stiff - state.speed * damp) * dt;
    state.at += state.speed * dt;
    left -= dt;
  }
  return state.at;
}

/** A share of the way toward something, the same however long the frames are. */
const toward = (from: number, to: number, rate: number, passed: number) =>
  from + (to - from) * (1 - Math.exp(-rate * passed));

const within = (value: number) => Math.max(-1, Math.min(1, value));

/** What it glances at when nothing asks for its attention. */
const GLANCES: readonly Pair[] = [
  [0, 0],
  [-0.7, 0.2],
  [0, 0],
  [0.75, 0.15],
  [0.15, -0.35],
  [0, 0.1],
];

/** How long a blink and a cheer take, in seconds. */
const BLINK = 0.19;
const CHEER = 1.1;

export interface GhostLife {
  /** Looks there, across and down from -1 to 1, or about by itself again with null. */
  look(at: Pair | null): void;
  /** Carried at this speed, in its own widths a second, across and down. */
  carry(across: number, down: number): void;
  /** Faces right (1), as the logo does, or left (-1). It turns round like a sheet of paper. */
  face(way: 1 | -1): void;
  /** Set down: it gives, and springs back. */
  land(): void;
  /** Glad for a moment: a hop, a turn, and its eyes curve up. */
  cheer(): void;
  mood(mood: GhostMood): void;
  /** Whether it floats and ripples at all, or only looks and blinks. */
  calm(calm: boolean): void;
  /** Time went by with nothing drawn, while it was at rest. */
  skip(seconds: number): void;
  step(passed: number): GhostMoment;
}

export function ghostLife(seed = 1): GhostLife {
  let state = (seed * 2654435761) >>> 0 || 1;
  const chance = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  let clock = 0;
  /** The wave's own clock, which quickens in a wind. */
  let wave = chance() * 6;
  let mood: GhostMood = "idle";
  let calm = false;
  let wanted: Pair | null = null;
  let glance = GLANCES[0] as Pair;
  let nextGlance = 1.6 + chance() * 2;
  let nextBlink = 1.2 + chance() * 3;
  let blinkAt = Number.NEGATIVE_INFINITY;
  let cheerAt = Number.NEGATIVE_INFINITY;
  let way: 1 | -1 = 1;
  let speed: Pair = [0, 0];
  const eyes = { x: 0, y: 0 };
  let ripple = 0;
  let drowsy = 0;
  let glad = 0;
  const windX: Spring = { at: 0, speed: 0 };
  const windY: Spring = { at: 0, speed: 0 };
  const lean: Spring = { at: 0, speed: 0 };
  const give: Spring = { at: 0, speed: 0 };
  const turn: Spring = { at: 1, speed: 0 };

  return {
    look: (at) => {
      wanted = at && [within(at[0]), within(at[1])];
    },
    carry: (across, down) => {
      speed = [across, down];
    },
    face: (next) => {
      way = next;
    },
    land: () => {
      give.speed += 3.4;
    },
    cheer: () => {
      if (clock > cheerAt + CHEER) cheerAt = clock;
    },
    mood: (next) => {
      mood = next;
    },
    calm: (next) => {
      calm = next;
    },
    skip: (seconds) => {
      clock += seconds;
    },
    step: (passed) => {
      const dt = Math.max(0, Math.min(0.1, passed));
      clock += dt;
      const pace = Math.hypot(speed[0], speed[1]);
      /** From 0, hanging in the air, to 1, flat out. */
      const flat = Math.tanh(pace / 7);
      wave += dt * (1 + flat * 2.6 + (mood === "wait" ? 0.35 : 0)) * (mood === "asleep" ? 0.6 : 1);

      // Its eyes: what it is told to look at, the way it is going, or about.
      if (clock > nextGlance) {
        glance = GLANCES[Math.floor(chance() * GLANCES.length)] as Pair;
        nextGlance = clock + 1.8 + chance() * 3;
      }
      const ahead: Pair =
        pace > 0.6 ? [within(speed[0] / pace), within(speed[1] / pace)] : (wanted ?? glance);
      const rate = pace > 0.6 ? 16 : wanted ? 11 : 6;
      const was = { ...eyes };
      eyes.x = toward(eyes.x, mood === "asleep" ? 0 : ahead[0] * way, rate, dt);
      eyes.y = toward(eyes.y, mood === "asleep" ? 0 : ahead[1], rate, dt);
      const looking = Math.hypot(eyes.x - was.x, eyes.y - was.y);

      if (clock > nextBlink) {
        blinkAt = clock;
        // Now and then twice.
        nextBlink = clock + (chance() < 0.24 ? 0.3 : 2.4 + chance() * 3.6);
      }
      const lid = (clock - blinkAt) / BLINK;
      const blink = lid >= 0 && lid < 1 ? Math.sin(Math.PI * lid) ** 0.7 : 0;

      const cheer = (clock - cheerAt) / CHEER;
      const cheering = cheer >= 0 && cheer < 1;
      const hop = cheering ? Math.sin(Math.PI * within(cheer / 0.72)) ** 0.9 : 0;
      if (cheering && cheer > 0.7 && cheer - dt / CHEER <= 0.7) give.speed += 3.2;
      drowsy = toward(drowsy, mood === "asleep" ? 1 : 0, 3, dt);
      glad = toward(glad, cheering && cheer < 0.86 ? 1 : 0, 16, dt);

      ripple = toward(ripple, calm ? 0 : (mood === "asleep" ? 0.55 : 1) + flat * 1.1, 3.4, dt);
      // Its feet stream away from the way it goes, in its own frame when it faces left.
      const blown = 250 * flat;
      const wx = pace > 0.01 ? (-speed[0] / pace) * blown * way : 0;
      const wy = pace > 0.01 ? (-speed[1] / pace) * blown * 0.55 : 0;
      spring(windX, wx, 170, 17, dt);
      spring(windY, wy, 170, 17, dt);
      const into = calm ? 0 : 2 * Math.sin(clock * 0.8 + 0.6);
      spring(lean, into + within(speed[0] / 9) * 13 * way, 150, 17, dt);
      spring(give, 0, 330, 15, dt);
      spring(turn, way, 240, 24, dt);

      const float = calm ? 0 : Math.sin(clock * (mood === "wait" ? 2.5 : 1.35));
      const spin = cheering ? Math.cos(2 * Math.PI * smooth(within((cheer - 0.08) / 0.56))) : 1;
      const long = flat * 0.09;
      const squash = Math.max(-0.2, Math.min(0.24, give.at));
      // Falling asleep its eyes close to a line, which then curves down and stays; no blinks there.
      const shut = Math.max(blink * (1 - drowsy), Math.sin(Math.PI * drowsy)) * (1 - glad);
      const settled = (value: Spring, to: number, near: number) =>
        Math.abs(value.at - to) < near && Math.abs(value.speed) < near * 12;
      const quick =
        pace > 0.05 ||
        blink > 0 ||
        cheering ||
        looking > 0.0025 ||
        !settled(give, 0, 0.004) ||
        !settled(turn, way, 0.004) ||
        !settled(windX, wx, 2) ||
        Math.abs(glad) > 0.01;
      const still =
        calm &&
        !quick &&
        looking < 0.0004 &&
        ripple < 0.001 &&
        Math.abs(drowsy - (mood === "asleep" ? 1 : 0)) < 0.002 &&
        settled(lean, 0, 0.01);
      return {
        pose: {
          time: wave,
          ripple: tidy(ripple),
          wind: [tidy(windX.at), tidy(windY.at)],
          look: [tidy(eyes.x), tidy(eyes.y)],
          shut: tidy(shut),
          glad: tidy(glad - drowsy * (1 - glad)),
        },
        stance: {
          x: 0,
          y: tidy(float * 20 - hop * 190 + squash * 210),
          lean: tidy(lean.at * way),
          wide: tidy(turn.at * spin * (1 + squash * 0.8 + long)),
          tall: tidy(1 - squash - long * 0.5 + hop * 0.04),
        },
        quick,
        rest: still ? Math.max(0, Math.min(nextGlance, nextBlink) - clock) : 0,
      };
    },
  };
}

const smooth = (t: number) => t * t * (3 - 2 * t);
/** Rests on nothing instead of a hair beside it, so a ghost at rest is the logo again. */
const tidy = (value: number) => (Math.abs(value) < 0.0005 ? 0 : value);
