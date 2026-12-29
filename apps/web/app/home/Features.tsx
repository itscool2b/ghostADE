import { FEATURE_NAMES } from "../feature-names";
import { Arrow, Disclosure } from "../ui";
import { Glyph } from "./Glyph";

const COLUMNS: readonly {
  title: string;
  tools: readonly (keyof typeof FEATURE_NAMES)[];
}[] = [
  { title: "Projects", tools: ["worktrees", "memory", "secrets", "coordination"] },
  { title: "Chats", tools: ["handoffs", "queue", "tasks", "tui"] },
  { title: "Testing", tools: ["annotate", "phone", "games", "diffs"] },
  { title: "Personalization", tools: ["dictation", "aloud", "canvas", "colorways"] },
];

/** Project three separate editor windows onto the same drawing plane. */
function Worktrees() {
  return (
    <svg
      className="trees-art"
      viewBox="0 0 640 432"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
    >
      <defs>
        <pattern id="tree-grid" width="44" height="22" patternUnits="userSpaceOnUse">
          <path d="M0 0L44 22M0 22L44 0" strokeWidth=".55" />
        </pattern>
        <g id="tree-editor">
          <rect width="336" height="214" y="6" rx="10" className="tree-paper" />
          <rect width="336" height="214" rx="10" className="tree-paper" />
          <path d="M0 29H336M91 29V214" />
          <path d="M16 15h1m9 0h1m9 0h1M306 15h1m8 0h1" strokeWidth="5" strokeLinecap="round" />
          <g strokeWidth="4" strokeLinecap="round">
            <path d="M14 48h48m-39 15h28m-28 15h48m-57 15h54m-45 15h40m-40 15h49m-58 15h35m-35 15h53m-53 15h42" />
            <path d="M109 48h20m11 0h49m10 0h35m-125 16h14m11 0h36m10 0h73m-144 32h41m9 0h19m-51 16h20m10 0h68m11 0h34m-143 16h20m10 0h46m11 0h26m-112 16h11m-30 16h66m11 0h14m-91 16h15" />
          </g>
        </g>
      </defs>
      <g className="tree-grid">
        <path
          d="M0 110 220 0H440L640 100V320L416 432H220L0 322Z"
          fill="url(#tree-grid)"
          stroke="none"
        />
      </g>
      {["main", "tests", "download"].map((branch, i) => (
        <g key={branch} className="tree-layer">
          <g transform={`matrix(.9 -.45 .9 .45 72 ${324 - i * 66})`}>
            <use href="#tree-editor" />
            <path
              className="tree-code"
              pathLength="1"
              d="M109 48h20m70 0h35M134 64h36m-61 32h41m7 16h68m-68 16h46m-16 32h14"
              strokeLinecap="round"
              strokeWidth="4"
            />
          </g>
          <g transform={`translate(421 ${354 - i * 66}) skewY(-26.565)`}>
            <path
              className="tree-tag"
              d="M-15 0H0M7 -16H102Q109 -16 109 -9V9Q109 16 102 16H7Q0 16 0 9V-9Q0 -16 7 -16Z"
            />
            <circle cx="-15" r="3" fill="currentColor" />
            <text
              x="54"
              y="5"
              stroke="none"
              fill="currentColor"
              textAnchor="middle"
              className="mono"
            >
              {branch}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
}

function Memory() {
  return (
    <div className="memory-art" aria-hidden="true">
      <span>Use pnpm in this project.</span>
      <span>
        <Glyph name="check" /> Saved to project memory
      </span>
      <span>How do I start the dev server?</span>
      <span>
        Run <code className="mono">pnpm dev</code> in the project folder.
      </span>
    </div>
  );
}

/** Overlapping rows of terminal windows. One task has finished in the foreground. */
function Tasks() {
  return (
    <div className="tasks-art" aria-hidden="true">
      <svg
        viewBox="0 0 400 280"
        aria-hidden="true"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
        stroke="currentColor"
        focusable="false"
      >
        <defs>
          <g id="task-window">
            <rect width="94" height="68" rx="6" className="tree-paper" />
            <path d="M9 8h.5m5 0h.5m5 0h.5" strokeLinecap="round" strokeWidth="3" />
          </g>
          <g id="task-run">
            {Array.from({ length: 8 }, (_, i) => i * 16).map((y) => (
              <use key={y} href="#task-window" x={y / 2} y={y} />
            ))}
          </g>
        </defs>
        {[-80, 40, 160, 280].map((x) => (
          <g key={x} transform={`translate(${x} -138)`}>
            <use href="#task-run" />
            <use href="#task-run" y="144" />
            <use href="#task-run" y="288" />
          </g>
        ))}
      </svg>
      <span className="task-result">
        <Glyph name="terminal" />
        <Glyph name="check" />
      </span>
    </div>
  );
}

const PANELS = [
  {
    id: "worktrees",
    image: <Worktrees />,
    copy: "Give each agent a separate branch to work on in the same project.",
  },
  {
    id: "memory",
    image: <Memory />,
    copy: "Keep decisions across chats, even when you switch agents.",
  },
  { id: "tasks", image: <Tasks />, copy: "Keep working while your tests run." },
] as const;

export function Features() {
  return (
    <section className="wrap feature-index" id="features" aria-labelledby="features-title">
      <div className="feature-head">
        <h2 className="title" id="features-title">
          Explore Ghost
        </h2>
        <a href="/features" className="text-link">
          All features <Arrow />
        </a>
      </div>
      <div className="feature-panels">
        {PANELS.map(({ id, image, copy }) => (
          <a className="feature-panel" href={`/features#${id}`} key={id} data-reveal="panel">
            {image}
            <div className="feature-caption">
              <h3 className="heading">
                {FEATURE_NAMES[id]} <Arrow />
              </h3>
              <p>{copy}</p>
            </div>
          </a>
        ))}
      </div>
      <Disclosure className="expand feature-tools" summary="Tool index">
        <div className="feature-columns">
          {COLUMNS.map(({ title, tools }) => (
            <div className="feature-column" key={title}>
              <h3>{title}</h3>
              <ul>
                {tools.map((id) => (
                  <li key={id}>
                    <a id={id} href={`/features#${id}`}>
                      {FEATURE_NAMES[id]} <Arrow />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Disclosure>
    </section>
  );
}
