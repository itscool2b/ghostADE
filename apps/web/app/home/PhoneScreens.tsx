import type { AgentBrandId } from "@ghost/ui";
import { BotMark } from "@ghost/ui/bot-mark";
import { BOTS, type BotId, Ghost, PixelLoader } from "@ghost/ui/graphite";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useChapter } from "./Chapters";
import { Sign, StatusBar } from "./Phone";
import { useAround } from "./PhoneGhost";
import { AgentTile } from "./Sprite";
import { type Moment, type Play, press, usePlay } from "./scene";

/**
 * What the phone shows, a screen for each chapter: the app's remote page (pages/remote.tsx) at its
 * own measures in Ghost light, and what a person meets on the way to it. Each is told in moments
 * (scene.tsx) and printed as it ends, except the first, which waits for the reader's answer.
 */

/** One screen, as large as the glass. The one that is chosen slides in over the one before. */
function Screen({
  box,
  play,
  name,
  label,
  first = false,
  buzz = false,
  children,
}: {
  box: RefObject<HTMLDivElement | null>;
  play: Play;
  name: string;
  label: string;
  /** It is the one the phone is printed with: once it is not on, it has been left. */
  first?: boolean;
  buzz?: boolean;
  children: ReactNode;
}) {
  const chapter = useChapter();
  return (
    <div
      className="screen"
      ref={box}
      data-screen={name}
      data-on={chapter?.on ? "" : undefined}
      data-turned={chapter?.turn ? "" : undefined}
      data-left={chapter && !chapter.on && (first || chapter.turn) ? "" : undefined}
      data-started={play.started ? "" : undefined}
      data-held={chapter?.held ? "" : undefined}
      data-buzz={buzz ? "" : undefined}
    >
      <p className="sr-only">{label}</p>
      {children}
    </div>
  );
}

/** The finger on what is pressed: it comes, presses and is gone. It stands on the part it is in. */
function Touch({ play, on }: { play: Play; on: string }) {
  const here = play.on === on;
  return (
    <i
      className="finger"
      data-on={here ? "" : undefined}
      data-down={here && play.down ? "" : undefined}
      aria-hidden="true"
    />
  );
}
/** Its place in a row of things that come one after another. */
const nth = (index: number) => ({ "--i": index }) as CSSProperties;
/** What is on the screen only once its moment has come. */
const due = (here: boolean) => ({ "data-due": "", "data-in": here ? "" : undefined });
const hit = (play: Play, on: string) => (play.down && play.on === on ? "" : undefined);

/** An agent's tile: its logo, and in its place what the agent does while it works or waits. */
function Tile({
  agent,
  state = "idle",
}: {
  agent: AgentBrandId;
  state?: "idle" | "works" | "asks";
}) {
  if (state === "idle") return <AgentTile agent={agent} />;
  return (
    <span className="g-agent-mark agent-tile" data-state={state === "asks" ? "waiting" : "tool"}>
      {state === "asks" ? <i className="r-dot" /> : <PixelLoader size={24} />}
    </span>
  );
}

/** The picture behind a locked phone and its apps: the ghost, as large as the glass lets it. */
function Wallpaper() {
  return (
    <span className="r-wall">
      <Ghost still />
    </span>
  );
}

/* ------------------------------------------------------------------------- answer a request */

const COMMAND = "pnpm test -- sidebar";
const ANSWER =
  "The small window holds up. At 960 pixels the open chat stays in view, and long titles keep to one line.";
const PASSED = "Both sidebar tests pass.";

const ANSWERING: readonly Moment[] = [
  { name: "locked", ms: 1000 },
  { name: "knock", ms: 1800 },
  ...press("note", 620),
  { name: "open", ms: 1700, hand: null },
  ...press("allow", 620),
  { name: "run", ms: 1900, hand: null },
  { name: "answer", ms: 1700 },
];

/**
 * A chat waits for an answer. It comes to the locked phone, is opened there and allowed, and the
 * work goes on. The button is a real one: whenever a reader presses it, theirs is the answer, and
 * from then on the phone waits for them.
 */
