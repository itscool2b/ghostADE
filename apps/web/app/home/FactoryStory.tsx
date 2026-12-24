import type { AgentBrandId } from "@ghost/ui";
import { type CSSProperties, useRef } from "react";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";
import { Story, StoryCard } from "./Story";
import { type Moment, part, press, Scene, Typed, usePlay } from "./scene";

const GOAL = "Move billing to a new queue with no downtime.";
const LANES = ["To do", "Doing", "Review", "Done"];

/** Where a task is, moment by moment: its lane, and its place in it. */
type Way = readonly (readonly [lane: number, slot: number])[];
const TASKS: readonly { title: string; agent?: AgentBrandId; way: Way }[] = [
  {
    title: "List every producer and consumer of the old queue",
    agent: "claude-code",
    way: [
      [0, 0],
      [1, 0],
      [3, 0],
    ],
  },
  {
    title: "Contract tests for the new queue’s producers",
    agent: "codex",
    way: [
      [0, 1],
      [1, 1],
      [1, 0],
    ],
  },
  {
    title: "Rewrite the queue runbook",
    agent: "grok",
    way: [
      [0, 2],
      [1, 2],
      [2, 0],
    ],
  },
  {
    title: "Cut the consumers over behind a flag",
    way: [
      [0, 3],
      [0, 0],
      [0, 0],
    ],
  },
  {
    title: "Delete the old queue’s configuration",
    way: [
      [0, 4],
      [0, 1],
      [0, 1],
    ],
  },
];

const MOMENTS: readonly Moment[] = [
  { name: "empty", ms: 500 },
  { name: "type", ms: 2000 },
  ...press("start", 700),
  { name: "sent", ms: 600, hand: null },
  { name: "dealt", ms: 1700 },
  { name: "taken", ms: 1900 },
  { name: "moved", ms: 1500, cheer: true },
];

/** One goal, dealt out as tasks that go on to their lanes. */
function BoardScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, MOMENTS, { share: 0.6 });
  const { since } = play;
  const step = since("moved") ? 2 : since("taken") ? 1 : 0;
  const said = since("moved")
    ? "One is done and one is ready for you to review."
    : since("taken")
      ? "Three agents have each taken one, on its own branch."
      : "The coordinator split it into five tasks.";
  const count = (lane: number) =>
    since("dealt") ? TASKS.filter(({ way }) => way[step]?.[0] === lane).length : 0;
  return (
    <Scene
      box={box}
      play={play}
      className="board"
      label="One goal typed into Software Factory becomes five tasks on a board: two to do, Codex doing one, one from Grok Build to review and one of Claude Code’s done."
    >
      <div className="board-goal" aria-hidden="true">
        <p>
          <span className="app-hint" data-gone={since("type") ? "" : undefined}>
            What should the team work on?
          </span>
          <Typed on={since("type")}>{GOAL}</Typed>
        </p>
        <span className={since("sent") ? "ui-pill" : "ui-pill ui-pill-ink"} data-hand="start">
          {since("sent") ? "Pause" : "Start"}
        </span>
      </div>
      <p className="board-said" aria-hidden="true" {...part(since("dealt"))}>
        <span key={said}>{said}</span>
      </p>
      <div className="board-lanes" aria-hidden="true">
        {LANES.map((lane, index) => (
          <p key={lane}>
            {lane}
            <span>{count(index) || ""}</span>
          </p>
        ))}
        {TASKS.map(({ title, agent, way }, index) => {
          const [lane, slot] = way[step] ?? [0, 0];
          return (
            <div
              className="board-task"
              key={title}
              data-dealt={since("dealt") ? "" : undefined}
              data-done={lane === 3 ? "" : undefined}
              style={{ "--lane": lane, "--slot": slot, "--i": index } as CSSProperties}
            >
              <p>{title}</p>
              <p className="board-who">
                {agent && (
                  <span data-in={since("taken") ? "" : undefined}>
                    <SpriteMark agent={agent} size={18} />
                  </span>
                )}
                <span className="board-lane">{LANES[lane]}</span>
                {lane === 3 && <Glyph name="check" />}
              </p>
            </div>
          );
        })}
      </div>
    </Scene>
  );
}

