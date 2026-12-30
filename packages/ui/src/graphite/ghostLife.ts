/**
 * How the ghost behaves, without a window: it hears where to look, how fast it is being carried and
 * what to be glad about, and answers with its pose (ghostPose.ts) and how it hangs in the air, a
 * moment at a time. Ghost.tsx draws it.
 *
 * It floats, its hem ripples, it glances about and blinks when it likes. Carried along, it leans
 * into the way it goes, its feet stream behind and the ripple quickens; set down, it gives a little
 * and settles. It has a trick, too: it twirls, and at the end of a twirl it can pop out of the air
 * or into it, with a ribbon round it and a burst of stars (ghostMagic.ts). Everything goes through a
 * spring or an easing, so nothing it does can jump.
 */
import { type GhostMagic, ribbonAt, type Spark, sparksAt } from "./ghostMagic";
import { GHOST_MIDDLE, type GhostPose, type Pair } from "./ghostPose";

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
  /** The ribbon and the stars about it, while there are any. */
  readonly magic: GhostMagic | null;
  /** It has popped out of the air: there is nothing of it to draw. */
  readonly gone: boolean;
  /** Something quick is going on, so every frame counts; otherwise half of them will do. */
  readonly quick: boolean;
  /** It is in the middle of something, a trick, a flight or a blink, and does not only look about. */
  readonly busy: boolean;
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

/** How long its three tricks take, in seconds. */
export const GHOST_TRICKS = { twirl: 1.5, vanish: 0.78, appear: 1.15 } as const;
export type GhostTrick = keyof typeof GHOST_TRICKS;
const ROUND = 2 * Math.PI;
/** How fast it turns, in radians a second, when its hem is all the way out. */
const SPUN = 12;

export interface GhostLife {
  /** Looks there, across and down from -1 to 1, or about by itself again with null. */
  look(at: Pair | null): void;
  /** Carried at this speed, in its own widths a second, across and down. */
  carry(across: number, down: number): void;
  /**
   * Faces right (1), as the logo does, or left (-1). It turns round like a sheet of paper; with
   * `now` it already stands so, for a place where nobody saw it come.
   */
  face(way: 1 | -1, now?: boolean): void;
  /** Set down: it gives, and springs back. */
  land(): void;
  /** Glad for a moment: a hop, a turn, and its eyes curve up. */
  cheer(): void;
  /** Spins round twice in a ribbon of its own and comes to rest where it was. */
  twirl(): void;
  /** Twirls away into nothing, in a burst of stars. At once, without any of that, with `now`. */
  vanish(now?: boolean): void;
  /** Pops out of nothing in a burst of stars, still turning, and settles. */
  appear(now?: boolean): void;
  /** Whatever trick it is in the middle of is over at once, as if seen to its end: did it have one? */
  settle(): boolean;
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
  let trick: { readonly name: GhostTrick; readonly from: number } | null = null;
  /** Out of the air altogether, until it appears again. */
  let gone = false;
  let sparks: Spark[] = [];
  /** How far round the trick has turned it, and how far out that has thrown its hem. */
  let round = 0;
  let flare = 0;
  let way: 1 | -1 = 1;
  let speed: Pair = [0, 0];
  const eyes = { x: 0, y: 0 };
  let ripple = 0;
  let drowsy = 0;
  let glad = 0;
  /** It stays pleased with a trick for a moment after it. */
  let gladUntil = Number.NEGATIVE_INFINITY;
  const windX: Spring = { at: 0, speed: 0 };
  const windY: Spring = { at: 0, speed: 0 };
  const lean: Spring = { at: 0, speed: 0 };
  const give: Spring = { at: 0, speed: 0 };
  const turn: Spring = { at: 1, speed: 0 };

