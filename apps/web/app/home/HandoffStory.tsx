import type { AgentBrandId } from "@ghost/ui";
import { PixelLoader } from "@ghost/ui/graphite";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { type Chapter, keys, useChapter } from "./Chapters";
import { Glyph } from "./Glyph";
import { Split } from "./Split";
import { SpriteMark } from "./Sprite";
import { type Moment, part, press, Scene, Typed, usePlay } from "./scene";

/** The agents that could take the next turn: the one that is answering comes first. */
const DOCK: readonly { agent: AgentBrandId; name: string; short?: string }[] = [
  { agent: "claude-code", name: "Claude Code", short: "Claude" },
  { agent: "codex", name: "Codex" },
  { agent: "cursor", name: "Cursor" },
  { agent: "opencode", name: "OpenCode" },
  { agent: "pi", name: "Pi" },
];

const NEXT = "Now cover refunds, and run the tests.";

const HANDED: readonly Moment[] = [
  { name: "stand", ms: 1100 },
  ...press("codex", 900),
  { name: "chosen", ms: 1300 },
  { name: "type", ms: 1600, hand: null },
  { name: "send", ms: 800 },
  { name: "read", ms: 900 },
  { name: "test", ms: 1200 },
  { name: "answer", ms: 900, cheer: true },
];

/**
 * What a part says of the agent that takes the next turn, once for each agent in the dock. The
 * stylesheet shows the one whose radio is pressed, so choosing works without scripts too.
 */
function Next({ children }: { children: (name: string, agent: AgentBrandId) => ReactNode }) {
  return (
    <span className="next">
      {DOCK.map(({ agent, name }) => (
        <span key={agent} data-is={agent}>
          {children(name, agent)}
        </span>
      ))}
    </span>
  );
}

/** A chat that Claude Code has answered, and the dock that says who takes its next turn. */
function NextScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, HANDED);
  const { since, during } = play;
  const chapter = useChapter();
  /** Someone chose for themselves: the scene goes on with theirs. */
  const [picked, setPicked] = useState(false);
  const chosen = since("chosen");
  const [first] = useState<AgentBrandId>(chosen ? "codex" : "claude-code");

  // Played by itself, the chat begins with the agent it has and the hand picks Codex.
  useLayoutEffect(() => {
    if (picked) return;
    const wanted = chosen ? "codex" : "claude-code";
    const radio = box.current?.querySelector<HTMLInputElement>(`input[value="${wanted}"]`);
    if (radio) radio.checked = true;
  }, [picked, chosen]);

  return (
    <Scene
      box={box}
      // Someone who chose needs no hand to do it for them.
      play={picked ? { ...play, on: null } : play}
      className="sheets handoff"
      label="A chat in Ghost. Claude Code added store credit to a checkout. Another agent is chosen for the next turn, gets a handoff with the message, covers refunds and runs the tests."
    >
      <div className="sheet handoff-chat" aria-hidden="true">
        <p className="app-title">
          <span>Pay with store credit</span>
          <span className="app-where">storefront</span>
        </p>
        <div className="app-turn">
          <p className="app-asked">Let people pay with store credit.</p>
          <p className="app-step">
            <SpriteMark agent="claude-code" size={20} />
            <span>
              Edited src/checkout.ts<span className="wide"> and 2 more</span>
            </span>
            <span className="app-step-meta">
              <b data-tone="good">+84</b> <b data-tone="bad">−12</b>
            </span>
          </p>
          <p className="app-answer">Done. Credit is used first, and the card pays the rest.</p>
          <p className="handoff-line" {...part(since("send"))}>
            <span>
              <Next>{(name) => `Handoff to ${name}`}</Next>
            </span>
          </p>
          <p className="app-asked" {...part(since("send"))}>
            {NEXT}
          </p>
          <div className="app-work">
            <p className="app-step handoff-only" {...part(since("read"))}>
              <Next>{(_, agent) => <SpriteMark agent={agent} size={20} />}</Next>
              <span>
                Read the handoff: <span className="wide">1 decision, </span>3 changed files
              </span>
            </p>
            <p className="app-step" {...part(since("test"))}>
              <Glyph name="terminal" />
              <span className="mono">pnpm test refunds</span>
              <span className="app-step-meta" data-tone="good">
                9 passed
              </span>
            </p>
          </div>
          <p className="app-answer" {...part(since("answer"))}>
            A refund gives the credit back first. All 9 tests pass.
          </p>
        </div>
        <div className="app-box">
          <p className="handoff-strip" data-in={during("chosen", "send") ? "" : undefined}>
            <Next>
              {(name, agent) => (
                <>
                  <SpriteMark agent={agent} size={18} />
                  Next message includes a handoff to {name}
                </>
              )}
            </Next>
            <span className="handoff-strip-end">Preview</span>
            <span>Undo</span>
          </p>
          <p className="app-field">
            <span className="app-hint" data-gone={during("type", "send") ? "" : undefined}>
              Message <Next>{(name) => name}</Next>
            </span>
            <Typed on={during("type", "send")}>{NEXT}</Typed>
          </p>
          <p className="app-tools">
            <Glyph name="plus" />
            <Glyph name="shield" />
            <span className="app-tools-text">Ask for approval</span>
            <span className="app-agent">
              <Next>
                {(name, agent) => (
                  <>
                    <SpriteMark agent={agent} size={18} />
                    {name}
                  </>
                )}
              </Next>
              <Glyph name="chevron" />
            </span>
            <span className="app-send">
              <Glyph name={during("send", "answer") ? "stop" : "up"} />
            </span>
          </p>
        </div>
      </div>
      <div className="sheet dock" role="radiogroup" aria-label="Who takes the next turn" {...keys}>
        {DOCK.map(({ agent, name, short = name }) => (
          <label key={agent} data-hand={agent} data-grip="0.66 0.42">
            <input
              className="sr-only"
              type="radio"
              name="next"
              value={agent}
              defaultChecked={agent === first}
              // A press and the arrow keys are both a click. It is no change when that agent was
              // chosen already, and React does not hear of one the scene itself has made.
              onClick={() => {
                setPicked(true);
                chapter?.hold();
                play.playFrom("chosen");
              }}
            />
            <SpriteMark agent={agent} size={30} />
            <span>
              {short}
              <span>{name.slice(short.length)}</span>
            </span>
          </label>
        ))}
      </div>
    </Scene>
  );
}