export function AnswerScreen() {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const play = usePlay(box, ANSWERING);
  const chapter = useChapter();
  const { ghost } = useAround();
  /** It waits for the reader, as the printed page does, until the scene begins to tell itself. */
  const [waits, setWaits] = useState(true);
  /** The answer that stands there is the reader's own. */
  const [mine, setMine] = useState(false);
  const [beat, setBeat] = useState(play.beat);
  if (beat !== play.beat) {
    setBeat(play.beat);
    if (play.beat === 0) {
      setWaits(false);
      setMine(false);
    }
  }
  /** Without scripts the button can answer nothing, and says so. */
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const locked = !waits && play.started && !play.since("open");
  const asks = waits || !play.since("run");
  const runs = !waits && play.during("run", "answer");
  const answered = !waits && play.since("answer");
  const knocks = !waits && play.during("knock", "open");

  /** The keyboard is on Ask again, which goes in the same moment. */
  const follows = useRef(false);
  const wait = () => {
    follows.current = document.activeElement === again.current;
    chapter?.hold();
    setWaits(true);
    setMine(false);
    play.from(ANSWERING.length);
  };
  const allow = () => {
    if (!asks) return;
    chapter?.hold();
    setWaits(false);
    setMine(true);
    play.playFrom("run");
  };
  // The button that was pressed goes with its question; the keyboard goes on to the next one. Until
  // that is there the button keeps it, under the message box.
  useLayoutEffect(() => {
    if (answered && document.activeElement === button.current)
      again.current?.focus({ preventScroll: true });
    if (waits && follows.current) button.current?.focus({ preventScroll: true });
    follows.current = false;
  }, [answered, waits]);

  const shook = play.during("knock", "to-note");
  useEffect(() => {
    if (shook) ghost.current?.startle(note.current);
  }, [shook, ghost]);
  const told = play.started && answered;
  useEffect(() => {
    if (told) ghost.current?.celebrate();
  }, [told, ghost]);

  return (
    <Screen
      box={box}
      play={play}
      name="answer"
      label="A chat waits for an answer, on a phone."
      first
      buzz={shook}
    >
      <div className="r-page" data-under={locked ? "" : undefined}>
        <StatusBar />
        <div className="r-bar" aria-hidden="true">
          <Sign name="back" />
          <Tile agent="claude-code" state={asks ? "asks" : runs ? "works" : "idle"} />
          <p className="r-duo">
            <b>Make the sidebar easier to scan</b>
            <span data-now={asks ? "" : undefined}>
              Claude Code · {asks ? "Needs you" : runs ? "Working" : "Idle"}
            </span>
          </p>
          <Sign name="more" />
          <Sign name="tune" />
        </div>
        <div className="r-talk">
          <div className="r-past" data-low={runs ? "" : undefined} aria-hidden="true">
            <p className="r-asked">
              Make the sidebar easier to scan, and keep the active chat visible.
            </p>
            <p className="r-steps">
              <Sign name="fold" />
              Worked for 18 s · 2 steps
            </p>
            <p>
              The sidebar now keeps the active chat visible and gives each project a clearer
              heading.
            </p>
            <ul>
              <li>
                <b>Keyboard focus</b> stays on the same chat when new activity arrives.
              </li>
              <li>
                <b>Needs you</b> collects pending requests without duplicating chats.
              </li>
            </ul>
            <pre>{'<nav aria-label="Projects">\n  <ProjectList selected={chat.id} />\n</nav>'}</pre>
            <p>{PASSED}</p>
            <p className="r-asked">Check the small window layout too.</p>
            <p className="r-steps" data-now={runs ? "" : undefined}>
              {runs ? <PixelLoader size={12} /> : <Sign name="fold" />}
              {answered ? "Worked for 9.2 s · 1 step" : COMMAND}
            </p>
          </div>
          <div className="r-ask" data-gone={asks ? undefined : runs ? "" : "over"}>
            <p className="r-ask-who" aria-hidden="true">
              <i className="r-dot" />
              Waiting on you
            </p>
            <p className="r-ask-what" aria-hidden="true">
              Run {COMMAND}
            </p>
            <p className="r-ask-ways">
              <span className="r-press">
                <button
                  ref={button}
                  type="button"
                  className="r-pill r-pill-ink"
                  aria-label="Allow once, on the phone"
                  data-hit={hit(play, "allow")}
                  disabled={!ready}
                  tabIndex={asks ? undefined : -1}
                  onFocus={() => {
                    if (locked) wait();
                  }}
                  onClick={allow}
                >
                  Allow once
                </button>
                <Touch play={play} on="allow" />
              </span>
              <span className="r-pill" aria-hidden="true">
                Reject
              </span>
              <noscript>Answering here needs JavaScript.</noscript>
            </p>
          </div>
          <div className="r-reply" data-in={answered ? "" : undefined}>
            <p aria-hidden="true">{ANSWER}</p>
            <p aria-hidden="true">{PASSED}</p>
            <button
              ref={again}
              type="button"
              className="r-pill r-again"
              hidden={!answered}
              onClick={wait}
            >
              <Sign name="again" />
              Ask again
            </button>
          </div>
        </div>
        <div className="r-box" aria-hidden="true">
          <p>{answered ? "Message the agent" : "Add to the queue"}</p>
          <Sign name="photo" />
          {answered ? (
            <span className="r-send">
              <Sign name="send" />
            </span>
          ) : (
            <span className={asks ? "r-pill" : "r-pill r-pill-ink"}>
              <Sign name="stop" />
              Stop
            </span>
          )}
        </div>
      </div>
      <div className="r-lock" data-open={locked ? undefined : ""} aria-hidden="true">
        <Wallpaper />
        <StatusBar time={false} />
        <p className="r-clock">9:41</p>
        <div
          className="r-note"
          ref={note}
          data-in={knocks ? "" : undefined}
          data-hit={hit(play, "note")}
        >
          <span className="r-icon">
            <Ghost still />
          </span>
          <p className="r-duo">
            <b>Make the sidebar easier to scan</b>
            <span>orbit · Claude Code</span>
            <span>Run {COMMAND}</span>
          </p>
          <span className="r-when">now</span>
          <Touch play={play} on="note" />
        </div>
      </div>
      <p className="sr-only" role="status">
        {mine && answered ? `${ANSWER} ${PASSED}` : "A chat waits for you to allow a command."}
      </p>
    </Screen>
  );
}

