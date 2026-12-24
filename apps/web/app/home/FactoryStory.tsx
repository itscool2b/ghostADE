import type { AgentBrandId } from "@ghost/ui";
import { type CSSProperties, useRef } from "react";
import type { Chapter } from "./Chapters";
import { Glyph } from "./Glyph";
import { Split } from "./Split";
import { SpriteMark } from "./Sprite";
import { type Moment, part, press, Scene, Typed, usePlay } from "./scene";

const GOAL = "Move billing to a new queue with no downtime.";
const LANES = ["To do", "Doing", "Review", "Done"];

/**
 * Where a task is, step by step: its lane, its place in it, and how long it waits to go there, in
 * ms. Every place is free by the time a task comes to it, and so is the way to it: a card goes over
 * to its lane first and up in it after that (scenes.css), so none is ever seen over another.
 */
type Way = readonly (readonly [lane: number, slot: number, wait: number])[];
const TASKS: readonly { title: string; agent?: AgentBrandId; late?: boolean; way: Way }[] = [
  {
    title: "Map the old queue",
    agent: "claude-code",
    way: [
      [0, 0, 0],
      [1, 0, 0],
      [3, 0, 0],
    ],
  },
  {
    title: "Test both queues",
    agent: "codex",
    way: [
      [0, 1, 170],
      [1, 1, 110],
      [1, 1, 0],
    ],
  },
  {
    title: "Rewrite the runbook",
    agent: "grok",
    way: [
      [0, 2, 340],
      [1, 2, 220],
      [2, 0, 320],
    ],
  },
  // These two come once the first three are taken and their places are free.
  {
    title: "Move the producers",
    agent: "cursor",
    late: true,
    way: [
      [0, 0, 0],
      [0, 0, 620],
      [1, 0, 200],
    ],
  },
  {
    title: "Delete the old queue",
    late: true,
    way: [
      [0, 1, 0],
      [0, 1, 790],
      [0, 0, 260],
    ],
  },
];

const DEALT: readonly Moment[] = [
  { name: "empty", ms: 300 },
  { name: "type", ms: 1650 },
  ...press("start", 620),
  { name: "sent", ms: 500, hand: null },
  { name: "dealt", ms: 1400 },
  { name: "taken", ms: 2100 },
  { name: "moved", ms: 1700, cheer: true },
];

/** One goal, told as tasks that come to the board one by one and go on to their lanes. */
function BoardScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, DEALT);
  const { since } = play;
  const step = since("moved") ? 2 : since("taken") ? 1 : 0;
  const dealt = since("dealt");
  const said = since("moved")
    ? "One is done. One is ready for you."
    : since("taken")
      ? "Three agents, each on its own branch."
      : dealt
        ? "Splitting it into tasks."
        : since("sent")
          ? "Reading the project."
          : "Ready for a goal.";
  const here = TASKS.filter(({ late }) => (late ? since("taken") : dealt));
  const count = (lane: number) => here.filter(({ way }) => way[step]?.[0] === lane).length;
  return (
    <Scene
      box={box}
      play={play}
      className="sheets board"
      label="One goal typed into Software Factory becomes five tasks on a board: one to do, two that Codex and Cursor are doing, one from Grok Build to review and one of Claude Code’s done."
    >
      <div className="sheet" aria-hidden="true">
        <div className="sheet-head board-goal">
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
        <div className="board-lanes">
          {LANES.map((lane, index) => (
            <p key={lane}>
              {lane}
              <span>{count(index)}</span>
            </p>
          ))}
          {TASKS.map((task) => {
            const { title, agent, way } = task;
            const [lane, slot, wait] = way[step] ?? [0, 0, 0];
            return (
              <div
                className="board-task"
                key={title}
                data-dealt={here.includes(task) ? "" : undefined}
                style={{ "--lane": lane, "--slot": slot, "--wait": `${wait}ms` } as CSSProperties}
              >
                <p>{title}</p>
                <p className="board-who">
                  <span data-in={lane > 0 ? "" : undefined}>
                    {agent && <SpriteMark agent={agent} size={22} />}
                  </span>
                  <span className="board-lane" key={lane}>
                    {LANES[lane]}
                  </span>
                  <i className="tick" data-done={lane === 3 ? "" : undefined}>
                    <Glyph name="check" />
                  </i>
                </p>
              </div>
            );
          })}
        </div>
      </div>
      <div className="sheet board-said" aria-hidden="true">
        <SpriteMark agent="claude-code" size={36} />
        <p className="duo">
          Coordinator
          <b key={said}>{said}</b>
        </p>
        <span className="ui-pill" {...part(since("moved"))}>
          Review
        </span>
      </div>
    </Scene>
  );
}

const MODES = ["Lowest cost", "Balanced", "Best quality"];
const KINDS: readonly {
  kind: string;
  does: string;
  agent: AgentBrandId;
  name: string;
  auto?: { agent: AgentBrandId; name: string };
}[] = [
  {
    kind: "Implementation",
    does: "Writes and changes the code.",
    agent: "claude-code",
    name: "Claude Code",
  },
  {
    kind: "Design",
    does: "Screens, styling and visual polish.",
    agent: "codex",
    name: "Codex",
  },
  {
    kind: "Infrastructure",
    does: "Builds, deploys, CI and environments.",
    agent: "codex",
    name: "Codex",
  },
  {
    kind: "Writing",
    does: "Copy, docs and marketing text.",
    agent: "grok",
    name: "Grok Build",
    auto: { agent: "claude-code", name: "Claude Code" },
  },
];
const ROUTED: readonly Moment[] = [
  { name: "kinds", ms: 700 },
  ...KINDS.map((_, index) => ({ name: `kind-${index}`, ms: 520 })),
  { name: "all", ms: 500 },
  ...press("best"),
  { name: "best", ms: 1400, hand: null, cheer: true },
];