const PLAN = [
  { step: "Keep credit in its own ledger", where: "src/ledger.ts" },
  { step: "Use it before the card", where: "src/checkout.ts" },
  { step: "Give it back on a refund", where: "src/refunds.ts" },
];
const PLANNED: readonly Moment[] = [
  { name: "plan", ms: 500 },
  { name: "step-0", ms: 420 },
  { name: "step-1", ms: 420 },
  { name: "step-2", ms: 1000 },
  ...press("accept"),
  { name: "accepted", ms: 900, hand: null },
  { name: "built-0", ms: 800 },
  { name: "built-1", ms: 800 },
  { name: "built-2", ms: 900, cheer: true },
];
const ROLES: readonly { role: string; agent: AgentBrandId; name: string }[] = [
  { role: "Plan with", agent: "codex", name: "Codex" },
  { role: "Build with", agent: "claude-code", name: "Claude Code" },
];

/** A plan one agent wrote, accepted, and built by another step by step. */
function PlanScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, PLANNED);
  const { since } = play;
  const accepted = since("accepted");
  const built = PLAN.filter((_, at) => since(`built-${at}`)).length;
  return (
    <Scene
      box={box}
      play={play}
      className="sheets planned"
      label="Codex writes a plan with three steps. It is accepted, and Claude Code builds them one after another."
    >
      <div className="sheet" aria-hidden="true">
        <p className="sheet-head">
          <SpriteMark agent="codex" size={24} />
          <b>Codex’s plan</b>
          <span className="state">storefront</span>
        </p>
        <ol className="rows">
          {PLAN.map(({ step, where }, at) => (
            <li key={step} {...part(since(`step-${at}`))}>
              <i className="tick" data-done={since(`built-${at}`) ? "" : undefined}>
                <b>{at + 1}</b>
                <Glyph name="check" />
              </i>
              <span className="duo">
                <b>{step}</b>
                <span className="mono">{where}</span>
              </span>
            </li>
          ))}
        </ol>
        <p className="planned-end">
          <span className="ui-pill" data-gone={accepted ? "" : undefined}>
            Request changes
          </span>
          <span
            className="ui-pill ui-pill-ink"
            data-hand="accept"
            data-gone={accepted ? "" : undefined}
          >
            Accept and build<span className="wide">&nbsp;with Claude Code</span>
          </span>
          <span className="planned-built" {...part(accepted)}>
            <span className="ui-meter">
              <i style={{ scale: `${0.06 + (built / PLAN.length) * 0.94} 1` }} />
            </span>
            {built} of {PLAN.length} built
          </span>
        </p>
      </div>
      <div className="sheet roles" aria-hidden="true">
        {ROLES.map(({ role, agent, name }, at) => (
          <p key={role} data-chosen={accepted === (at === 1) ? "" : undefined}>
            <SpriteMark agent={agent} size={30} />
            <span className="duo">
              {role}
              <b>{name}</b>
            </span>
          </p>
        ))}
      </div>
    </Scene>
  );
}

