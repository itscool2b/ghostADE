import type { AgentBrandId } from "@ghost/ui";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";
import { Story, StoryCard } from "./Story";
import { type Moment, part, press, Scene, Typed, usePlay } from "./scene";

/** The agents in the menu: the one that is answering, then those that could take over. */
const MENU: readonly { agent: AgentBrandId; name: string }[] = [
  { agent: "claude-code", name: "Claude Code" },
  { agent: "codex", name: "Codex" },
  { agent: "cursor", name: "Cursor" },
  { agent: "opencode", name: "OpenCode" },
  { agent: "pi", name: "Pi" },
];

const NEXT = "Now cover refunds, and run the tests.";

const MOMENTS: readonly Moment[] = [
  { name: "stand", ms: 900 },
  ...press("codex", 900),
  { name: "chosen", ms: 1500 },
  { name: "type", ms: 1700, hand: null },
  { name: "send", ms: 800 },
  { name: "read", ms: 1000 },
  { name: "test", ms: 1400 },
  { name: "answer", ms: 1200, cheer: true },
];

/**
 * What a part says of the agent that takes the next turn, once for each agent in the menu. The
 * stylesheet shows the one whose radio is pressed, so choosing works without scripts too.
 */
function Next({ children }: { children: (name: string, agent: AgentBrandId) => ReactNode }) {
  return (
    <span className="next">
      {MENU.map(({ agent, name }) => (
        <span key={agent} data-is={agent}>
          {children(name, agent)}
        </span>
      ))}
    </span>
  );
}

/** A chat that Claude Code has answered, and the menu that says who takes its next turn. */
function HandoffScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, MOMENTS, { share: 0.75 });
  const { since, during, started, beat } = play;
  /** Someone chose for themselves: the scene goes on with theirs. */
  const [picked, setPicked] = useState(false);
  const chosen = since("chosen");

  // Played by itself, the chat begins with the agent it has and the hand picks Codex.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A replay goes back to the first one.
  useEffect(() => {
    if (!started || picked) return;
    const wanted = chosen ? "codex" : "claude-code";
    const radio = box.current?.querySelector<HTMLInputElement>(`input[value="${wanted}"]`);
    if (radio) radio.checked = true;
  }, [started, picked, chosen, beat === 0]);

  return (
    <Scene
      box={box}
      play={{
        ...play,
        // Someone who chose needs no hand to do it for them.
        on: picked ? null : play.on,
        replay: () => {
          setPicked(false);
          play.replay();
        },
      }}
      className="handoff"
      label="A chat in Ghost. Claude Code added store credit to a checkout. Another agent is chosen for the next turn, gets a handoff with the message, covers refunds and runs the tests."
    >
      <div className="app-pane handoff-pane" aria-hidden="true">
        <p className="app-title">
          <span>Pay with store credit</span>
          <span className="app-where">storefront</span>
        </p>
        <div className="app-turn">
          <p className="app-asked">Let people pay with store credit.</p>
          <p className="app-step">
            <SpriteMark agent="claude-code" size={18} />
            <span>Edited src/checkout.ts and 2 more</span>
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
              <Next>{(_, agent) => <SpriteMark agent={agent} size={18} />}</Next>
              <span>Read the handoff: 1 decision, 3 changed files</span>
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
                  <SpriteMark agent={agent} size={16} />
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
                    <SpriteMark agent={agent} size={16} />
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
      <div className="handoff-menu" role="radiogroup" aria-label="Who takes the next turn">
        {MENU.map(({ agent, name }, index) => (
          <label key={agent} data-hand={agent} style={{ "--i": index } as CSSProperties}>
            <input
              className="sr-only"
              type="radio"
              name="next"
              value={agent}
              defaultChecked={agent === "codex"}
              onChange={() => {
                setPicked(true);
                play.playFrom("chosen");
              }}
            />
            <SpriteMark agent={agent} size={28} />
            <span>{name}</span>
            <Glyph name="check" />
          </label>
        ))}
      </div>
    </Scene>
  );
}

const PLAN = [
  "Keep credit in its own ledger",
  "Use it before the card",
  "Give it back on a refund",
];
const PLANNED: readonly Moment[] = [
  { name: "one", ms: 600 },
  { name: "two", ms: 500 },
  { name: "three", ms: 900 },
  ...press("accept"),
  { name: "accepted", ms: 700, hand: null },
  { name: "build", ms: 900 },
];

/** A plan one agent wrote, accepted and built by another. */
function PlanScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, PLANNED);
  const { since } = play;
  return (
    <Scene
      box={box}
      play={play}
      className="planned"
      label="A plan Codex wrote, accepted and built with Claude Code."
    >
      <div className="plan-sheet" aria-hidden="true">
        <p className="plan-head">
          <SpriteMark agent="codex" size={22} />
          Plan
        </p>
        <ol>
          {PLAN.map((line, index) => (
            <li key={line} {...part(since(["one", "two", "three"][index] ?? "one"))}>
              {line}
            </li>
          ))}
        </ol>
        <p className="ui-pill ui-pill-ink" data-hand="accept">
          Accept and build with Claude Code
        </p>
      </div>
      <div className="plan-build" aria-hidden="true" {...part(since("accepted"))}>
        <SpriteMark agent="claude-code" size={22} />
        <span>Building</span>
        <span className="ui-meter">
          <i style={{ scale: `${since("build") ? 1 : 0.12} 1` }} />
        </span>
      </div>
    </Scene>
  );
}

const LIMITED: readonly Moment[] = [
  { name: "near", ms: 900 },
  { name: "full", ms: 1500 },
  ...press("other"),
  { name: "switched", ms: 1100, hand: null },
  { name: "goes-on", ms: 900 },
];

/** An account at its limit makes way for the other, and the chat goes on. */
function LimitScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, LIMITED);
  const { since } = play;
  const switched = since("switched");
  const accounts = [
    { name: "Work", used: since("full") ? 1 : 0.93, on: !switched, hand: undefined },
    { name: "Personal", used: 0.12, on: switched, hand: "other" },
  ];
  return (
    <Scene
      box={box}
      play={play}
      className="limit"
      label="A Claude account reaches its limit. The other one is chosen, and the chat goes on."
    >
      <div className="limit-accounts" aria-hidden="true">
        {accounts.map(({ name, used, on, hand }) => (
          <p key={name} data-chosen={on ? "" : undefined} data-hand={hand}>
            <SpriteMark agent="claude-code" size={22} />
            <span>{name}</span>
            <span className="limit-used">{Math.round(used * 100)}%</span>
            <span className="ui-meter" data-full={used === 1 ? "" : undefined}>
              <i style={{ scale: `${used} 1` }} />
            </span>
          </p>
        ))}
      </div>
      <p className="limit-said" aria-hidden="true" {...part(since("goes-on"))}>
        <Glyph name="check" />
        Picking up where Claude Code stopped
      </p>
    </Scene>
  );
}

export function HandoffStory() {
  return (
    <Story
      id="handoff"
      title="Switch agents without starting over."
      lead="Choose who takes the next turn. Your messages, commands and edits go with you."
      perch="right"
      stage={<HandoffScene />}
    >
      <StoryCard
        id="switching"
        title="Plan with Codex. Build with Claude."
        text="Preview the handoff before it goes with your next message."
      >
        <PlanScene />
      </StoryCard>
      <StoryCard
        title="Reached a usage limit?"
        text="Switch accounts and pick up where Claude Code stopped."
      >
        <LimitScene />
      </StoryCard>
    </Story>
  );
}
