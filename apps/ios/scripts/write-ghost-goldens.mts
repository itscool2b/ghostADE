/**
 * Writes the goldens the phone's living ghost is tested against,
 * apps/ios/GhostKit/Tests/GhostMarksTests/GhostGoldens.generated.swift, by running the desktop's own
 * ghost: its parts in many poses (ghostPose.ts, ghostTwirl.ts and ghostCap.ts), and lives it leads
 * frame by frame with what it is told at which frame (ghostLife.ts, with its ribbon and stars,
 * ghostMagic.ts).
 *
 * The phone's ghost is not carried about and follows no pointer, so nothing here blows at it and
 * nobody tells it where to look.
 *
 *   node apps/ios/scripts/write-ghost-goldens.mts          write the file
 *   node apps/ios/scripts/write-ghost-goldens.mts --check  fail when it is out of date (CI)
 */
import "./register-ts.mjs";
import { emit, finish, repo, swiftHeader, swiftRawString } from "./lib.mjs";

const SCRIPT = "node apps/ios/scripts/write-ghost-goldens.mts";
const UI = "../../../packages/ui/src/graphite";

// Static imports resolve before register-ts.mjs runs, so the sources load afterwards.
const { GHOST_LAYERS, GHOST_REST, ghostParts } = await import(`${UI}/ghostPose.ts`);
const { GHOST_TRICKS, ghostLife } = await import(`${UI}/ghostLife.ts`);

interface Pose {
  readonly time: number;
  readonly ripple: number;
  readonly look: readonly [number, number];
  readonly shut: number;
  readonly glad: number;
  readonly turn: number;
  readonly flare: number;
}

/** Numbers as the tests compare them: far finer than anyone sees, and no longer than that. */
const fine = (value: number) => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
};
const poseNumbers = ({ time, ripple, look, shut, glad, turn, flare }: Pose) =>
  [time, ripple, look[0], look[1], shut, glad, turn, flare].map(fine);

const POSES: Readonly<Record<string, Partial<Pose> & { readonly small?: boolean }>> = {
  "at rest": {},
  "at rest, small": { small: true },
  drifting: { time: 1.3, ripple: 1 },
  "drifting asleep": { time: 7.7, ripple: 0.55, glad: -1 },
  "looking up to the right": { look: [1, -0.5] },
  "looking left, small": { look: [-0.7, 0.2], small: true },
  "half shut": { shut: 0.5 },
  shut: { shut: 1, look: [0.75, 0.15] },
  glad: { glad: 1 },
  "nearly glad, small": { glad: 0.4, small: true },
  asleep: { glad: -1 },
  "asleep, small": { glad: -1, small: true },
  "dropping off": { time: 2.4, ripple: 0.7, shut: 0.8, glad: -0.5 },
  "wound up": { time: 0.4, ripple: 1, turn: -0.55 },
  "a sixth round": { turn: 1, flare: 0.5 },
  "a quarter round, its brim over its face": { turn: 1.5, flare: 0.8 },
  "from behind": { time: 3, ripple: 1, turn: 3.2, flare: 1 },
  "three quarters round, its brim behind its head": { turn: 4.6, flare: 1 },
  "coming round": { time: 3.2, ripple: 0.8, turn: 5.1, flare: 0.9, glad: 0.7 },
  "twice round, small": { time: 5, ripple: 1, turn: 12.8, flare: 0.3, glad: 1, small: true },
};

const poses = Object.entries(POSES).map(([name, { small = false, ...pose }]) => {
  const whole = { ...GHOST_REST, ...pose };
  const parts = ghostParts(whole, small);
  return { name, pose: poseNumbers(whole), small, layers: GHOST_LAYERS.map(([at]) => parts[at]) };
});

/** What a life is told, at which of its frames. `rest` has it sleep through its own rest. */
type Say = "idle" | "wait" | "asleep" | "cheer" | "twirl" | "vanish" | "appear" | "rest";
interface Life {
  readonly seed: number;
  readonly calm?: boolean;
  readonly says: Readonly<Record<number, Say>>;
  readonly frames: number;
  /** Every so many frames one is kept, and every so many of those with its ribbon and stars. */
  readonly every: number;
  readonly magic?: number;
}