const LIMITED: readonly Moment[] = [
  { name: "near", ms: 800 },
  { name: "full", ms: 900 },
  { name: "asked", ms: 1100 },
  ...press("personal"),
  { name: "moved", ms: 1300, hand: null },
  { name: "goes-on", ms: 1200, cheer: true },
];

/** An account at its limit makes way for the other, and the message it stopped goes on. */
function LimitScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, LIMITED);
  const { since } = play;
  const moved = since("moved");
  const waits = since("full") && !moved;
  const accounts = [
    { name: "Work", used: since("full") ? 1 : 0.93, on: !moved },
    { name: "Personal", used: 0.12, on: moved },
  ];
  return (
    <Scene
      box={box}
      play={play}
      className="sheets limit"
      label="Claude Code reaches the usage limit of one account. Continue on Personal is pressed, and the message that was waiting goes on."
    >
      <div className="sheet" aria-hidden="true">
        <p className="sheet-head">
          <SpriteMark agent="claude-code" size={24} />
          <b>Claude Code</b>
          <span className="state">2 accounts</span>
        </p>
        <div className="limit-accounts">
          {accounts.map(({ name, used, on }) => (
            <p key={name} data-chosen={on ? "" : undefined}>
              <b>{name}</b>
              <span>{Math.round(used * 100)}% used</span>
              <span className="ui-meter" data-full={used === 1 ? "" : undefined}>
                <i style={{ scale: `${used} 1` }} />
              </span>
            </p>
          ))}
        </div>
        <div className="limit-card" {...part(since("asked"))}>
          <p>You’ve reached your usage limit.</p>
          <p>It resets at 4:00 PM. Your other account can go on now.</p>
          <p className="limit-ways">
            <span
              className={moved ? "ui-pill" : "ui-pill ui-pill-ink"}
              data-hand="personal"
              data-chosen={moved ? "" : undefined}
            >
              Continue on Personal
            </span>
            <span className="ui-pill">Continue with Codex</span>
          </p>
        </div>
      </div>
      <div className="sheet limit-held" aria-hidden="true">
        <i className="limit-state" data-waits={waits ? "" : undefined}>
          {waits ? <Glyph name="pause" /> : <PixelLoader size={26} />}
        </i>
        <p className="duo">
          <b>
            Now cover refunds<span className="wide">, and run the tests</span>.
          </b>
          <span key={`${waits}${moved}`}>
            {moved ? "Going on where it stopped" : waits ? "Waiting for an account" : "Working"}
          </span>
        </p>
      </div>
    </Scene>
  );
}

const CHAPTERS: readonly Chapter[] = [
  {
    name: "next",
    title: "Hand over the next turn.",
    text: "Preview the handoff before it goes with your next message.",
    scene: <NextScene />,
  },
  {
    name: "plan",
    id: "switching",
    title: "Plan with Codex. Build with Claude.",
    text: "Read the plan, ask for changes and accept it. The other agent builds it.",
    scene: <PlanScene />,
  },
  {
    name: "limit",
    title: "Reached a usage limit?",
    text: "Switch accounts and pick up where Claude Code stopped.",
    scene: <LimitScene />,
  },
];

export function HandoffStory() {
  return (
    <Split
      id="handoff"
      title="Switch agents without starting over."
      lead="Choose who takes the next turn. Your messages, commands and edits go with you."
      chapters={CHAPTERS}
    />
  );
}
