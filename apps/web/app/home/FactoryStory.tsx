import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import { useRef } from "react";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Glyph, type GlyphName } from "./Glyph";
import { SpriteMark } from "./Sprite";
import { type Moment, part, Scene, usePlay } from "./scene";
import { Perch } from "./Thread";

/** Three views of one run. Each worker keeps its place from the assignment to its report. */
const WORKERS = [
  {
    agent: "codex",
    title: "Read the release file",
    kind: "Implementation",
    branch: "release-data",
    route: "Your rule",
    report: "Read version and size from the manifest.",
    status: "Done",
  },
  {
    agent: "claude-code",
    title: "Update Download.tsx",
    kind: "Design",
    branch: "download",
    route: "Your rule",
    report: "Added both values below Download.",
    status: "In review",
  },
  {
    agent: "cursor",
    title: "Check the layout",
    kind: "Review",
    branch: "layout",
    route: "Auto, balanced",
    report: "One more check on a narrow screen.",
    status: "Open",
  },
] as const satisfies readonly {
  agent: AgentBrandId;
  title: string;
  kind: string;
  branch: string;
  route: string;
  report: string;
  status: string;
}[];

const STEPS = {
  goal: {
    title: "Give the coordinator a goal",
    text: "Software Factory splits the work into tasks. Follow each one on the project board.",
    task: "Show the version and file size below Download.",
    icon: "board",
    label: "The coordinator assigns the release data, button and layout check to three workers.",
  },
  routes: {
    title: "Choose who does what",
    text: "Set an agent and model by task, or let Ghost balance cost and quality. Each worker gets a branch by default.",
    task: "Use my rules for code and design.",
    icon: "sliders",
    label:
      "Rules pick Codex for implementation and Claude Code for design. The router picks Cursor for review.",
  },
  report: {
    title: "Review the reports",
    text: "See what each worker finished and what’s missing. Ask for a revision now or queue it for later.",
    task: "Check the layout at 320 pixels before we merge.",
    icon: "changes",
    label:
      "The release data is in place. The button is ready for review. Cursor still needs to check the smallest screen.",
  },
} as const satisfies Record<
  string,
  { title: string; text: string; task: string; icon: GlyphName; label: string }
>;

type Step = keyof typeof STEPS;
const RUN: readonly Moment[] = [
  { name: "plan", ms: 380 },
  { name: "connect", ms: 460 },
  ...WORKERS.map(({ agent }) => ({ name: agent, ms: 140 })),
  { name: "review", ms: 900 },
];

function Team({ step }: { step: Step }) {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, RUN);
  const { icon, task, label } = STEPS[step];
  return (
    <Scene box={box} play={play} className="factory-team" label={label}>
      <div className="factory-request" aria-hidden="true">
        <p>
          <SpriteMark agent="claude-code" size={24} />
          Coordinator
          <span>Cadence</span>
        </p>
        <p>{task}</p>
      </div>
      <div className="factory-links" aria-hidden="true" {...part(play.since("connect"))}>
        <i />
      </div>
      <ul className="factory-workers" aria-hidden="true">
        {WORKERS.map(({ agent, title, branch, kind, route, report, status }) => (
          <li className="factory-worker" key={agent} {...part(play.since(agent))}>
            <p>
              <SpriteMark agent={agent} size={24} />
              {AGENT_BRANDS[agent].name}
              <span>
                <Glyph name={step === "goal" ? "branch" : icon} />
                {step === "goal" ? branch : step === "routes" ? route : status}
              </span>
            </p>
            <p>{step === "goal" ? title : step === "routes" ? kind : report}</p>
          </li>
        ))}
      </ul>
    </Scene>
  );
}

const CHAPTERS: readonly Chapter[] = (["goal", "routes", "report"] as const).map((name) => ({
  name,
  id: name === "goal" ? undefined : name,
  title: STEPS[name].title,
  text: STEPS[name].text,
  scene: <Team step={name} />,
}));

export function FactoryStory() {
  return (
    <Chapters id="factory" className="factory wrap" chapters={CHAPTERS}>
      <div className="factory-head" data-reveal="rise">
        <h2 className="title" id="factory-title">
          Put your agents to work in parallel.
        </h2>
        <p className="lead">Turn on Software Factory in Settings under Experiments.</p>
      </div>
      <div className="factory-stage">
        <Perch className="factory-perch" />
        <ChapterScenes />
      </div>
      <ChapterList />
    </Chapters>
  );
}