/* ---------------------------------------------------------------------- pair with a code */

/**
 * A code to look at, not one to scan: the three corners, the small square and the dotted lines
 * every code has, and between them a scatter that is the same on every page.
 */
const SIDE = 29;
const CODE = (() => {
  /** A square of squares: its rim and its middle are dark, what is between them is not. */
  const mark = (x: number, y: number, size: number, core: number) =>
    x >= 0 && y >= 0 && x < size && y < size
      ? x === 0 ||
        y === 0 ||
        x === size - 1 ||
        y === size - 1 ||
        (Math.abs(x - (size - 1) / 2) < core && Math.abs(y - (size - 1) / 2) < core)
      : null;
  const far = SIDE - 7;
  let chance = 7;
  let path = "";
  for (let y = 0; y < SIDE; y += 1)
    for (let x = 0; x < SIDE; x += 1) {
      chance = (chance * 16807) % 2147483647;
      const kept =
        mark(x, y, 7, 2) ??
        mark(x - far, y, 7, 2) ??
        mark(x, y - far, 7, 2) ??
        mark(x - far + 2, y - far + 2, 5, 1);
      const quiet = (x < 8 && (y < 8 || y > far - 2)) || (x > far - 2 && y < 8);
      const dotted = x === 6 || y === 6 ? (x + y) % 2 === 0 : chance % 100 < 48;
      if (kept ?? (!quiet && dotted)) path += `M${x} ${y}h1v1h-1z`;
    }
  return path;
})();

const PAIRING: readonly Moment[] = [
  { name: "aim", ms: 1500 },
  { name: "found", ms: 900 },
  { name: "ask", ms: 1900 },
  ...press("pair", 620),
  { name: "prove", ms: 1900, hand: null },
  { name: "paired", ms: 1900 },
];