const ROUTES: readonly { kind: string; agent: AgentBrandId; name: string; own: boolean }[] = [
  { kind: "Implementation", agent: "claude-code", name: "Claude Code", own: true },
  { kind: "Design", agent: "codex", name: "Codex", own: true },
  { kind: "Infrastructure", agent: "codex", name: "Codex", own: true },
  { kind: "Writing", agent: "grok", name: "Grok Build", own: false },
];
const ROUTED: readonly Moment[] = [
  ...ROUTES.map((_, index) => ({ name: `route-${index}`, ms: 480 })),
  { name: "end", ms: 400 },
];

/** What each kind of work runs on: three rules of the person's, one pick of Ghost's. */
function RoutesScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, ROUTED);
  return (
    <Scene
      box={box}
      play={play}
      className="routing"
      label="Implementation runs on Claude Code, design and infrastructure on Codex, each by a rule. Ghost picked Grok Build for writing."
    >
      {ROUTES.map(({ kind, agent, name, own }, index) => (
        <p key={kind} aria-hidden="true">
          <span>{kind}</span>
          <span className="routing-who" {...part(play.since(`route-${index}`))}>
            <SpriteMark agent={agent} size={20} />
            {name}
            <span className="routing-why">{own ? "Your rule" : "Ghost’s pick"}</span>
          </span>
        </p>
      ))}
    </Scene>
  );
}

const REPORT = [
  { done: true, text: "Rewrote the rollback steps" },
  { done: true, text: "Checked each one against staging" },
  { done: false, text: "The diagram needs the final topic names" },
];
const REPORTED: readonly Moment[] = [
  { name: "line-0", ms: 600 },
  { name: "line-1", ms: 600 },
  { name: "line-2", ms: 1100 },
  ...press("queue"),
  { name: "queued", ms: 700, hand: null },
];

/** What a worker says when it is through, and what is still missing. */
function ReportScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, REPORTED);
  const { since } = play;
  return (
    <Scene
      box={box}
      play={play}
      className="report"
      label="Grok Build reports on the runbook: the steps are written and checked, the diagram is still missing. It is queued for later."
    >
      <div className="report-card" aria-hidden="true">
        <p className="report-head">
          <SpriteMark agent="grok" size={22} />
          Rewrite the queue runbook
        </p>
        {REPORT.map(({ done, text }, index) => (
          <p key={text} className="report-line" {...part(since(`line-${index}`))}>
            <i data-done={done ? "" : undefined}>{done && <Glyph name="check" />}</i>
            {text}
          </p>
        ))}
        <p className="report-actions">
          <span className="ui-pill">Ask for a revision</span>
          <span
            className="ui-pill"
            data-hand="queue"
            data-chosen={since("queued") ? "" : undefined}
          >
            {since("queued") ? "Queued for later" : "Queue for later"}
          </span>
        </p>
      </div>
    </Scene>
  );
}

export function FactoryStory() {
  return (
    <Story
      id="factory"
      title="Put your agents to work together."
      lead="Give Software Factory one goal. A coordinator splits it into tasks, and you decide what’s ready. It’s an experiment: turn it on in Settings under Experiments."
      perch="left"
      stage={<BoardScene />}
    >
      <StoryCard
        id="routes"
        title="Match each task to an agent."
        text="Choose an agent and model for each kind of work, or let Ghost balance cost and quality."
      >
        <RoutesScene />
      </StoryCard>
      <StoryCard
        id="report"
        title="Read what’s left."
        text="Every worker reports what it did and what is missing. Ask for a revision or queue it for later."
      >
        <ReportScene />
      </StoryCard>
    </Story>
  );
}
