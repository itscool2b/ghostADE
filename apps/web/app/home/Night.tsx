import type { AgentBrandId } from "@ghost/ui";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Glyph, type GlyphName } from "./Glyph";
import { Sitter } from "./Sitter";
import { SpriteMark } from "./Sprite";
import { type Moment, press, Scene, usePlay } from "./scene";

/** What a scene is told: whether it is its turn, and whom to tell that it has had it. */
interface Turn {
  readonly ready: boolean;
  readonly over: () => void;
}

/** Plays when it is this drawing's turn, and passes it on with its last step: the next begins still. */
function useTurn(moments: readonly Moment[], { ready, over }: Turn) {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, moments, { ready });
  const last = play.started && play.beat >= moments.length - 1;
  useEffect(() => {
    if (last) over();
  }, [last, over]);
  return { box, play };
}

/** What stands at the head of a row, where an agent's row has its maker's mark. */
function Tile({ glyph }: { glyph: GlyphName }) {
  return (
    <span className="night-tile">
      <Glyph name={glyph} />
    </span>
  );
}

/**
 * Lines on a belt that moves down by one whenever `at` goes up. It begins and ends on the same
 * picture, so from the end it goes back to the beginning at once and nobody sees it.
 */
function Belt({ at, children }: { at: number; children: readonly ReactNode[] }) {
  return (
    <span className="belt" data-at={at} style={{ "--at": at } as CSSProperties}>
      {children.map((line, place) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its place on the belt
        <span key={place}>{line}</span>
      ))}
    </span>
  );
}

const HOLDERS: readonly { agent: AgentBrandId; name: string }[] = [
  { agent: "claude-code", name: "Claude Code" },
  { agent: "codex", name: "Codex" },
  { agent: "cursor", name: "Cursor" },
];
const KEYS: readonly Moment[] = [
  { name: "awake", ms: 1100 },
  { name: "shut", ms: 700 },
  ...HOLDERS.map(({ agent }) => ({ name: agent, ms: 760 })),
];

/** Three agents take out their keys, and the ghost on top of them shuts its eyes first. */
function KeysScene(turn: Turn) {
  const { box, play } = useTurn(KEYS, turn);
  return (
    <Scene
      box={box}
      play={play}
      className="keys"
      label="Claude Code, Codex and Cursor each keep a key of their own. The ghost on top of them does not look."
    >
      <Sitter className="keys-ghost" mood={play.since("shut") ? "asleep" : "idle"} small />
      <div className="night-sheet" aria-hidden="true">
        {HOLDERS.map(({ agent, name }) => (
          <p className="night-row" key={agent} data-kept={play.since(agent) ? "" : undefined}>
            <SpriteMark agent={agent} size={26} />
            <span className="night-name">{name}</span>
            <span className="keys-dots">
              {Array.from({ length: 6 }, (_, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: six dots are six dots
                <i key={at} style={{ "--i": at } as CSSProperties} />
              ))}
            </span>
            <Glyph name="key" />
          </p>
        ))}
      </div>
    </Scene>
  );
}

const TESTS = "pnpm test download";
const FORCED = "git push --force";
const ASKED: readonly Moment[] = [
  { name: "ask", ms: 700 },
  ...press("allow"),
  { name: "ran", ms: 1900 },
  ...press("deny"),
  { name: "denied", ms: 900 },
];

/** What became of a request. */
function Said({ command, ran = false }: { command: string; ran?: boolean }) {
  return (
    <span className="night-row gate-said" data-ran={ran ? "" : undefined}>
      <Tile glyph={ran ? "check" : "close"} />
      <span className="night-lines">
        <span className="mono">{command}</span>
        <span>{ran ? "Allowed once. 7 passed." : "Denied. Nothing ran."}</span>
      </span>
    </span>
  );
}

/** An agent asks before it runs a command: one is let through, one is turned down, the next waits. */
function GateScene(turn: Turn) {
  const { box, play } = useTurn(ASKED, turn);
  const at = play.since("denied") ? 2 : play.since("ran") ? 1 : 0;
  return (
    <Scene
      box={box}
      play={play}
      className="gate"
      label="Claude Code asks before it runs a command. A test run is allowed once, a forced push is denied, and the next request waits for an answer."
    >
      <div className="night-sheet" aria-hidden="true">
        <p className="night-row">
          <SpriteMark agent="claude-code" size={26} />
          <span className="night-lines">
            <span className="night-name">Claude Code wants to run</span>
            <span className="mono gate-command">
              <Belt at={at}>{[TESTS, FORCED, TESTS]}</Belt>
            </span>
          </span>
        </p>
        <p className="gate-answers">
          <span className="ui-pill" data-hand="deny">
            Deny
          </span>
          <span className="ui-pill ui-pill-ink" data-hand="allow">
            Allow once
          </span>
        </p>
        <p className="gate-over">
          <Belt at={at}>
            {[
              <Said key="before" command={FORCED} />,
              <Said key="ran" command={TESTS} ran />,
              <Said key="denied" command={FORCED} />,
            ]}
          </Belt>
        </p>
      </div>
    </Scene>
  );
}

