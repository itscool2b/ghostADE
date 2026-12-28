/**
 * The website's film of the app (`?preview=film`, apps/web/scripts/film.mjs): one invented working
 * day behind the app's real screens. The chats, the browser, the docked terminal, Changes, the
 * project page, the Dashboard and Settings all open from their own controls, as in the app, and
 * everything they show belongs to the same two projects. No native command runs.
 *
 * `window.film` moves the agent's work on, one step at a time, once a note has been sent from the
 * browser: `work("read")`, `work("edit")` (the page has its new line), `work("run")` (the tests
 * start in the docked terminal), `tests()` (they pass) and `work("done")` (they end, and it answers).
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEntry,
  AppInfo,
  ChangeDiff,
  ChatSummary,
  EventBatch,
  GhostEvent,
  LineEditBucket,
  ProjectFolder,
  ProjectSummary,
  SetupSnapshot,
  WorkspaceSnapshot,
} from "../bindings";
import { ChatsScreen } from "../components/chat/ChatsScreen";
import { Dashboard } from "../components/dashboard/Dashboard";
import { Kept } from "../components/Kept";
import { SettingsScreen } from "../components/settings/SettingsScreen";
import {
  getAppearancePreference,
  getTextSizePreference,
  getThemePreference,
} from "../lib/appearance";
import { BrowserStore, browserPanels } from "../lib/browser";
import { AppStore } from "../lib/chat/appStore";
import {
  attachResult,
  chatSummary,
  ev,
  FakeTransport,
  frame,
  historyPage,
  items,
  lists,
  numbered,
  sessionInfo,
} from "../lib/chat/testing";
import { DashboardCleared } from "../lib/dashboardCleared";
import type { LineEditsApi } from "../lib/lineEdits";
import type { ProcessesApi } from "../lib/processes";
import { projectEnvApi } from "../lib/projectEnv";
import { projectOverviewApi } from "../lib/projectOverview";
import { DEFAULT_GENERAL, type SetupApi } from "../lib/setup";
import { type WorkspaceApi, WorkspaceStore } from "../lib/workspace";
import { worktreeRecoveryApi } from "../lib/worktreeRecovery";
import { createAccountsFixture } from "./accountsFixture";
import { BROWSER_CHAT, FixtureBrowser, notesFixture } from "./browserPreview";
import { CADENCE_TITLE, cadencePage } from "./cadencePage";
import { fixtureFolderMatches } from "./folderMatches";
import { withPreviewContext } from "./previewContext";
import { oneProfile } from "./profilesFixture";
import {
  type AgentCommand,
  agentTerminalFixture,
  terminalPanelFixture,
} from "./terminalPanelFixture";

type Step = "read" | "edit" | "run" | "done";
interface FilmControls {
  work(step: Step): void;
  /** The tests that were started print what they have to say. */
  tests(): void;
}