const FRAMES = 60;
const frames = (seconds: number) => Math.round(seconds * FRAMES);
const LIVES: Readonly<Record<string, Life>> = {
  "floats, then waits": { seed: 1, says: { 240: "wait" }, frames: 420, every: 15 },
  "falls asleep and wakes": {
    seed: 4021,
    says: { 30: "asleep", 270: "idle" },
    frames: 420,
    every: 15,
  },
  "calm, resting and glad": {
    seed: 7,
    calm: true,
    says: { 60: "rest", 150: "rest", 190: "cheer", 390: "asleep", 560: "rest" },
    frames: 640,
    every: 12,
  },
  twirls: { seed: 3, says: { 20: "twirl" }, frames: 190, every: 5, magic: 4 },
  "pops out and in": {
    seed: 58,
    says: { 10: "vanish", [10 + frames(GHOST_TRICKS.vanish) + 60]: "appear" },
    frames: 270,
    every: 5,
    magic: 5,
  },
  arrives: { seed: 9973, says: { 0: "appear" }, frames: 130, every: 5, magic: 5 },
};

/** The desktop writes a dot as two arcs, which the phone's reader does not take: four curves. */
function curved(d: string): string {
  return d.replace(
    /M(-?[\d.]+) (-?[\d.]+)a([\d.]+) [\d.]+ 0 1 0 [\d.]+ 0a[\d.]+ [\d.]+ 0 1 0 -[\d.]+ 0Z/g,
    (_, left: string, middle: string, size: string) => {
      const [y, r] = [Number(middle), Number(size)];
      const x = Number(left) + r;
      const k = 0.5522847498 * r;
      const at = (dx: number, dy: number) =>
        `${Math.round((x + dx) * 100) / 100} ${Math.round((y + dy) * 100) / 100}`;
      return (
        `M${at(-r, 0)}C${at(-r, k)} ${at(-k, r)} ${at(0, r)}C${at(k, r)} ${at(r, k)} ${at(r, 0)}` +
        `C${at(r, -k)} ${at(k, -r)} ${at(0, -r)}C${at(-k, -r)} ${at(-r, -k)} ${at(-r, 0)}Z`
      );
    },
  );
}

const lives = Object.entries(LIVES).map(([name, { seed, calm = false, says, ...life }]) => {
  const ghost = ghostLife(seed);
  ghost.calm(calm);
  const moments: unknown[] = [];
  let rest = 0;
  for (let frame = 0; frame < life.frames; frame += 1) {
    const say = says[frame];
    if (say === "rest") {
      if (!(rest > 0)) throw new Error(`${name}: at frame ${frame} it is not at rest`);
      ghost.skip(rest);
    } else if (say === "idle" || say === "wait" || say === "asleep") ghost.mood(say);
    else if (say) ghost[say]();
    const { pose, stance, magic, gone, quick, rest: now } = ghost.step(1 / FRAMES);
    rest = now;
    if (frame % life.every !== 0) continue;
    const kept = life.magic && (frame / life.every) % life.magic === 0;
    moments.push({
      frame,
      pose: poseNumbers(pose),
      stance: [stance.y, stance.lean, stance.wide, stance.tall].map(fine),
      gone,
      quick,
      rest: fine(now),
      ...(kept
        ? {
            behind: curved(magic?.behind ?? ""),
            stars: curved(magic?.stars ?? ""),
            before: curved(magic?.before ?? ""),
          }
        : {}),
    });
  }
  const told = Object.entries(says).map(([frame, what]) => ({ frame: Number(frame), what }));
  return { name, seed, calm, frames: life.frames, told, moments };
});

const list = (items: readonly unknown[]) =>
  `[\n${items.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]`;
const json = `{\n  "tricks": ${JSON.stringify(GHOST_TRICKS)},\n  "framesPerSecond": ${FRAMES},\n  "poses": ${list(poses)},\n  "lives": ${list(lives)}\n}`;

emit(
  repo("apps/ios/GhostKit/Tests/GhostMarksTests/GhostGoldens.generated.swift"),
  `${swiftHeader(SCRIPT, "packages/ui/src/graphite/ghostPose.ts, ghostTwirl.ts, ghostCap.ts, ghostLife.ts and ghostMagic.ts", `${SCRIPT} --check`)}
/// The desktop's ghost in many poses, as the path of each of its layers, and lives it leads frame by
/// frame with what it is told at which frame. A pose is its time, ripple, look across and down, shut,
/// glad, turn and flare; a stance how far up it is, its lean, width and height. The tests decode this
/// and hold the phone's ghost to it.
enum GhostGoldens {
    static let json = ${swiftRawString(json)}
}
`,
);
finish(SCRIPT);
