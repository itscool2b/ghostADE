import { LOGO_VIEWBOX } from "@ghost/ui/graphite";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Glyph } from "./Glyph";
import { RooftopDemo } from "./RooftopDemo";
import { SpriteMark } from "./Sprite";
import { type Moment, part, press, Scene, Typed, usePlay } from "./scene";
import { Perch, ride } from "./Thread";

/**
 * The jump, as the agent sees it: four moments, each as far along the arc as the game had come when
 * it stood still (`t`, which games.css draws from), and the frame it was.
 */
const FRAMES: readonly { name: string; t: number; frame: number }[] = [
  { name: "Takeoff", t: 0, frame: 0 },
  { name: "Climbing", t: 0.3, frame: 14 },
  { name: "Near the top", t: 0.58, frame: 27 },
  { name: "Landing", t: 1, frame: 46 },
];
const at = (t: number) => ({ "--t": t }) as CSSProperties;

/** A ghost of the level's, where it was. */
function Trace({ t, className = "", ...rest }: { t: number; className?: string }) {
  return (
    <svg
      className={`level-ghost ${className}`.trim()}
      viewBox={`0 0 ${LOGO_VIEWBOX[0]} ${LOGO_VIEWBOX[1]}`}
      style={at(t)}
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <use href="#ghost-mark" />
    </svg>
  );
}

/**
 * Skyhop, the game of these stages: two roofs, a gap and three coins, all in shares of whatever it
 * is drawn in, so a frame of the strip is the stage again, small.
 */
function Level() {
  return (
    <>
      <svg
        className="level-far"
        viewBox="0 0 1312 580"
        preserveAspectRatio="xMidYMax slice"
        aria-hidden="true"
        focusable="false"
      >
        <path
          className="level-hills"
          d="M-60 580V430C40 352 128 344 232 402 318 316 430 300 540 388 640 330 742 326 838 400 930 296 1068 286 1174 372 1244 330 1320 328 1380 356V580Z"
        />
        <path
          className="level-hills level-near"
          d="M-60 580V500C70 430 190 434 318 494 452 424 600 436 724 502 866 430 1010 440 1130 496 1220 452 1310 456 1380 478V580Z"
        />
        <path
          className="level-cloud"
          d="M402 196h118a21 21 0 0 0 0-42h-8a31 31 0 0 0-58-9 24 24 0 0 0-36 12h-16a19.5 19.5 0 0 0 0 39Z"
        />
        <path
          className="level-cloud"
          d="M1056 146h146a23 23 0 0 0 0-46h-10a36 36 0 0 0-68-10 28 28 0 0 0-44 14h-24a21 21 0 0 0 0 42Z"
        />
      </svg>
      <span className="level-block level-start" />
      <span className="level-block level-goal">
        <i className="level-flag" />
      </span>
      <span className="level-block level-next" />
      {[0.2, 0.45, 0.8].map((place) => (
        <span className="level-coin" key={place} style={{ "--at": place } as CSSProperties} />
      ))}
    </>
  );
}

/** The bar of the Game pane, with the game's name in it. */
function GameBar({ children }: { children?: ReactNode }) {
  return (
    <div className="game-bar">
      <Glyph name="game" />
      Skyhop
      {children}
    </div>
  );
}

const STEPS: readonly Moment[] = [
  { name: "ready", ms: 1700 },
  { name: "step-1", ms: 1250 },
  { name: "step-2", ms: 1250 },
  { name: "step-3", ms: 1000 },
  { name: "landed", ms: 900, cheer: true },
];
const PLAYED: readonly { does: string; frames: string }[] = [
  { does: "Right and jump", frames: "14 frames" },
  { does: "Keep right", frames: "13 frames" },
  { does: "Keep right", frames: "19 frames" },
];

/**
 * The agent plays a jump in three steps and the game stands still between them. The page's own
 * ghost is the player: its perch is what moves. Any of the four frames can be picked, with or
 * without scripts, and the ghost goes back to it.
 */