declare global {
  interface Window {
    film?: FilmControls;
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The open chat: the one the fixture's browser belongs to. */
const CHAT = BROWSER_CHAT;
const DEV = "localhost:5173";

const unavailable = async (): Promise<never> => {
  throw new Error("This preview only plays the film.");
};

// ------------------------------------------------------------------------------ the workspace

const folder = (project: string, name: string): ProjectFolder => ({
  id: `${project}-folder`,
  project_id: project,
  display_name: name,
  path: `C:/work/${name}`,
  folder_state: "ok",
  unavailable_reason: null,
  kind: "git",
  git_remote_url: null,
  git_default_branch: "main",
});
const project = (id: string, color: string): ProjectSummary => ({
  id,
  name: id,
  folders: [folder(id, id)],
  color,
  default_agent: null,
  default_model: null,
  created_at: Date.now() - 90 * DAY,
  updated_at: Date.now() - HOUR,
});
const PROJECTS = [project("cadence", "#d98a6a"), project("website", "#7fa7d6")];

const AGENTS = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
  grok: "Grok Build",
} as const;
type Agent = keyof typeof AGENTS;

const chat = (
  id: string,
  title: string,
  agent: Agent,
  status: ChatSummary["status"],
  ago: number,
  needs = false,
): ChatSummary =>
  chatSummary(id, {
    title,
    agent_id: agent,
    agent_name: AGENTS[agent],
    status,
    needs_attention: needs,
    created_at: Date.now() - ago - HOUR,
    updated_at: Date.now() - ago,
  });

const CHATS: readonly (readonly [project: string, chat: ChatSummary])[] = [
  ["cadence", chat(CHAT, "Show the file size", "claude", "ready", MINUTE)],
  ["cadence", chat("film-trim", "Trim the silences", "codex", "running", 2 * MINUTE)],
  ["cadence", chat("film-mp3", "Export to MP3", "cursor", "running", 4 * MINUTE, true)],
  ["website", chat("film-pricing", "New pricing page", "opencode", "running", 6 * MINUTE)],
  ["website", chat("film-links", "Fix the broken links", "grok", "ready", 26 * MINUTE)],
  ["website", chat("film-notes", "Write the release notes", "pi", "ready", 3 * HOUR)],
].map(([owner, summary]) => [
  owner as string,
  { ...(summary as ChatSummary), folder: `C:/work/${owner}` },
]);

const snapshot = (): WorkspaceSnapshot => ({
  projects: structuredClone(PROJECTS),
  chats: CHATS.map(([owner, summary]) => ({
    chat: summary,
    project_id: owner,
    folder_id: `${owner}-folder`,
    pinned: false,
    archived: false,
  })),
});

const AGENT_ENTRIES: AgentEntry[] = (Object.keys(AGENTS) as Agent[]).map((id) => ({
  id,
  name: AGENTS[id],
  description: `Your installed ${AGENTS[id]} CLI`,
  availability: { state: "ready", version: "2.1.355", path: `/usr/local/bin/${id}` },
  launch: id,
  needs_download: false,
  last_verified: "2026-12-20",
  installation: null,
  latest_release: null,
  terminal: true,
}));

// ------------------------------------------------------------------------------ the conversation

const FIRST: GhostEvent[] = [
  ev.turnStarted("size"),
  ev.user("size.u", "Show the file size when someone points at Download."),
  ev.toolCall("size-read", {
    title: "Read src/Download.tsx",
    status: "completed",
    locations: [{ path: "src/Download.tsx", line: 1 }],
  }),
  ev.toolCall("size-edit", {
    kind: "edit",
    title: "Edit src/Download.tsx",
    status: "completed",
    locations: [{ path: "src/Download.tsx", line: 1 }],
  }),
  ev.message(
    "size.a",
    [
      "The button shows its size on hover. It asks for it once and keeps it.",
      "- **Pointer and keyboard** both show it.\n- **Until the size is known**, the button stays as it was.",
      "```tsx\nexport function Download({ url }: Props) {\n  const size = useFileSize(url); // asked once\n  return (\n    <a href={url} title={`${size} MB`}>\n      Download\n    </a>\n  );\n}\n```",
      `Both tests pass, and the page is running at ${DEV}.`,
    ].join("\n\n"),
  ),
  ev.messageDone("size.a"),
  ev.turnEnded("size", "end_turn", { durationMs: 18_400 }),
];

/** What the agent does about the note, as `window.film.work` lets it. */
const STEPS = (turn: string): Record<Step, GhostEvent[]> => ({
  read: [
    ev.toolCall(`${turn}-read`, {
      title: "Read src/Download.tsx",
      status: "completed",
      locations: [{ path: "src/Download.tsx", line: 1 }],
    }),
  ],
  edit: [
    ev.toolCall(`${turn}-edit`, {
      kind: "edit",
      title: "Edit src/Download.tsx",
      status: "completed",
      locations: [{ path: "src/Download.tsx", line: 5 }],
    }),
  ],
  run: [
    ev.toolCall(`${turn}-test`, {
      kind: "execute",
      title: "pnpm test download",
      status: "in_progress",
    }),
  ],
  done: [
    ev.toolUpdate(`${turn}-test`, { status: "completed" }),
    ev.message(
      `${turn}.a`,
      "The version and the size now stand under the button. All seven tests pass.",
    ),
    ev.messageDone(`${turn}.a`),
    ev.turnEnded(turn, "end_turn", { durationMs: 21_300 }),
  ],
});

const BEFORE = `export function Download({ url, version }: Props) {
  const size = useFileSize(url); // asked once
  return (
    <a href={url} title={\`\${size} MB\`}>
      Download
    </a>
  );
}`;
const AFTER = `export function Download({ url, version }: Props) {
  const size = useFileSize(url); // asked once
  return (
    <>
      <a href={url}>Download</a>
      <small>
        Version {version} · {size} MB
      </small>
    </>
  );
}`;
const TEST_BEFORE = `test("shows the size on hover", async () => {
  render(<Download url="/cadence.dmg" />);
  await screen.findByTitle("48.2 MB");
});`;
const TEST_AFTER = `test("shows the version and the size", async () => {
  render(<Download url="/cadence.dmg" version="2.4" />);
  await screen.findByText("Version 2.4 · 48.2 MB");
});`;
const FILES: Record<string, readonly [before: string, after: string]> = {
  "src/Download.tsx": [BEFORE, AFTER],
  "src/Download.test.tsx": [TEST_BEFORE, TEST_AFTER],
};

const LISTS = lists(1, {
  capabilities: {
    images: true,
    steer: true,
    interrupt: true,
    resume: true,
    fork: true,
    rewind: true,
    set_model: true,
    set_effort: true,
    permissions: true,
    plans: false,
    usage: true,
    limits: true,
    slash_commands: true,
    add_dirs: true,
    plan_edits: true,
    plan_notes: true,
    autonomy_levels: ["full_auto", "auto_edit", "ask"],
  },
  controls: {
    version: 1,
    access: {
      requested: "acceptEdits",
      effective: "acceptEdits",
      pending: null,
      native_mode: "acceptEdits",
      note: null,
      choices: [
        { value: "default", name: "Ask for approval", description: null, legacy_autonomy: null },
        { value: "acceptEdits", name: "Allow edits", description: null, legacy_autonomy: null },
      ],
    },
    workflow: {
      requested: "execute",
      effective: "execute",
      pending: null,
      native_mode: null,
      note: null,
      choices: [
        { value: "execute", name: "Execute", description: null, legacy_autonomy: null },
        { value: "plan", name: "Plan", description: null, legacy_autonomy: null },
      ],
    },
  },
  options: [
    {
      id: "model",
      name: "Model",
      category: "model",
      description: null,
      pending: null,
      kind: {
        type: "select",
        current: "opus",
        choices: [{ value: "opus", name: "Opus 5.6", description: null, group: null }],
      },
    },
    {
      id: "effort",
      name: "Effort",
      category: "effort",
      description: null,
      pending: null,
      kind: {
        type: "select",
        current: "high",
        choices: [{ value: "high", name: "high", description: null, group: null }],
      },
    },
  ],
});

// ------------------------------------------------------------------------------ the terminal

const GREEN = (text: string) => `\x1b[32m${text}\x1b[39m`;
const DIM = (text: string) => `\x1b[2m${text}\x1b[22m`;
const BLUE = (text: string) => `\x1b[36m${text}\x1b[39m`;

const SERVER = [
  "",
  `${DIM(">")} cadence@2.4.0 dev`,
  `${DIM(">")} vite`,
  "",
  `  ${GREEN("VITE v8.3.5")}  ${DIM("ready in")} 214 ms`,
  "",
  `  ${GREEN("➜")}  Local:   ${BLUE(`http://${DEV}/`)}`,
  "",
].join("\n");
/** As many lines as the docked terminal shows, so none of them scrolls away while they are read. */
const TESTS = [
  `${DIM(">")} cadence@2.4.0 test`,
  `${DIM(">")} vitest run download`,
  "",
  ` ${GREEN("✓")} src/Download.test.tsx ${DIM("(4 tests)")} ${GREEN("41ms")}`,
  `   ${GREEN("✓")} shows the version and the size ${DIM("12ms")}`,
  ` ${GREEN("✓")} src/useFileSize.test.ts ${DIM("(3 tests)")} ${GREEN("9ms")}`,
  "",
  ` ${DIM("Test Files")}  ${GREEN("2 passed")} (2)`,
  `      ${DIM("Tests")}  ${GREEN("7 passed")} (7)`,
].join("\n");

// ------------------------------------------------------------------------------ the numbers

/** A year of edits that grew: most weekdays, few weekends, the same on every load. */
function lineEdits(): LineEditsApi {
  let seed = 11;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const buckets: LineEditBucket[] = [];
  const today = new Date();
  for (let back = 370; back >= 0; back -= 1) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    const grown = 1 - back / 370;
    if (random() > (weekend ? 0.12 + 0.24 * grown : 0.42 + 0.52 * grown)) continue;
    const lines = Math.round((80 + random() * (900 + 5200 * grown * grown)) / 10) * 10;
    const at = day.getTime() + 10 * HOUR;
    const codex = random() < 0.5 ? Math.round(lines * random() * 0.6) : 0;
    buckets.push({ agent: "claude", at, lines: lines - codex });
    if (codex > 0) buckets.push({ agent: "codex", at: at + 2 * HOUR, lines: codex });
  }
  return {
    read: async (since) => ({
      buckets: buckets.filter((bucket) => bucket.at >= since),
      complete: true,
    }),
  };
}

