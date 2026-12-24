import { useEffect, useRef, useState } from "react";
import { usePageVisible, useReducedMotion, useWellInView } from "../motion";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";
import { Story, StoryCard } from "./Story";
import { type Moment, part, Scene, usePlay } from "./scene";
import { errand } from "./Thread";

const ASKED = "Does the sidebar still hold up in a small window?";
const COMMAND = "pnpm test --filter desktop";
const ANSWER = "The small window holds up. Both tests pass.";

/** The chat's end, the same on the computer and on the phone. */
function Turn({ answered }: { answered: boolean }) {
  return (
    <>
      <p className="app-asked">{ASKED}</p>
      <div className="app-work">
        <p className="app-step">
          <Glyph name="file" />
          <span>Read 4 files</span>
        </p>
        <p className="app-step" {...part(answered)}>
          <Glyph name="terminal" />
          <span className="mono">{COMMAND}</span>
          <span className="app-step-meta" data-tone="good">
            2 passed
          </span>
        </p>
      </div>
      <p className="app-answer" {...part(answered)}>
        {ANSWER}
      </p>
    </>
  );
}

/**
 * One chat, on the computer and on a phone, waiting for the same answer. Allow once is pressed on
 * the phone, the page's ghost carries the answer over to the computer, and both go on. It plays
 * once by itself when it is well on screen, and whenever the button on the phone is pressed; where
 * motion is not welcome a press shows the answer at once.
 */
function AnswerScene() {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLParagraphElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<"asking" | "carried" | "answered">("asking");
  const [played, setPlayed] = useState(false);
  /** Without scripts the button can answer nothing, and says so. */
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const near = useWellInView(box, 0.75);
  const answered = state === "answered";

  const allow = () => {
    setPlayed(true);
    if (state === "carried") return;
    if (answered) return setState("asking");
    // On a narrow page the computer's card is behind the phone: the answer goes to its chat.
    const to = card.current?.getClientRects().length ? card.current : chat.current;
    if (reduced || !button.current || !to) return setState("answered");
    setState("carried");
    errand(button.current, to).then(() => setState("answered"));
  };
  // The button that was pressed goes with its question; the keyboard goes on to the next one.
  useEffect(() => {
    if (answered && document.activeElement === button.current) again.current?.focus();
  }, [answered]);
  const allowed = useRef(allow);
  allowed.current = allow;
  useEffect(() => {
    if (!near || !visible || played || reduced) return;
    const timer = setTimeout(() => allowed.current(), 1900);
    return () => clearTimeout(timer);
  }, [near, visible, played, reduced]);

  return (
    <div className="ui scene answer" ref={box} data-started="" data-state={state}>
      <div className="app-pane answer-pane" aria-hidden="true">
        <p className="app-title" ref={chat}>
          <span>Check the small window</span>
          <span className="app-where">storefront</span>
        </p>
        <div className="app-turn">
          <Turn answered={answered} />
        </div>
        <div className="answer-ask" ref={card} data-gone={answered ? "" : undefined}>
          <p>Claude Code wants to run a command</p>
          <p className="mono">{COMMAND}</p>
          <p className="answer-actions">
            <span className="ui-pill">Deny</span>
            <span className="ui-pill ui-pill-ink">Allow once</span>
          </p>
        </div>
      </div>
      <div className="phone">
        <div className="phone-screen">
          <p className="phone-bar" aria-hidden="true">
            <span>9:41</span>
            <i />
          </p>
          <p className="app-title" aria-hidden="true">
            <Glyph name="left" />
            <span>Check the small window</span>
          </p>
          <div className="app-turn" aria-hidden="true">
            <Turn answered={answered} />
          </div>
          <div className="answer-ask" data-gone={answered ? "" : undefined}>
            <p aria-hidden="true">Claude Code wants to run a command</p>
            <p className="mono" aria-hidden="true">
              {COMMAND}
            </p>
            <button
              ref={button}
              type="button"
              className="ui-pill ui-pill-ink"
              aria-label="Allow once, on the phone"
              data-hit={state === "carried" ? "" : undefined}
              disabled={!ready}
              onClick={allow}
            >
              Allow once
            </button>
            <span className="ui-pill" aria-hidden="true">
              Deny
            </span>
          </div>
          <button
            ref={again}
            type="button"
            className="answer-again"
            hidden={!answered}
            onClick={allow}
          >
            <Glyph name="replay" />
            Ask again
          </button>
        </div>
      </div>
      <p className="sr-only" role="status">
        {answered ? ANSWER : "A chat waits for you to allow a command."}
      </p>
    </div>
  );
}

