import type { AgentBrandId } from "@ghost/ui";
import { Ghost } from "@ghost/ui/graphite";
import { useRef } from "react";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { AgentTile } from "./Sprite";
import { type Moment, part, usePlay } from "./scene";

const WORKERS = [
  {
    agent: "codex",
    assignment: "Shortcut keys",
    branch: "keys",
    fork: "M300 112 V130 Q300 152 278 152 H154 Q132 152 132 174 V222",
    result: "Keys bound",
    path: "M 165 160 C 248 160 226 64 312 64 H 364",
  },
  {
    agent: "claude-code",
    assignment: "Menu hints",
    branch: "menu",
    fork: "M300 112 V222",
    result: "Hints added",
    path: "M 165 160 H 364",
  },
  {
    agent: "cursor",
    assignment: "Key tests",
    branch: "tests",
    fork: "M300 112 V130 Q300 152 322 152 H446 Q468 152 468 174 V222",
    result: "Tests passed",
    path: "M 165 160 C 248 160 226 256 312 256 H 364",
  },
] as const satisfies readonly {
  agent: AgentBrandId;
  assignment: string;
  branch: string;
  result: string;
  path: string;
  fork: string;
}[];

const STEPS = {
  goal: {
    title: "Give Ghost a goal",
    text: "Ask for keyboard shortcuts. The coordinator breaks the job into tasks on your project board.",
    label:
      "The coordinator gives Codex the key bindings, Claude Code the menu hints and Cursor the tests.",
    source: "One goal",
    detail: "Add shortcuts",
    field: "assignment",
  },
  routes: {
    title: "Route the work",
    text: "Choose an agent and model for each task or let Ghost balance cost and quality. Each worker gets a branch by default.",
    label: "Codex works on keys, Claude Code on menu and Cursor on tests. Each branch is separate.",
    source: "Three branches",
    detail: "Work in parallel",
    field: "branch",
  },
  report: {
    title: "Review the results",
    text: "Read each worker’s report. Ask for a revision now or queue it for later.",
    label:
      "The coordinator receives three reports. The keys work, the menus show the shortcuts and the tests pass.",
    source: "Three reports",
    detail: "Ready for review",
    field: "result",
  },
} as const;

type Step = keyof typeof STEPS;
const RUN: readonly Moment[] = [
  { name: "begin", ms: 180 },
  { name: "route", ms: 760 },
  ...WORKERS.map(({ agent }) => ({ name: agent, ms: 115 })),
  { name: "done", ms: 610 },
];

/** The traces meet the same marks at every width. Reports travel back along the same paths. */
function Routing({ step }: { step: Step }) {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, RUN);
  const { label, source, detail, field } = STEPS[step];
  return (
    <div className="routing" ref={box} data-started={play.started ? "" : undefined}>
      <p className="sr-only">{label}</p>
      <div className="routing-map" aria-hidden="true">
        <svg
          viewBox="0 0 600 320"
          fill="none"
          className="routing-lines"
          {...part(play.since("route"))}
        >
          <title>{label}</title>
          {WORKERS.map(({ agent, path, fork }) => (
            <g key={agent}>
              <path d={step === "routes" ? fork : path} />
              <path d={step === "routes" ? fork : path} pathLength="1" className="routing-pulse" />
            </g>
          ))}
        </svg>
        <div className="routing-origin">
          <div className="routing-hub">
            <Ghost still />
          </div>
          <b>{source}</b>
          <span>{detail}</span>
        </div>
        <ul className="routing-targets">
          {WORKERS.map((worker) => (
            <li key={worker.agent}>
              <AgentTile agent={worker.agent} />
              <span className="routing-output" {...part(play.since(worker.agent))}>
                {worker[field]}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const CHAPTERS: readonly Chapter[] = (["goal", "routes", "report"] as const).map((name) => ({
  name,
  id: name === "goal" ? undefined : name,
  title: STEPS[name].title,
  text: STEPS[name].text,
  scene: <Routing step={name} />,
}));

export function FactoryStory() {
  return (
    <Chapters id="factory" className="factory wrap" chapters={CHAPTERS}>
      <h2 className="title" id="factory-title" data-reveal="rise">
        Give a team of agents one goal. <span>Ghost coordinates the work.</span>
      </h2>
      <div className="factory-layout">
        <div className="factory-steps">
          <ChapterList />
          <p>Enable Software Factory in Settings under Experiments.</p>
        </div>
        <div className="factory-stage">
          <ChapterScenes />
        </div>
      </div>
    </Chapters>
  );
}