/** What the working chats' agents run, as the Dashboard's cards list it. */
const processes: ProcessesApi = {
  snapshot: async () => ({
    taken_at_ms: Date.now(),
    chats: [
      {
        chat_id: "film-trim",
        agents: [{ pid: 6610, processes: [program(6610, null, "codex.exe", "codex", 88)] }],
        tasks: [
          {
            task_id: "waveform",
            kind: "agent",
            title: "Find where the waveform is drawn",
            agent_type: "Explore",
            tool_call_id: null,
            parent_task_id: null,
            backgrounded: true,
            status: "running",
            activity: "Reading Waveform.tsx",
            tool_uses: 9,
            tokens: null,
            duration_ms: null,
            started_at: Date.now() - 48_000,
            ended_at: null,
            prompt: null,
            summary: null,
            summary_truncated: null,
          },
        ],
      },
      {
        chat_id: "film-pricing",
        agents: [{ pid: 7120, processes: [program(7120, null, "opencode.exe", "opencode", 143)] }],
        tasks: [],
      },
    ],
  }),
  stop: async () => {},
};
const program = (
  pid: number,
  parent: number | null,
  name: string,
  command: string,
  megabytes: number,
) => ({
  pid,
  parent,
  name,
  command,
  started_ms: Date.now() - 12 * MINUTE,
  cpu_ms: 4000,
  memory_bytes: megabytes * 1024 * 1024,
});