/** A code to look at, not one to scan: three corners and a scatter of modules that never changes. */
const CODE = (() => {
  const side = 21;
  const corner = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < 7 && y < 7
      ? x === 0 || y === 0 || x === 6 || y === 6 || (x > 1 && x < 5 && y > 1 && y < 5)
      : null;
  let path = "";
  for (let y = 0; y < side; y += 1)
    for (let x = 0; x < side; x += 1) {
      const kept = corner(x, y) ?? corner(x - 14, y) ?? corner(x, y - 14);
      const quiet = (x < 8 && y < 8) || (x > 12 && y < 8) || (x < 8 && y > 12);
      if (kept ?? (!quiet && (x * 7 + y * 13 + ((x * y) % 5) * 3) % 5 < 2))
        path += `M${x} ${y}h1v1h-1z`;
    }
  return path;
})();

const PAIRED: readonly Moment[] = [
  { name: "code", ms: 1100 },
  { name: "scan", ms: 1300 },
  { name: "paired", ms: 900 },
];
function PairScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, PAIRED);
  return (
    <Scene box={box} play={play} className="pair" label="A code on the computer, read by a phone.">
      <div
        className="pair-code"
        aria-hidden="true"
        data-scan={play.during("scan", "paired") ? "" : undefined}
      >
        <svg viewBox="0 0 21 21" aria-hidden="true" focusable="false">
          <path d={CODE} />
        </svg>
        <i />
      </div>
      <p className="pair-said" aria-hidden="true" {...part(play.since("paired"))}>
        <Glyph name="check" />
        Phone paired
      </p>
    </Scene>
  );
}

const SENT: readonly Moment[] = [
  { name: "out", ms: 1200 },
  { name: "over", ms: 1200 },
  { name: "there", ms: 600 },
];
/** A line out from the computer to the relay, and on to the phone. The relay sees only cipher. */
function RelayScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, SENT);
  return (
    <Scene
      box={box}
      play={play}
      className="relay"
      label="A message leaves the computer sealed, passes the relay unread and opens on the phone."
    >
      <div className="relay-way" aria-hidden="true">
        <p>
          <span className="relay-end">Your computer</span>
          <span className="relay-text">Both tests pass.</span>
        </p>
        <p className="relay-middle">
          <span className="relay-end">Relay</span>
          <span className="relay-text mono" {...part(play.since("over"))}>
            k7Qx 2mVb 9dTf
          </span>
        </p>
        <p>
          <span className="relay-end">Your phone</span>
          <span className="relay-text" {...part(play.since("there"))}>
            Both tests pass.
          </span>
        </p>
      </div>
    </Scene>
  );
}

const TOLD: readonly Moment[] = [
  { name: "ask", ms: 1100 },
  { name: "work", ms: 1700 },
  { name: "back", ms: 700 },
];
function AssistantScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, TOLD);
  return (
    <Scene
      box={box}
      play={play}
      className="told"
      label="An assistant sends Ghost a task and hears back that it is done."
    >
      <div aria-hidden="true">
        <p className="app-asked">Fix the failing test on main.</p>
        <p className="told-work" {...part(play.since("work"))}>
          <SpriteMark agent="codex" size={18} />
          On a branch of its own
        </p>
        <p className="told-back" {...part(play.since("back"))}>
          <Glyph name="check" />
          Fixed and reviewed. The pull request is ready.
        </p>
      </div>
    </Scene>
  );
}

export function RemoteStory() {
  return (
    <Story
      id="remote"
      title="Review the work from anywhere."
      lead="Answer a request on your phone while your agents keep working on your computer. Use Ghost for iPhone or a browser. Remote access needs a free Ghost account, made in the app."
      perch="right"
      stage={<AnswerScene />}
    >
      <StoryCard
        id="pairing"
        title="Pair your phone with a code"
        text="Scan the code or open the link in a browser. It works once, for ten minutes."
      >
        <PairScene />
      </StoryCard>
      <StoryCard
        title="An outbound connection"
        text="Ghost connects to the relay. Your phone session stays encrypted end to end."
      >
        <RelayScene />
      </StoryCard>
      <StoryCard
        title="Link an assistant"
        text="Grok Bot, Muse, Hermes and OpenClaw can send tasks to Ghost and receive the results."
      >
        <AssistantScene />
      </StoryCard>
    </Story>
  );
}