  /** Throws stars and dots out all round a point of the ghost, from `wide` away from it. */
  const burst = (from: Pair, many: number, hard: number, late: number, wide: number) => {
    const lean = chance() * ROUND;
    for (let i = 0; i < many; i += 1) {
      const angle = lean + ((i + chance() * 0.6) / many) * ROUND;
      const speed = hard * (0.62 + chance() * 0.6);
      const dot = i % 3 === 2;
      sparks.push({
        born: clock + late + chance() * 0.05,
        lives: 0.5 + chance() * 0.45,
        from: [from[0] + Math.sin(angle) * wide, from[1] - Math.cos(angle) * wide],
        speed: [Math.sin(angle) * speed, -Math.cos(angle) * speed - hard * 0.12],
        size: (dot ? 34 : 128) * (0.65 + chance() * 0.65),
        spin: (chance() - 0.5) * 5,
        dot,
        pale: i % 2 === 0,
      });
    }
  };
  /** Throws one off the hem on the side that is coming round. */
  const shed = (after: number, side: 1 | -1) =>
    sparks.push({
      born: clock + after,
      lives: 0.55 + chance() * 0.35,
      from: [570 + side * (400 + chance() * 90), 440 + chance() * 420],
      speed: [side * (900 + chance() * 1100), -(200 + chance() * 1500)],
      size: 104 * (0.6 + chance() * 0.7),
      spin: side * (2 + chance() * 3),
      dot: false,
      pale: sparks.length % 2 === 0,
    });
  /** The ribbon while a trick turns it, and every star that is still about. */
  const magicAt = (): GhostMagic | null => {
    const [pale, deep] = sparksAt(sparks, clock);
    let [front, behind] = ["", ""];
    if (trick) {
      const k = (clock - trick.from) / GHOST_TRICKS[trick.name];
      // It comes out of the wind-up, runs as long as the turn is quick, and is drawn in after.
      const much =
        trick.name === "appear" ? hump(k, 0.06, 0.2, 0.44, 0.86) : hump(k, 0.14, 0.4, 0.6, 0.94);
      [front, behind] = ribbonAt(round + 0.9, 3.9 * much, 62 * much);
    }
    if (!pale && !deep && !front && !behind) return null;
    return { behind: behind + deep, stars: pale, before: front };
  };
  const start = (name: GhostTrick) => {
    trick = { name, from: clock };
    round = 0;
  };

  return {
    look: (at) => {
      wanted = at && [within(at[0]), within(at[1])];
    },
    carry: (across, down) => {
      speed = [across, down];
    },
    face: (next, now = false) => {
      way = next;
      if (now) {
        turn.at = next;
        turn.speed = 0;
      }
    },
    land: () => {
      give.speed += 3.4;
    },
    cheer: () => {
      if (clock > cheerAt + CHEER && !trick && !gone) cheerAt = clock;
    },
    twirl: () => {
      if (trick || gone) return;
      start("twirl");
      for (let i = 0; i < 9; i += 1) shed(0.4 + i * 0.08, i % 2 ? -1 : 1);
    },
    vanish: (now = false) => {
      if (gone) return;
      if (now) {
        trick = null;
        gone = true;
        return;
      }
      if (trick?.name === "vanish") return;
      start("vanish");
      burst(VANISHED, 11, 2100, GHOST_TRICKS.vanish - 0.05, 90);
    },
    appear: (now = false) => {
      if (now) {
        trick = null;
        gone = false;
        return;
      }
      gone = false;
      cheerAt = Number.NEGATIVE_INFINITY;
      start("appear");
      // A glint first, where it is about to be.
      sparks.push({
        born: clock,
        lives: 0.4,
        from: MIDDLE,
        speed: [0, -200],
        size: 330,
        spin: 3.4,
        dot: false,
        pale: false,
      });
      burst(MIDDLE, 12, 2000, 0.17, 330);
    },
    settle: () => {
      if (!trick) return false;
      if (trick.name === "vanish") gone = true;
      trick = null;
      round = 0;
      flare = 0;
      sparks = [];
      return true;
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

      // Its tricks: how far round it is, how big it is meanwhile, and how high.
      const before = round;
      const cheer = (clock - cheerAt) / CHEER;
      const cheering = cheer >= 0 && cheer < 1;
      let [wide, tall, high] = [1, 1, 0];
      if (trick) {
        const k = Math.min(1, (clock - trick.from) / GHOST_TRICKS[trick.name]);
        const was = (k * GHOST_TRICKS[trick.name] - dt) / GHOST_TRICKS[trick.name];
        ({ round, wide, tall, high } = TRICKS[trick.name](k));
        if (trick.name !== "vanish" && was <= SET && k > SET) give.speed += 2.6;
        if (k === 1) {
          gone = trick.name === "vanish";
          trick = null;
          round = 0;
        }
      } else round = cheering ? ROUND * smooth(within(Math.max(0, (cheer - 0.08) / 0.6))) : 0;
      if (round >= ROUND && !trick) round = 0;
      // Its hem is thrown out as fast as it turns, and takes longer to come down again.
      const spun =
        trick || cheering ? Math.min(1, Math.abs(round - before) / Math.max(dt, 1e-4) / SPUN) : 0;
      flare = toward(flare, spun, spun > flare ? 13 : 7.5, dt);
      if (flare < 0.004 && spun === 0) flare = 0;
      sparks = sparks.filter(({ born, lives }) => clock < born + lives);
      const hop = cheering ? Math.sin(Math.PI * within(cheer / 0.72)) ** 0.9 : 0;
      if (cheering && cheer > 0.7 && cheer - dt / CHEER <= 0.7) give.speed += 3.2;
      drowsy = toward(drowsy, mood === "asleep" ? 1 : 0, 3, dt);
      const pleased = trick ? clock - trick.from > 0.3 : clock < gladUntil;
      if (trick) gladUntil = clock + 0.5;
      glad = toward(glad, (cheering && cheer < 0.86) || pleased ? 1 : 0, 16, dt);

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
      const long = flat * 0.09;
      const squash = Math.max(-0.2, Math.min(0.24, give.at));
      // Falling asleep its eyes close to a line, which then curves down and stays; no blinks there.
      const shut = Math.max(blink * (1 - drowsy), Math.sin(Math.PI * drowsy)) * (1 - glad);
      const settled = (value: Spring, to: number, near: number) =>
        Math.abs(value.at - to) < near && Math.abs(value.speed) < near * 12;
      const busy =
        Boolean(trick) ||
        sparks.length > 0 ||
        flare > 0 ||
        pace > 0.05 ||
        blink > 0 ||
        cheering ||
        !settled(give, 0, 0.004) ||
        !settled(turn, way, 0.004) ||
        !settled(windX, wx, 2) ||
        Math.abs(glad) > 0.01;
      const quick = busy || looking > 0.0025;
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
          turn: round,
          flare,
        },
        stance: {
          x: 0,
          y: tidy(float * 20 - hop * 190 - high + squash * 210),
          lean: tidy(lean.at * way),
          wide: tidy(turn.at * wide * (1 + squash * 0.8 + long)),
          tall: tidy(tall * (1 - squash - long * 0.5 + hop * 0.04)),
        },
        magic: magicAt(),
        gone,
        quick: gone ? sparks.length > 0 : quick,
        busy: gone ? sparks.length > 0 : busy,
        // Gone, it is at rest until somebody has it appear.
        rest: gone
          ? sparks.length > 0
            ? 0
            : 3600
          : still
            ? Math.max(0, Math.min(nextGlance, nextBlink) - clock)
            : 0,
      };
    },
  };
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (from: number, to: number, k: number) => from + (to - from) * k;
/** How far `k` is from one moment to another, from 0 to 1. */
const share = (k: number, from: number, to: number) =>
  Math.max(0, Math.min(1, (k - from) / (to - from)));
