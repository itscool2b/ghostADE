import { AGENT_BRANDS } from "@ghost/ui";
import { Ghost } from "@ghost/ui/graphite";
import { useRef } from "react";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Glyph } from "./Glyph";
import { AgentTile } from "./Sprite";
import { type Moment, part, usePlay } from "./scene";

/** Each path stops under its agent card, then continues to the project board. */
const WORKERS = [
  {
    agent: "codex",
    assignment: "Bind the shortcut",
    branch: "feat/shortcut",
    result: "Shortcut works",
    path: "M 84 180 H 120 C 182 180 160 78 222 78 H 290 M 430 78 H 498 C 560 78 538 180 600 180 H 636",
  },
  {
    agent: "claude-code",
    assignment: "Show menu hints",
    branch: "feat/menu",
    result: "Hints added",
    path: "M 84 180 H 290 M 430 180 H 636",
  },
  {
    agent: "cursor",
    assignment: "Test both platforms",
    branch: "test/keys",
    result: "All tests passed",
    path: "M 84 180 H 120 C 182 180 160 282 222 282 H 290 M 430 282 H 498 C 560 282 538 180 600 180 H 636",
  },
] as const;

const STEPS = {
  goal: {
    title: "Assign",
    text: "Ghost turns your request into tasks and picks an agent for each one. You can choose the agents and models yourself.",
    label: "Codex gets the shortcut, Claude Code the menu hints and Cursor the tests.",
    field: "assignment",
    output: "3 tasks",
    icon: "board",
  },
  routes: {
    title: "Build",
    text: "Each agent works on its own branch by default. One can write the tests while another wires up the shortcut.",
    label: "Codex, Claude Code and Cursor work in parallel on separate branches.",
    field: "branch",
    output: "3 branches",
    icon: "branch",
  },
  report: {
    title: "Review",
    text: "Read each agent’s report on the project board. Ask for a revision now or queue it for later.",
    label:
      "The shortcut works, the menus show the new hints and the tests pass. Three reports are ready to review.",
    field: "result",
    output: "3 reports",
    icon: "check",
  },
} as const;

type Step = keyof typeof STEPS;
const RUN: readonly Moment[] = [
  { name: "begin", ms: 90 },
  { name: "route", ms: 310 },
  ...WORKERS.map(({ agent }) => ({ name: agent, ms: 130 })),
  { name: "collect", ms: 670 },
];

function Routing({ step }: { step: Step }) {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, RUN);
  const { label, field, output, icon } = STEPS[step];
  return (
    <div className="routing" ref={box} data-started={play.started ? "" : undefined}>
      <p className="sr-only">{label}</p>
      <div className="routing-map" aria-hidden="true">
        <svg
          viewBox="0 0 720 360"
          preserveAspectRatio="none"
          fill="none"
          className="routing-lines"
          {...part(play.since("route"))}
        >
          <title>{label}</title>
          {WORKERS.map(({ agent, path }) => (
            <g key={agent}>
              <path d={path} />
              <path d={path} pathLength="1" className="routing-pulse" />
            </g>
          ))}
        </svg>
        <div className="routing-origin">
          <div className="routing-hub">
            <Ghost still />
          </div>
          <span>Ghost</span>
        </div>
        <ul className="routing-targets">
          {WORKERS.map((worker) => (
            <li key={worker.agent}>
              <AgentTile agent={worker.agent} />
              <div>
                <b>{AGENT_BRANDS[worker.agent].name}</b>
                <span className="routing-output" {...part(play.since(worker.agent))}>
                  {step === "routes" && <Glyph name="branch" />}
                  {step === "report" && <Glyph name="check" />}
                  {worker[field]}
                </span>
              </div>
            </li>
          ))}
        </ul>
        <div className="routing-result" {...part(play.since("collect"))}>
          <div className="routing-hub">
            <Glyph name={icon} />
          </div>
          <span>{output}</span>
        </div>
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
    <Chapters id="factory" className="factory wrap" chapters={CHAPTERS} followScroll>
      <div className="factory-pin" data-chapter-pin="">
        <h2 className="title" id="factory-title" data-reveal="rise">
          Run agents in parallel
          <br /> with Software Factory
        </h2>
        <div className="factory-steps">
          <p className="heading">“Add keyboard shortcuts to the command menu.”</p>
          <ChapterList />
          <p className="factory-note">Enable Software Factory in Settings under Experiments.</p>
        </div>
        <div className="factory-stage">
          <ChapterScenes />
        </div>
      </div>
    </Chapters>
  );
}