const STEPS = ["Reaching the relay", "Proving the code", "Receiving this iPhone’s key"];

const CHATS: readonly {
  readonly group: string;
  readonly rows: readonly {
    readonly agent: AgentBrandId;
    readonly title: string;
    readonly line: string;
    readonly when: string;
    readonly state?: "works" | "asks";
  }[];
}[] = [
  {
    group: "Needs you",
    rows: [
      {
        agent: "claude-code",
        title: "Make the sidebar easier to scan",
        line: "Claude Code · Needs you · orbit",
        when: "now",
        state: "asks",
      },
    ],
  },
  {
    group: "orbit",
    rows: [
      {
        agent: "codex",
        title: "Tighten the hero spacing",
        line: "Codex · Working",
        when: "4m",
        state: "works",
      },
      {
        agent: "claude-code",
        title: "Ship the frame pacing fix",
        line: "Claude Code · Idle",
        when: "1h",
      },
      { agent: "cursor", title: "Update the changelog", line: "Cursor · Idle", when: "3h" },
    ],
  },
  {
    group: "orbit-docs",
    rows: [
      { agent: "codex", title: "Rewrite the queue runbook", line: "Codex · Idle", when: "2d" },
      { agent: "claude-code", title: "Check every link", line: "Claude Code · Idle", when: "2d" },
    ],
  },
];

/** The computer's chats, as the remote page lists them once a phone is paired. */
function Chats() {
  return (
    <div className="r-page r-list">
      <StatusBar />
      <div className="r-top">
        <Ghost still />
        <p className="r-duo">
          <b>Studio</b>
          <span>
            <i />
            Connected
          </span>
        </p>
        <Sign name="more" />
      </div>
      <p className="r-find">Find a chat, project or agent</p>
      {CHATS.map(({ group, rows }) => (
        <div className="r-group" key={group}>
          <p>{group}</p>
          {rows.map(({ agent, title, line, when, state }) => (
            <div className="r-row" key={title}>
              <Tile agent={agent} state={state} />
              <p className="r-duo">
                <b>{title}</b>
                <span data-now={state === "asks" ? "" : undefined}>{line}</span>
              </p>
              <span className="r-when">{when}</span>
            </div>
          ))}
        </div>
      ))}
      <span className="r-pill r-pill-ink r-new">
        <Sign name="plus" />
        New chat
      </span>
    </div>
  );
}

/** The phone sees the code on the computer, asks before it pairs, and has the computer's chats. */
export function PairScreen() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, PAIRING);
  const { since } = play;
  const paired = since("paired");
  return (
    <Screen
      box={box}
      play={play}
      name="pair"
      label="A phone reads the code on the computer, asks whether to pair with it, and then lists its chats."
    >
      <div className="r-under" data-under={paired ? undefined : ""} aria-hidden="true">
        <Chats />
      </div>
      <div className="r-camera" data-gone={paired ? "" : undefined} aria-hidden="true">
        <div className="r-seen" data-still={since("found") ? "" : undefined}>
          <div className="r-dialog">
            <b>Pair a device</b>
            <svg
              viewBox={`-3 -3 ${SIDE + 6} ${SIDE + 6}`}
              shapeRendering="crispEdges"
              aria-hidden="true"
              focusable="false"
            >
              <path d={CODE} />
            </svg>
            <span>
              <i className="r-dot" />
              Waiting for a device to open it
            </span>
          </div>
        </div>
        <span className="r-finder" data-found={since("found") ? "" : undefined}>
          <i />
          <i />
          <i />
          <i />
        </span>
        <span className="r-found" data-in={since("found") ? "" : undefined}>
          <Sign name="check" />
        </span>
        <StatusBar />
        <p className="r-aim">Point at the code in Ghost’s Settings on your computer</p>
        <div
          className="r-sheet"
          data-in={since("ask") ? "" : undefined}
          data-low={since("prove") ? "" : undefined}
        >
          <div className="r-sheet-page" {...due(!since("prove"))}>
            <b>Pair with this computer?</b>
            <p>
              Whoever pairs can read and steer this computer’s chats, and its agents can edit files
              and run commands.
            </p>
            <p>Go on only if you opened this code from your own computer just now.</p>
            <span className="r-pill r-pill-ink" data-hit={hit(play, "pair")}>
              Pair
              <Touch play={play} on="pair" />
            </span>
            <span className="r-pill">Not now</span>
          </div>
          <div className="r-sheet-page" {...due(since("prove"))}>
            <b>Pairing</b>
            {STEPS.map((step, at) => (
              <p className="r-step" key={step} style={nth(at)}>
                <PixelLoader size={16} tempo="thinking" />
                <Sign name="check" />
                {step}
              </p>
            ))}
          </div>
        </div>
      </div>
    </Screen>
  );
}