/** What is said on the phone, one after another. The first three come round again at the end. */
const SAID = ["Ship it.", "Looks good.", "Run tests.", "Allow it."] as const;
const PASSES: readonly Moment[] = SAID.map((text, at) => ({ name: text, ms: at ? 1750 : 600 }));
/** The same length in letters that say nothing: a mark for every mark, spaces too. */
const sealed = (text: string) =>
  Array.from(text, (letter, at) => {
    const marks = "k7Qx2mVb9dTfR4wZs8HnL3cYpJ6uGa5E";
    return marks[(letter.charCodeAt(0) * 7 + at * 11) % marks.length];
  }).join("");
const LANE: readonly string[] = [...SAID, ...SAID.slice(0, 3)];

/** What is said on the phone goes down to the computer. In the relay between them it cannot be read. */
function RelayScene(turn: Turn) {
  const { box, play } = useTurn(PASSES, turn);
  return (
    <Scene
      box={box}
      play={play}
      className="relay"
      label="Messages pass from a phone to a computer. Inside the relay between them they are unreadable."
    >
      <div className="night-sheet" aria-hidden="true">
        <p className="night-row relay-phone">
          <Tile glyph="phone" />
          <span className="night-name">Phone</span>
          <span className="relay-lane mono">
            <Belt at={play.beat}>{LANE}</Belt>
          </span>
        </p>
        <p className="night-row relay-between">
          <Tile glyph="lock" />
          <span className="night-name">Relay</span>
          <span className="relay-lane mono">
            <Belt at={play.beat}>{LANE.map(sealed)}</Belt>
          </span>
        </p>
        <p className="night-row relay-computer">
          <Tile glyph="screen" />
          <span className="night-name">Computer</span>
          <span className="relay-lane mono">
            <Belt at={play.beat}>{LANE}</Belt>
          </span>
        </p>
      </div>
    </Scene>
  );
}

const CARDS: readonly {
  id: string;
  title: string;
  text: string;
  scene: (turn: Turn) => ReactNode;
}[] = [
  {
    id: "signins",
    title: "Your sign-ins stay yours",
    text: "Each agent keeps its own keys. Ghost never reads, stores or proxies them.",
    scene: (turn) => <KeysScene {...turn} />,
  },
  {
    id: "approval",
    title: "You approve commands",
    text: "Allow or deny a request here or on your phone. Full access skips approval.",
    scene: (turn) => <GateScene {...turn} />,
  },
  {
    id: "relay",
    title: "End-to-end encryption",
    text: "The relay connects your phone and computer without seeing the contents of your session.",
    scene: (turn) => <RelayScene {...turn} />,
  },
];

const ROW = "(min-width: 900px)";
const onRow = (changed: () => void) => {
  const media = window.matchMedia(ROW);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
};

/**
 * What stays at home, what is asked first and what cannot be read: three sheets of one size, on one
 * ground, to the same margins and the same three rows. Side by side they play one after another.
 */
export function Night() {
  const row = useSyncExternalStore(
    onRow,
    () => window.matchMedia(ROW).matches,
    () => true,
  );
  const [turn, setTurn] = useState(0);
  return (
    <section className="night" id="trust" aria-labelledby="trust-title">
      <div className="wrap">
        <div className="night-head">
          <h2 className="title" id="trust-title">
            <span className="title-line">Your work stays</span>{" "}
            <span className="title-line">on your computer.</span>
          </h2>
          <p className="lead">
            Ghost keeps projects and chat history on your computer. Each agent sends the context it
            needs to its own service.
          </p>
        </div>
        <div className="night-cards">
          {CARDS.map(({ id, title, text, scene }, at) => (
            <article className="night-card" key={id} aria-labelledby={`trust-${id}`}>
              <div className="night-art">
                {scene({
                  ready: !row || turn >= at,
                  over: () => setTurn((was) => Math.max(was, at + 1)),
                })}
              </div>
              <h3 id={`trust-${id}`}>{title}</h3>
              <p>{text}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