/** Up between the first two moments, there until the third, and down by the fourth. */
const hump = (k: number, a: number, b: number, c: number, d: number) =>
  smooth(share(k, a, b)) * (1 - smooth(share(k, c, d)));

/** Its middle, and where it is when nothing is left of it, for its stars to fly from. */
const MIDDLE: Pair = GHOST_MIDDLE;
const VANISHED: Pair = [GHOST_MIDDLE[0], GHOST_MIDDLE[1] - 150];
/** The share of a trick after which it is set down. */
const SET = 0.74;

interface Turned {
  readonly round: number;
  readonly wide: number;
  readonly tall: number;
  readonly high: number;
}

/** Each trick as a function of how far into it it is, from 0 to 1. */
const TRICKS: Readonly<Record<GhostTrick, (k: number) => Turned>> = {
  // Winds up, spins round twice a little too far, and comes back to looking ahead.
  twirl: (k) => {
    const wind = smooth(share(k, 0, 0.15));
    const spin = smooth(share(k, 0.15, 0.8) ** 0.88);
    const back = smooth(share(k, 0.8, 1));
    const up = hump(k, 0.12, 0.42, 0.5, 0.8);
    return {
      round: -0.55 * wind * (1 - spin) + (2 * ROUND + 0.24) * spin - 0.24 * back,
      wide: 1 + 0.05 * wind * (1 - up) * (1 - spin) - 0.03 * up,
      tall: 1 - 0.09 * wind * (1 - share(k, 0.15, 0.3)) + 0.07 * up,
      high: 120 * up,
    };
  },
  // Winds up, spins ever faster, and is drawn up into a line and gone.
  vanish: (k) => {
    const wind = smooth(share(k, 0, 0.2));
    const spin = share(k, 0.2, 1);
    const thin = share(k, 0.52, 1);
    return {
      round: -0.55 * wind + (2.25 * ROUND + 0.55) * spin ** 2,
      wide: (1 + 0.06 * wind * (1 - spin)) * (1 - thin ** 2.2),
      tall:
        (1 - 0.11 * wind * (1 - share(k, 0.2, 0.36))) *
        (1 + 0.42 * smooth(spin)) *
        (1 - share(k, 0.86, 1) ** 2),
      high: 150 * spin ** 2,
    };
  },
  // Bursts out bigger than it is, still turning, slows down and settles.
  appear: (k) => {
    const out = share(k, 0.1, 0.5);
    const big = out === 0 ? 0 : 1 + 2.4 * (out - 1) ** 3 + 1.4 * (out - 1) ** 2;
    const slow = 1 - (1 - share(k, 0.1, 0.94)) ** 3;
    return {
      round: -2 * ROUND * (1 - slow),
      wide: big,
      tall: mix(1.25, 1, smooth(out)) * big,
      high: 110 * hump(k, 0.1, 0.3, 0.42, 0.76),
    };
  },
};
/** Rests on nothing instead of a hair beside it, so a ghost at rest is the logo again. */
const tidy = (value: number) => (Math.abs(value) < 0.0005 ? 0 : value);