/* ------------------------------------------------------------------------ link an assistant */

const TELLING: readonly Moment[] = [
  { name: "home", ms: 1000 },
  ...press("bot", 620),
  { name: "chat", ms: 800, hand: null },
  { name: "told", ms: 1200 },
  { name: "sent", ms: 2600 },
  { name: "back", ms: 1900 },
];

/** An assistant's own icon, as large as the sheet has it here. */
function Icon({ bot }: { bot: BotId }) {
  return (
    <span className="r-app-icon">
      <BotMark bot={bot} size={60} lazy />
    </span>
  );
}

const DONE = ["Found the cause", "Fixed it in 2 files", "Reviewed by Claude Code"];

/** An assistant is told of a task on the phone, hands it to Ghost, and hears back. */
export function AssistantScreen() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, TELLING);
  const { since } = play;
  const back = since("back");
  const { ghost } = useAround();
  const heard = play.started && back;
  useEffect(() => {
    if (heard) ghost.current?.celebrate();
  }, [heard, ghost]);
  return (
    <Screen
      box={box}
      play={play}
      name="assistant"
      label="An assistant is asked to fix a test, sends the task to Ghost and hears that it is done."
    >
      <div className="r-home" data-under={since("chat") ? "" : undefined} aria-hidden="true">
        <Wallpaper />
        <StatusBar />
        <div className="r-apps">
          {BOTS.map(({ id, name }) => (
            <span
              className="r-app"
              key={id}
              data-hit={id === "grok" ? hit(play, "bot") : undefined}
            >
              <Icon bot={id} />
              {name}
              {id === "grok" ? <Touch play={play} on="bot" /> : null}
            </span>
          ))}
        </div>
      </div>
      <div className="r-page r-bot" data-in={since("chat") ? "" : undefined} aria-hidden="true">
        <StatusBar />
        <div className="r-bar">
          <Sign name="back" />
          <span className="r-bot-mark">
            <Icon bot="grok" />
          </span>
          <p className="r-duo">
            <b>Grok Bot</b>
            <span>Linked to Ghost</span>
          </p>
        </div>
        <div className="r-bot-talk">
          <p className="r-asked" {...due(since("told"))}>
            Fix the failing test on main.
          </p>
          <p {...due(since("sent"))}>On it. Ghost has the task now.</p>
          <div className="r-task" {...due(since("sent"))}>
            <p className="r-task-head">
              <Ghost still />
              Ghost
              <span>Studio</span>
            </p>
            <div className="r-task-row">
              <Tile agent="codex" state={back ? "idle" : "works"} />
              <p className="r-duo">
                <b>Fix the failing test on main</b>
                <span>{back ? "Codex · Done" : "Codex · On a branch of its own"}</span>
              </p>
            </div>
            <p className="r-task-steps">
              {DONE.map((step, at) => (
                <span key={step} style={nth(at)}>
                  <Sign name="check" />
                  {step}
                </span>
              ))}
            </p>
            <p className="r-task-foot" data-done={back ? "" : undefined}>
              <i />
              <span>{back ? "Pull request ready" : "Working"}</span>
            </p>
          </div>
          <p {...due(back)}>Fixed and reviewed. The pull request is ready.</p>
        </div>
        <div className="r-say">
          Message Grok Bot
          <span className="r-send">
            <Sign name="send" />
          </span>
        </div>
      </div>
    </Screen>
  );
}
