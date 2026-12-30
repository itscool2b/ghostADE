/** Single-stroke drawings on the keycaps. Keep the counters open when the board tilts away. */
function circle(x: number, y: number, r: number) {
  return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 -${2 * r} 0Z`;
}

const dial = circle(12, 12, 9);
const windowFrame = "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Z";
const screen = "M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM12 17v4M8 21h8";
const phone = "M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM11 18h2";
const paper = "M5 3h10l4 4v14H5ZM14 3v5h5";
const shield = "M12 2l8 3v6q0 7-8 11Q4 18 4 11V5Z";
const bubble = "M6 4h12q4 0 4 4v6q0 4-4 4h-8l-6 4v-5q-2-1-2-4V8q0-4 4-4Z";
const lens = `${circle(10, 10, 7)}M15 15l6 6`;
const check = "M8 12l3 3 5-6";
const marks: Record<string, string> = {
  "fast-mode": "M14 2 4 14h7l-1 8 10-13h-7Z",
  "side-chat": `${bubble}M15 5v12M6 9h5m-5 4h3`,
  "saved-prompts": "M6 3h12v18l-6-4-6 4ZM9 8h6m-6 4h3",
  "added-agents": `${circle(8, 8, 4)}M2 20v-2q0-4 6-4t6 4v2M19 10v8m-4-4h8`,
  "loose-chats": `${bubble}M8 11h8m-4-4v8`,
  "chat-import": "M12 2v12m-5-5 5 5 5-5M4 14v6h16v-6",
  beside: `${windowFrame}M12 4v16M5 8h4m6 0h4`,
  snooze: `${dial}M9 8h6l-6 8h6`,
  "chat-schedules": "M3 5h18v16H3ZM7 2v6m10-6v6M3 10h18M9 13l5 3-5 2Z",
  "project-checks": "M3 6l2 2 4-5M3 13l2 2 4-5M3 20l2 2 4-5M12 6h9m-9 7h9m-9 7h9",
  pulls:
    circle(6, 5, 2) +
    circle(6, 19, 2) +
    circle(18, 19, 2) +
    "M6 7v10m12 0V8q0-3-3-3h-3l3-3m-3 3 3 3",
  "until-green": `M20 8a9 9 0 1 0 .2 8M20 3v5h-5${check}`,
  "bot-permissions": `${shield + circle(12, 10, 2)}M12 12v4`,
  "bot-steering":
    "M3 5h10m4 0h4M3 12h3m4 0h11M3 19h10m4 0h4" +
    circle(15, 5, 2) +
    circle(8, 12, 2) +
    circle(15, 19, 2),
  computers: "M2 4h16v11H2ZM6 19h4m-2-4v4M18 9h4v11h-9v-5",
  "disk-space": "M6 4h12l4 11v5H2v-5ZM2 15h20M6 18h1m3 0h1",
  // Agents
  "sign-ins": `${circle(16, 8, 5)}M12 12 3 21m2-2-2-2m5-1-2-2`,
  "agent-setup": `${circle(9, 8, 4)}M2 20q0-6 7-6t7 6M19 6v6m-3-3h6`,
  demo: `${dial}M10 8l6 4-6 4Z`,
  models: "M12 2 2 7l10 5 10-5ZM2 12l10 5 10-5M2 17l10 5 10-5",
  planning: "M3 6l2 2 4-5M3 13l2 2 4-5M12 6h9M12 13h9M4 20h17",
  handoffs: "M3 7h18l-4-4M21 17H3l4 4",
  "switch-timing": `${circle(12, 14, 8)}M9 2h6M12 2v4M18 8l2-2M12 14l3-4`,
  accounts: `${circle(8, 8, 4)}M2 20q0-6 6-6t6 6M15 4a4 4 0 0 1 0 8M17 14q5 1 5 6`,
  limits: "M3 18a10 10 0 1 1 18 0ZM12 14l4-6M6 13h1M12 7v1M17 13h1",
  queue: "M3 5h18M3 11h10M3 17h6M16 11l6 5-6 5Z",
  "queued-messages": "M3 5h12M3 11h7M3 17h3M10 21l1-5 8-8 3 3-8 9Z",
  context: `${bubble}M7 13v-2M12 13V8M17 13V9`,
  attachments: "M8 12l7-7a4 4 0 0 1 6 6l-9 9a6 6 0 0 1-9-9l8-8M8 12a2 2 0 0 0 3 3l7-7",
  steps: "M3 3v13q0 3 3 3h3M3 8h6M12 7l3 3 6-7M12 17l3 3 6-7",

  // Projects
  "open-project": "M3 19V5q0-1 1-1h6l2 3h7v3M3 19l3-8h16l-3 8Z",
  "project-folders": "M2 7h7l3 3h7v10H2ZM6 4h6l3 3h7v9",
  worktrees: `${circle(6, 5, 2.5) + circle(6, 19, 2.5) + circle(18, 5, 2.5)}M6 8v8M18 8q0 5-6 5t-6 3`,
  "branch-start": `${circle(5, 18, 2.5)}M5 15v-5q0-4 4-4h12l-4-4M21 6l-4 4M12 18h9`,
  "worktree-setup": "M12 3 3 8v9l9 5 9-5V8ZM3 8l9 5 9-5M12 13v9M8 5l9 5",
  recovery: "M3 7h7l2 3h9v10H3ZM14 5h6M17 2l-3 3 3 3M9 15h6",
  instructions: `${paper}M8 12h7M8 16h5`,
  memory: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14M16 5v7l2-2 2 2V5",
  secrets: "M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
  activity: "M2 12h5l3-9 4 18 3-9h5",
  dashboard: "M3 3h7v10H3ZM14 3h7v6h-7ZM3 17h7v4H3ZM14 13h7v8h-7Z",
  "chat-search": `M10 17H8l-5 4V7q0-3 3-3h12q3 0 3 3v2${circle(15, 14, 4)}M18 17l4 4`,
  archive: "M2 4h20v5H2ZM4 9v11h16V9M10 13h4",

  // Automation
  coordination: "M9 2h6v6H9ZM3 16h6v6H3ZM15 16h6v6h-6ZM12 8v4M6 16v-4h12v4",
  "task-board": `${windowFrame}M7 8v6M12 8v3M17 8v8`,
  routing: "M3 6h3c6 0 6 12 12 12h3l-3-3M21 18l-3 3M3 18h3q2 0 3-2M15 8q1-2 3-2h3l-3-3M21 6l-3 3",
  "routing-limits": "M3 4h18l-7 8v6l-4 3v-9Z",
  "worker-context": `${circle(12, 6, 3) + circle(5, 18, 3) + circle(19, 18, 3)}M12 9v3l-5 4M12 12l5 4`,
  decisions: dial + check,
  reports: `${paper}M9 17v-3M12 17v-6M15 17v-4`,
  steering: "M3 20 11 3q1-2 2 0l8 17-9-5Z",
  routines: "M3 7h14q4 0 4 4M7 3 3 7l4 4M21 17H7q-4 0-4-4M17 13l4 4-4 4",
  webhooks:
    "M10 9a4 4 0 1 1 6-3M11 8l-6 9M8 20a4 4 0 1 1-4-7M8 17h11M17 13a4 4 0 1 1-2 7M17 13l-5-7",
  overnight: "M20 16A9 9 0 0 1 8 3a9 9 0 1 0 12 13ZM17 3v6M14 6h6",
  "second-review": `${lens}M7 10l2 2 4-5`,
  "pull-request-alerts": `${circle(5, 5, 2.5)}${circle(5, 19, 2.5)}${circle(19, 19, 2.5)}M5 8v8M11 6h5q3 0 3 3v7M14 3l-3 3 3 3`,

  // Development
  tui: `${windowFrame}M6 9l3 3-3 3M13 15h5`,
  terminal: "M4 5l7 7-7 7M12 19h9",
  "agent-terminal": `${windowFrame}M6 9l3 3-3 3M16 8v8M13 12h6`,
  "run-command": "M5 3l15 9-15 9Z",
  tasks: "M2 5h20v6H2ZM2 15h12v5H2ZM6 8h1M18 18l1 2 3-5",
  plugins: "M8 7V2M16 7V2M5 7h14v4a7 7 0 0 1-14 0ZM12 18v4",
  browser: `${dial}M3 12h18M12 3q-7 9 0 18 7-9 0-18`,
  "browser-tools": "M8 20H3V4h18v6M3 8h18M11 11l10 4-4 2-2 5ZM17 17l4 4",
  "browser-data": `${windowFrame}M2 9h20M6 14h2M12 14h2M18 14h.1`,
  "split-view": `${windowFrame}M12 4v16`,
  palette:
    "M8 8h8v8H8ZM8 8H5a3 3 0 1 1 3-3ZM16 8V5a3 3 0 1 1 3 3ZM16 16h3a3 3 0 1 1-3 3ZM8 16v3a3 3 0 1 1-3-3Z",

  // Testing and review
  annotate: "M7 3H3v4M17 3h4v4M3 17v4h4M9 15l10-10 3 3-10 10-5 1ZM16 21h5",
  phone: `${phone}M10 5h4`,
  "android-setup": "M4 13a8 8 0 0 1 16 0ZM8 6 6 3M16 6l2-3M9 10v.1M15 10v.1M5 17h14M8 17v4M16 17v4",
  "device-control": "M9 14V6a2 2 0 0 1 4 0v5l6 1q2 1 1 4l-2 5H9l-5-6q-1-3 2-3ZM5 8a6 6 0 0 1 12 0",
  "usb-testing":
    "M12 18V2l-3 4h6l-3-4M12 16l-6-5V8M12 13l6-4V7M16 5h4v3h-4Z" +
    circle(12, 20, 2) +
    circle(6, 7, 1.5),
  games: "M7 6h10q3 0 4 5l1 6q0 5-6-1H8q-6 6-6 1l1-6q1-5 4-5ZM7 9v4M5 11h4M15 12h.2M18 10h.2",
  diffs: "M3 6h6M6 3v6M15 18h6M4 20 20 4",
  "change-scope": "M7 4H3v4M17 4h4v4M7 20H3v-4M17 20h4v-4M7 10h10M7 14h7",
  checkpoints: "M5 2h14v20l-7-5-7 5ZM9 10l2 2 4-5",
  history: "M3 10a9 9 0 1 1 1 7M3 4v6h6M12 8v5h5",

  // Remote access
  connections: "M12 6l2-2a4 4 0 0 1 6 6l-3 3q-3 3-6 0M12 18l-2 2a4 4 0 0 1-6-6l3-3q3-3 6 0",
  pairing: "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h3v3h4M14 21h3M21 21h.1",
  inbox: "M2 14l4-10h12l4 10v6H2ZM2 14h6l2 3h4l2-3h6",
  "remote-chat": `${bubble}M7 11h.1M12 11h.1M17 11h.1`,
  requests: shield + check,
  "remote-models": `${phone}M8 8h8l-2-2M16 13H8l2 2`,
  "remote-changes": `${phone}M9 8h6M12 5v6M10 14h4`,
  "remote-screen": `${screen}M9 7l6 3-6 3Z`,
  photos: `M3 4h18v16H3ZM3 17l5-5 4 4 4-5 5 5${circle(9, 9, 1.5)}`,
  "remote-memory": `${phone}M9 7h6M9 10h6M9 13h3`,
  "push-alerts": `M8 3H5v18h14v-8M10 17h4${circle(17, 6, 4)}`,
  devices: "M10 17H2V4h17v3M6 21h5M8 17v4M14 10h8v11h-8Z",
  assistants: "M5 7h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V9q0-2 2-2ZM12 7V3M9 3h6M8 12v3M16 12v3",
  "local-assistants": `${screen}M7 12V9l5-3 5 3v3M10 13h4`,
  callbacks: "M4 18a9 9 0 1 1 16 0M8 15a5 5 0 1 1 8 0M12 13v8M8 21h8",

  // Preferences
  setup: "M7 15 4 12l4-2q3-7 13-8-1 10-8 13l-2 5-4-5ZM6 18l-3 3M15 8l1-1",
  "guided-tour": `${dial}M8 16l2-6 6-2-2 6Z`,
  defaults: `M3 6h4M12 6h9M3 17h9M17 17h4${circle(9, 6, 2.5)}${circle(15, 17, 2.5)}`,
  permissions: `${shield}M12 12v3${circle(12, 10, 2)}`,
  notifications: "M3 17q3-3 3-7a6 6 0 0 1 12 0q0 4 3 7ZM10 21h4M12 4V2",
  background: "M2 3h14v11H2ZM20 9h2v12H8v-3M7 6l5 3-5 3Z",
  profiles: `${dial + circle(12, 10, 3)}M6 18q6-7 12 0`,
  dictation: "M9 5a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0ZM5 10a7 7 0 0 0 14 0M12 17v5M9 22h6",
  aloud: "M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8M19 5q6 7 0 14",
  canvas: `M3 3l14 5 2 8-3 3-8-2ZM3 3l8 8M14 21l7-7${circle(12, 12, 2)}`,
  colorways: `${dial}M12 3v18M16 5v14M19 7v10`,
  shortcuts:
    "M2 5h20v14H2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M9 16h6",
  storage: "M4 6a8 3.5 0 1 0 16 0A8 3.5 0 0 0 4 6ZM4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0",
  retention: "M5 3h14M5 21h14M7 3v4l10 10v4M17 3v4L7 17v4M9 18h6",
  "app-updates": "M4 19a10 10 0 1 1 16 0M7 12l5-5 5 5M12 7v14",
  diagnostics: `${lens}M5 10h3l2-4 2 8 2-4h2`,
};

export function FeatureMark({ id }: { id: string }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={marks[id]} />
    </svg>
  );
}