function Jump() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, STEPS, { share: 0.5 });
  const [picked, setPicked] = useState<number | null>(null);
  const step = play.since("step-3") ? 3 : play.since("step-2") ? 2 : play.since("step-1") ? 1 : 0;
  const shown = picked ?? step;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The perch moves when the frame does.
  useEffect(() => ride(0.8), [shown]);
  return (
    <article className="games-stage" data-ground="" aria-labelledby="games-jump">
      <Scene
        box={box}
        play={{
          ...play,
          replay: () => {
            setPicked(null);
            play.replay();
          },
        }}
        className="jump"
        label="An agent plays a jump in the game Skyhop in three steps. The game stands still between them, and the agent gets a strip of four frames, from takeoff to landing."
      >
        <div className="level" aria-hidden="true">
          <Level />
          <svg
            className="level-way"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M17 62Q44.5 2 72 46" />
          </svg>
          {FRAMES.slice(0, -1).map(({ name, t }, index) => (
            <Trace key={name} t={t} className="level-was" {...part(step > index)} />
          ))}
          <Perch className="level-ghost level-player" />
        </div>
        <div aria-hidden="true">
          <GameBar>
            <span className="game-chip">
              <Glyph name="pause" />
              Frozen while the agent plays
            </span>
            <span className="game-frame">
              Frame{" "}
              {FRAMES.map(({ frame }) => (
                <span key={frame}>{frame}</span>
              ))}
            </span>
          </GameBar>
          <div className="jump-log">
            <p className="jump-who">
              <SpriteMark agent="claude-code" size={18} />
              Claude Code
            </p>
            {PLAYED.map(({ does, frames }, index) => (
              <p key={frames} {...part(step > index)}>
                <Glyph name="step" />
                {does}
                <span className="jump-count">{frames}</span>
              </p>
            ))}
            <p className="jump-said" {...part(play.since("landed"))}>
              It lands with room to spare.
            </p>
          </div>
        </div>
        <fieldset className="reel">
          <legend className="sr-only">Inspect a frame of the jump</legend>
          {FRAMES.map(({ name, t }, index) => (
            <label key={name}>
              <input
                type="radio"
                name="frame"
                value={index}
                aria-label={name}
                checked={shown === index}
                onChange={() => {
                  setPicked(index);
                  play.from(STEPS.length);
                }}
              />
              <span className="level" style={at(t)} aria-hidden="true" {...part(step >= index)}>
                <Level />
                <Trace t={t} />
              </span>
            </label>
          ))}
        </fieldset>
      </Scene>
      <h3 id="games-jump">Step through a jump</h3>
      <p>The game pauses between steps. Your agent sees each landing as a strip of frames.</p>
    </article>
  );
}

const TOLD: readonly Moment[] = [
  { name: "plays", ms: 900 },
  ...press("point", 800),
  { name: "frozen", ms: 350 },
  ...press("platform", 900),
  { name: "noted", ms: 450 },
  { name: "typed", ms: 1500 },
  ...press("send", 700),
  { name: "sent", ms: 1500, hand: null },
  { name: "wider", ms: 900, cheer: true },
];
const TOOLS = [
  ["pause", "Pause"],
  ["step", "Step"],
  ["point", "Point"],
  ["tune", "Tune"],
] as const;

/** A platform is pointed at in the running game, a note goes with its scene and script, and it is wider. */
function Mark() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, TOLD);
  const { since } = play;
  const marked = since("press-platform");
  return (
    <article className="games-stage" aria-labelledby="games-mark">
      <Scene
        box={box}
        play={play}
        className="mark"
        label="A platform is picked out in the paused game. A note asks to make it wider, and goes to the agent with the scene and the script it comes from."
      >
        <div className="level" aria-hidden="true" data-wide={since("wider") ? "" : undefined}>
          <Level />
          <Trace t={0} />
          <span
            className="mark-ring"
            data-hand="platform"
            {...part(marked || play.on === "platform")}
          >
            <span>Platform3</span>
          </span>
        </div>
        <div aria-hidden="true">
          <GameBar />
          <div className="mark-note" {...part(since("noted"))}>
            <p className="mark-words">
              <Typed on={since("typed")}>Make this one wider.</Typed>
            </p>
            <p className="mark-foot">
              {since("sent") ? (
                <>
                  <span className="mono">level.tscn:41</span>
                  <span className="mono">platform.gd</span>
                  <Glyph name="check" />
                </>
              ) : (
                <span className="ui-pill ui-pill-ink" data-hand="send">
                  Send
                </span>
              )}
            </p>
          </div>
          <p className="mark-tools">
            {TOOLS.map(([icon, name]) => (
              <span
                key={name}
                data-hand={icon}
                data-on={icon === "point" && since("press-point") ? "" : undefined}
              >
                <Glyph name={icon === "pause" && since("frozen") ? "play" : icon} />
                {icon === "pause" && since("frozen") ? "Resume" : name}
              </span>
            ))}
          </p>
        </div>
      </Scene>
      <h3 id="games-mark">Mark an object</h3>
      <p>Pause Godot and select an object. Your note goes with its scene and script.</p>
    </article>
  );
}

/** Games: a jump step by step, an object marked, and a run that can be played again. */
export function Games() {
  return (
    <section className="games" id="games" aria-labelledby="games-title" data-zone="">
      <div className="wrap">
        <div className="games-head">
          <Perch className="head-perch" />
          <h2 className="title" id="games-title">
            <span className="title-line">Play it back.</span>{" "}
            <span className="title-line">Frame by frame.</span>
          </h2>
          <p className="lead">
            Play a Godot or web game beside your chat. Unity, Unreal and Roblox connect through
            their own tools.
          </p>
        </div>
        <Jump />
        <div className="games-pair">
          <Mark />
          <article className="games-stage" data-ground="" aria-labelledby="games-replay">
            <Perch className="stage-perch games-rim" />
            <RooftopDemo />
            <h3 id="games-replay">Replay the last 15 seconds</h3>
            <p>
              Send your Godot run to the agent. It can repeat the same inputs to test a fix. Try it
              here: play Rooftop, then watch your run again.
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