function projectNumbers(): void {
  projectOverviewApi.read = async (projectId) => {
    const own = CHATS.filter(([owner]) => owner === projectId).map(([, summary]) => summary);
    const activity = Array.from({ length: 30 }, (_, back) => ({
      at: Date.now() - back * DAY - 2 * HOUR,
      turns:
        back % 7 === 5 || back % 7 === 6 ? 2 : Math.round(5 + ((back * 7) % 11) + (30 - back) / 4),
    }));
    const turns = activity.reduce((sum, bucket) => sum + bucket.turns, 0);
    const claude = Math.round(turns * 0.58);
    const codex = Math.round(turns * 0.27);
    return {
      project_id: projectId,
      chats: own.length,
      active_this_week: own.length,
      turns,
      worked_ms: 14 * HOUR + 23 * MINUTE,
      lines: 18_342,
      lines_complete: true,
      tokens: 48_200_000,
      agents: [
        { agent: "claude", turns: claude, chats: 1 },
        { agent: "codex", turns: codex, chats: 1 },
        { agent: "cursor", turns: turns - claude - codex, chats: 1 },
      ],
      chat_turns: own.map((summary, index) => ({
        chat_id: summary.id,
        turns: 46 - index * 13,
        last_turn_at: summary.updated_at,
      })),
      activity,
    };
  };
  const values = new Map([
    ["CDN_TOKEN", { value: "", secret: true, at: Date.now() - 3 * HOUR }],
    [
      "DATABASE_URL",
      { value: "postgres://localhost:5432/cadence", secret: false, at: Date.now() - 2 * DAY },
    ],
    ["NODE_ENV", { value: "development", secret: false, at: Date.now() - 9 * DAY }],
  ]);
  const read = async (projectId: string) => ({
    project_id: projectId,
    entries: [...values]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, { value, secret, at }]) => ({
        name,
        secret,
        value: secret ? null : value,
        unreadable: false,
        updated_at: at,
      })),
    unavailable: null,
    max_entries: 48,
    max_bytes: 48 * 1024,
  });
  projectEnvApi.read = read;
  projectEnvApi.set = async (projectId, entries) => {
    for (const { name, value, secret } of entries)
      values.set(name, { value, secret, at: Date.now() });
    return read(projectId);
  };
  projectEnvApi.remove = async (projectId, name) => {
    values.delete(name);
    return read(projectId);
  };
  worktreeRecoveryApi.list = async () => [];
}