/** What each kind of work runs on: three rules of the person's, and one pick of the router's. */
function RoutesScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, ROUTED);
  const { since } = play;
  const best = since("best");
  return (
    <Scene
      box={box}
      play={play}
      className="sheets routing"
      label="Implementation runs on Claude Code, design and infrastructure on Codex, each by a rule. The router picks Grok Build for writing, and Claude Code once it is set to best quality."
    >
      <div className="sheet" aria-hidden="true">
        <p className="sheet-head">
          <b>Who does what</b>
        </p>
        <div className="rows">
          {KINDS.map(({ kind, does, agent, name, auto }, index) => {
            const who = best && auto ? auto : { agent, name };
            return (
              <p key={kind}>
                <span className="duo">
                  <b>{kind}</b>
                  <span>{does}</span>
                </span>
                <span
                  className="routing-who"
                  key={who.name}
                  {...part(since(`kind-${index}`))}
                  data-swapped={best && auto ? "" : undefined}
                >
                  <span className="duo">
                    <b>{who.name}</b>
                    {auto ? "Router’s pick" : "Your rule"}
                  </span>
                  <SpriteMark agent={who.agent} size={36} />
                </span>
              </p>
            );
          })}
        </div>
      </div>
      <div className="sheet routing-mode" aria-hidden="true">
        <p className="duo">
          <b>Router</b>
        </p>
        <p className="modes" style={{ "--at": best ? 2 : 1 } as CSSProperties}>
          <i />
          {MODES.map((mode, at) => (
            <span
              key={mode}
              data-hand={at === 2 ? "best" : undefined}
              data-chosen={at === (best ? 2 : 1) ? "" : undefined}
            >
              {mode}
            </span>
          ))}
        </p>
      </div>
    </Scene>
  );
}

const REPORT = [
  { line: "Rewrote the rollback steps", how: "Six steps, each with its command" },
  { line: "Checked them against staging", how: "All six ran" },
];
const ANSWER = "The names are in the tests. Add them.";
const REPORTED: readonly Moment[] = [
  { name: "report", ms: 600 },
  { name: "line-0", ms: 450 },
  { name: "line-1", ms: 450 },
  { name: "missing", ms: 1300 },
  { name: "type", ms: 1700 },
  ...press("revise", 600),
  { name: "revised", ms: 1500, hand: null },
  { name: "finished", ms: 1200, cheer: true },
];

/** What a worker says when it is through, what is still missing, and one line that sends it back. */
function ReportScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, REPORTED);
  const { since, during } = play;
  const finished = since("finished");
  return (
    <Scene
      box={box}
      play={play}
      className="sheets report"
      label="Grok Build reports on the runbook. The steps are written and checked, and the diagram is missing the topic names. One line asks for them, and it finishes the diagram."
    >
      <div className="sheet" aria-hidden="true">
        <p className="sheet-head">
          <SpriteMark agent="grok" size={28} />
          <b>Rewrite the runbook</b>
          <span className="state" key={`${since("revised")}${finished}`}>
            {finished ? "Ready" : since("revised") ? "Working" : "Reported"}
            {finished && <span className="wide"> to review</span>}
          </span>
        </p>
        <ul className="rows">
          {REPORT.map(({ line, how }, index) => (
            <li key={line} {...part(since(`line-${index}`))}>
              <i className="tick" data-done="">
                <Glyph name="check" />
              </i>
              <span className="duo">
                <b>{line}</b>
                {how}
              </span>
              <span className="state">Done</span>
            </li>
          ))}
          <li {...part(since("missing"))} data-missing={finished ? undefined : ""}>
            <i className="tick" data-done={finished ? "" : undefined}>
              <Glyph name="check" />
            </i>
            <span className="duo">
              <b>Draw the new topics</b>
              {finished ? "Named as in the tests" : "Their final names are still open"}
            </span>
            <span className="state" key={String(finished)}>
              {finished ? "Done" : "Missing"}
            </span>
          </li>
        </ul>
      </div>
      <div className="sheet report-reply" aria-hidden="true">
        <p className="app-field">
          <span className="app-hint" data-gone={during("type", "revised") ? "" : undefined}>
            Message the coordinator
          </span>
          <Typed on={during("type", "revised")}>{ANSWER}</Typed>
        </p>
        <span className="ui-pill">Queue</span>
        <span className="app-send" data-hand="revise">
          <Glyph name="up" />
        </span>
      </div>
    </Scene>
  );
}

const CHAPTERS: readonly Chapter[] = [
  {
    name: "goal",
    title: "One goal becomes tasks.",
    text: "Each agent works on its own branch, and the board says where every task is.",
    scene: <BoardScene />,
  },
  {
    name: "routes",
    id: "routes",
    title: "Match each task to an agent.",
    text: "Choose an agent and model for each kind of work, or let Ghost balance cost and quality.",
    scene: <RoutesScene />,
  },
  {
    name: "report",
    id: "report",
    title: "Read what’s left.",
    text: "Every worker reports what it did and what is missing. Ask for a revision or queue it for later.",
    scene: <ReportScene />,
  },
];

export function FactoryStory() {
  return (
    <Split
      id="factory"
      title="Put your agents to work together."
      lead="Give Software Factory one goal. A coordinator splits it into tasks, and you decide what’s ready. It’s an experiment: turn it on in Settings under Experiments."
      chapters={CHAPTERS}
      mirrored
    />
  );
}