// ------------------------------------------------------------------------------ the profile

const preferences: SetupSnapshot = {
  cold_start: false,
  notice: null,
  preferences: {
    revision: 1,
    step: "project",
    motion: "full",
    appearance: getAppearancePreference(),
    theme: getThemePreference(),
    text_size: getTextSizePreference(),
    completed: true,
    first_project_id: "cadence",
    tour_seen: [],
    general: { ...DEFAULT_GENERAL },
  },
};
const setup: SetupApi = {
  snapshot: async () => structuredClone(preferences),
  apply: async (revision, action) => {
    if (revision !== preferences.preferences.revision) throw new Error("Setup changed.");
    if (action.type === "appearance") preferences.preferences.appearance = action.value;
    if (action.type === "theme") preferences.preferences.theme = action.value;
    preferences.preferences.revision += 1;
    return structuredClone(preferences);
  },
};
const info: AppInfo = {
  app_version: "0.30.0",
  tauri_version: "2.12.5",
  os: "windows",
  os_version: "11",
  arch: "x86_64",
  data_dir: "C:/fixture/ghost",
  device: null,
  profile: { id: "local", kind: "local", display_name: "Local", created_at: 1 },
  profile_switching: false,
  db: null,
  glass: "none",
  launch: { type: "normal" },
  notices: [],
  recovery_notice: null,
  fatal: null,
  media: true,
  media_notice: null,
};

// ------------------------------------------------------------------------------ the window

/** The @font-face rules this window has, with addresses a frame in it can follow. */
const faces = () =>
  [...document.styleSheets]
    .flatMap((sheet) => {
      try {
        return [...sheet.cssRules];
      } catch {
        return [];
      }
    })
    .filter((rule) => rule instanceof CSSFontFaceRule)
    .map((rule) => rule.cssText)
    .join("\n");

function day() {
  const browser = new FixtureBrowser((url) =>
    url.includes(DEV) ? { title: CADENCE_TITLE, html: cadencePage(faces()) } : null,
  );
  window.browserFixture = browser.controls;
  const commands = agentTerminalFixture("C:/work/cadence");

  const history = [...FIRST];
  let receive: ((batch: EventBatch) => void) | null = null;
  let turn = "size";
  const say = (events: readonly GhostEvent[]) => {
    const start = history.length;
    history.push(...events);
    receive?.(frame(CHAT, start, events));
  };
  const transport = withPreviewContext(
    new FakeTransport({
      accounts: createAccountsFixture(["Work"], { mainSession: 34 }),
      agentsList: async () => structuredClone(AGENT_ENTRIES),
      chatsList: async () => structuredClone(CHATS.map(([, summary]) => summary)),
      lists: async () => structuredClone(LISTS),
      attach: async (id, onFrame) => {
        const summary = CHATS.find(([, entry]) => entry.id === id)?.[1];
        if (!summary) throw new Error("Unknown chat in the film.");
        const events = id === CHAT ? history : FIRST;
        if (id === CHAT) receive = onFrame;
        return attachResult(
          id,
          events.length,
          historyPage(id, items(numbered(events.map((event) => [null, event] as const)))),
          { chat: summary, session: sessionInfo({ status: summary.status }) },
        );
      },
      send: unavailable,
      interrupt: async () => {
        browser.controls.stops.push("interrupt");
      },
      chatCreate: unavailable,
      start: unavailable,
    }),
  );
  // As the store answers: the chats and projects with these words in their names, newest first.
  transport.search = {
    search: async (query) => {
      const has = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());
      return {
        chats: CHATS.filter(([, { title }]) => has(title ?? "")).map(([owner, summary]) => ({
          id: summary.id,
          title: summary.title ?? "",
          project: owner,
          snippet: null,
          archived: false,
        })),
        projects: PROJECTS.filter(({ name }) => has(name)).map(({ id, name }) => ({ id, name })),
      };
    },
  };
  const { composer, images } = notesFixture(browser.controls, (id, text) => {
    turn = id;
    say([ev.session({ status: "running" }), ev.turnStarted(id), ev.user(`${id}.u`, text)]);
  });
  transport.composer = { ...transport.composer, ...composer };
  transport.changes = {
    ...transport.changes,
    snapshot: async () => ({
      checkpoint: {
        id: "film-checkpoint",
        turn_id: "size",
        created_at: 0,
        file_count: 12,
        total_bytes: 8000,
        warnings: [],
      },
      files: Object.entries(FILES).map(([path, [before, after]]) => ({
        path,
        kind: "modified" as const,
        before_bytes: before.length,
        after_bytes: after.length,
        binary: false,
      })),
      unavailable_reason: null,
    }),
    diff: async (_chat, _checkpoint, path): Promise<ChangeDiff> => ({
      path,
      before: FILES[path]?.[0] ?? null,
      after: FILES[path]?.[1] ?? "",
      binary: false,
      truncated: false,
      after_sha256: `film-${path}`,
    }),
  };
  let command: AgentCommand | null = null;
  window.film = {
    work: (step) => {
      say(STEPS(turn)[step]);
      if (step === "run") command = commands.start(CHAT, "pnpm test download");
      if (step === "done") {
        if (command) commands.end(command, 0, false);
        say([ev.session({ status: "ready" })]);
      }
      if (step === "edit") {
        const line = browser.controls.page()?.querySelector("small");
        if (line) line.hidden = false;
      }
    },
    tests: () => {
      if (!command) throw new Error("The tests have not been started.");
      commands.print(command, TESTS);
    },
  };
  const workspace: WorkspaceApi = {
    snapshot: async () => snapshot(),
    createProject: unavailable,
    updateProject: unavailable,
    addFolder: unavailable,
    rename: unavailable,
    pin: unavailable,
    setRole: unavailable,
    archive: unavailable,
    move: unavailable,
    preview: unavailable,
    folderMatches: fixtureFolderMatches(snapshot),
    createChat: unavailable,
  };
  browserPanels.set(CHAT, { open: false, full: false });
  void browser.open(CHAT, DEV, true);
  // The development server has been up since before the film begins.
  commands.print(commands.start(CHAT, "pnpm dev"), SERVER);
  const whole = Object.assign(transport, {
    images,
    browser: new BrowserStore(browser),
    projectTools: terminalPanelFixture(),
    agentTerminals: commands,
  });
  return {
    transport: whole,
    app: new AppStore(whole),
    workspace: new WorkspaceStore(workspace),
    edits: lineEdits(),
    cleared: new DashboardCleared(null),
  };
}

/** The day itself, made once: StrictMode builds a component's state twice. */
let made: ReturnType<typeof day> | null = null;

function Film() {
  const [fixture] = useState(() => {
    made ??= day();
    return made;
  });
  /** Settings, and the row it opens on. */
  const [settings, setSettings] = useState<{ readonly setting?: string } | null>(null);
  const [dashboard, setDashboard] = useState(false);
  const [open, setOpen] = useState({ id: CHAT });
  // As App.tsx has them: the chats stay mounted behind Settings, and the Dashboard opens over them.
  return (
    <>
      <Kept away={settings !== null} className="app-view">
        <ChatsScreen
          active={settings === null}
          app={fixture.app}
          transport={fixture.transport}
          workspace={fixture.workspace}
          info={info}
          setup={setup}
          openChatRequest={open}
          dashboardOpen={dashboard}
          onDashboard={() => setDashboard((is) => !is)}
          onSettings={() => setSettings({})}
          onTheme={() => setSettings({ setting: "Theme" })}
          onAutomations={() => {}}
          onCustomize={() => {}}
          onDiagnostics={() => {}}
          onRecoveryDismissed={() => {}}
        />
      </Kept>
      {settings ? (
        <SettingsScreen
          profiles={oneProfile}
          initialPage="appearance"
          initialSetting={settings.setting}
          info={info}
          setup={setup}
          workspace={fixture.workspace}
          agents={{ app: fixture.app, transport: fixture.transport }}
          onBack={() => setSettings(null)}
          onDiagnostics={() => {}}
          onSetup={() => {}}
        />
      ) : null}
      {dashboard && !settings ? (
        <Dashboard
          app={fixture.app}
          workspace={fixture.workspace}
          api={processes}
          lineEdits={fixture.edits}
          cleared={fixture.cleared}
          stopChat={async () => {}}
          onClose={() => setDashboard(false)}
          onOpenChat={(id) => setOpen({ id })}
        />
      ) : null}
    </>
  );
}

export function mountFilmPreview(container: HTMLElement): void {
  projectNumbers();
  createRoot(container).render(
    <StrictMode>
      <Film />
    </StrictMode>,
  );
}
