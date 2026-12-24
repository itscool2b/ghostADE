/**
 * The website's pictures of the app with each agent (`?preview=agent-windows&agent=<id>`,
 * apps/web/scripts/product-images.mjs): one invented workspace behind the app's real screens, in
 * which nine agents have a chat each. `agent` says whose is open, beside five or six of the others,
 * and each shows something else the app does, one that agent's driver really gives: a finished
 * answer, a plan to approve, an edit, a permission, the docked terminal, a diagram, waiting
 * messages, a question and a table. `any` is a tenth chat, for the menu that hands a chat from one
 * agent to another. Everything fits the window, so nothing is cut. No native command runs.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEntry,
  AppInfo,
  Capabilities,
  ChatSnapshot,
  ChatSummary,
  GhostEvent,
  ProjectSummary,
  SessionLists,
  SetupSnapshot,
  WorkspaceSnapshot,
} from "../bindings";
import { ChatsScreen } from "../components/chat/ChatsScreen";
import {
  getAppearancePreference,
  getTextSizePreference,
  getThemePreference,
} from "../lib/appearance";
import { AppStore } from "../lib/chat/appStore";
import {
  attachResult,
  chatSummary,
  ev,
  FakeTransport,
  historyPage,
  items,
  lists,
  numbered,
  sessionInfo,
} from "../lib/chat/testing";
import { DEFAULT_GENERAL, type SetupApi } from "../lib/setup";
import { type WorkspaceApi, WorkspaceStore } from "../lib/workspace";
import { createAccountsFixture } from "./accountsFixture";
import { fixtureFolderMatches } from "./folderMatches";
import { withPreviewContext } from "./previewContext";
import { agentTerminalFixture, terminalPanelFixture } from "./terminalPanelFixture";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const unavailable = async (): Promise<never> => {
  throw new Error("This preview is only a picture.");
};

const NAMES = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  grok: "Grok Build",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  omp: "oh-my-pi",
  hermes: "Hermes",
} as const;
type Agent = keyof typeof NAMES;

/** The pictures: one for each agent, and one of the menu that hands a chat from one to another. */
type Shot = Agent | "any";

/** A chat: where it stands, and what was said. */
interface Scene {
  /** The agent, where the picture is not named after it. */
  readonly agent?: Agent;
  readonly project: "cadence" | "website";
  readonly title: string;
  readonly ago: number;
  readonly status?: ChatSummary["status"];
  /** It waits for the person. */
  readonly needs?: boolean;
  readonly events: readonly GhostEvent[];
  readonly queue?: readonly string[];
  /** The access level, the model and the effort its message box names. */
  readonly access: string;
  readonly model?: string;
  readonly effort?: string;
}

const read = (path: string, line = 1) =>
  ev.toolCall(`read-${path}`, {
    title: `Read ${path}`,
    status: "completed",
    locations: [{ path, line }],
  });
const search = (words: string) =>
  ev.toolCall(`search-${words}`, {
    kind: "search",
    title: `Search for ${words}`,
    status: "completed",
  });
const run = (command: string, status: "completed" | "in_progress" = "completed") =>
  ev.toolCall(`run-${command}`, { kind: "execute", title: command, status });
const edit = (path: string, before: string, after: string, line = 1) =>
  ev.toolCall(`edit-${path}`, {
    kind: "edit",
    title: `Edit ${path}`,
    status: "completed",
    locations: [{ path, line }],
    content: [{ type: "diff", path, old_text: before, new_text: after, truncated: null }],
  });
const says = (id: string, ...parts: string[]): GhostEvent[] => [
  ev.message(id, parts.join("\n\n")),
  ev.messageDone(id),
];

const SCENES: Record<Shot, Scene> = {
  claude: {
    project: "cadence",
    title: "Speed up the waveform",
    ago: MINUTE,
    access: "Allow edits",
    model: "Opus 5.6",
    effort: "high",
    events: [
      ev.turnStarted("waveform"),
      ev.user("waveform.u", "The waveform stutters when I zoom in. Can you fix it?"),
      search("drawPeak"),
      read("src/Waveform.tsx"),
      edit(
        "src/Waveform.tsx",
        "for (const sample of samples) drawPeak(sample);",
        "for (let x = 0; x < width; x++) drawPeak(x, peaks.max(from + x * step, step));",
        24,
      ),
      run("pnpm test waveform"),
      ...says(
        "waveform.a",
        "It drew the whole recording again at every step. Now it draws only what you can see:",
        "```tsx\nuseFrame(() => {\n  for (let x = 0; x < width; x++)\n    drawPeak(x, peaks.max(from + x * step, step));\n});\n```",
        "- **Zooming** stays at 120 frames a second on a three-hour recording.\n- **Memory** is down from 410 MB to 96 MB, and all 14 tests pass.",
      ),
      ev.turnEnded("waveform", "end_turn", { durationMs: 48_200 }),
    ],
  },
  codex: {
    project: "cadence",
    title: "Trim the silences",
    ago: 2 * MINUTE,
    status: "running",
    needs: true,
    access: "Workspace access",
    model: "GPT-6 Astra",
    effort: "high",
    events: [
      ev.turnStarted("trim"),
      ev.user("trim.u", "Add a button that cuts the silences out of a recording."),
      {
        type: "permission_requested",
        request_id: "trim-plan",
        tool_call_id: null,
        title: "Carry out this plan?",
        kind: "switch_mode",
        raw_input: {
          plan: [
            "# Trim the silences",
            "",
            "One button takes out every pause. One undo brings them all back.",
            "",
            "1. Find the pauses: quieter than -42 dB for longer than 0.6 seconds.",
            "2. Shade them on the waveform first, so nothing is cut unseen.",
            "3. Cut them all as a single edit.",
            "4. Try it on the four sample recordings.",
          ].join("\n"),
        },
        content: [],
        locations: [],
        options: [
          { option_id: "allow", kind: "allow_once", label: "Approve plan" },
          { option_id: "deny", kind: "reject_once", label: "Keep planning" },
        ],
        truncated: null,
      },
    ],
  },
  cursor: {
    project: "cadence",
    title: "Export to MP3",
    ago: 4 * MINUTE,
    status: "running",
    access: "Allow edits",
    model: "Auto",
    events: [
      ev.turnStarted("mp3"),
      ev.user("mp3.u", "Let people export to MP3 as well as WAV."),
      edit(
        "src/export.ts",
        "export function save(track: Track) {\n  return encodeWav(track);\n}",
        "const FORMATS = { wav: encodeWav, mp3: encodeMp3 };\n\nexport function save(track: Track, format: Format) {\n  return FORMATS[format](track);\n}",
        12,
      ),
      ...says("mp3.a", "WAV stays as it was. Now I check both formats."),
      run("pnpm test export", "in_progress"),
    ],
  },
  omp: {
    project: "cadence",
    title: "Add keyboard shortcuts",
    ago: 7 * MINUTE,
    status: "running",
    needs: true,
    access: "Full access",
    events: [
      ev.turnStarted("keys"),
      ev.user("keys.u", "Add keyboard shortcuts for the player."),
      read("src/Player.tsx"),
      search("onKeyDown"),
      ...says(
        "keys.a",
        "The player has no shortcuts yet, and Space scrolls the page. I need one decision before I write them.",
      ),
      {
        type: "ui_request",
        request_id: "keys-question",
        prompt: {
          type: "questions",
          message: "Choose the player’s keys",
          questions: [
            {
              id: "play",
              header: "Play",
              question: "Which key should play and pause?",
              options: [
                { label: "Space", description: "What most players use." },
                { label: "K", description: "What video editors use, with J and L beside it." },
              ],
              multi_select: false,
              allow_free_text: false,
            },
          ],
        },
      },
    ],
  },
  antigravity: {
    project: "cadence",
    title: "How an import works",
    ago: 26 * MINUTE,
    access: "Ask for approval",
    events: [
      ev.turnStarted("import"),
      ev.user("import.u", "What happens when I drop a recording on the window?"),
      search("onDrop"),
      read("src/import/index.ts"),
      ...says(
        "import.a",
        "The file is copied first, so the original is never touched. Then two jobs run at once:",
        "```mermaid\nflowchart LR\n  Drop[Drop a file] --> Copy[Copy it]\n  Copy --> Peaks[Draw the waveform]\n  Copy --> Words[Find the words]\n  Peaks --> Open[Open the recording]\n  Words --> Open\n```",
        "- **The waveform** is ready in about two seconds.\n- **The words** come in while you listen.",
      ),
      ev.turnEnded("import", "end_turn", { durationMs: 21_300 }),
    ],
  },
  opencode: {
    project: "website",
    title: "New pricing page",
    ago: 3 * MINUTE,
    status: "running",
    access: "Build",
    events: [
      ev.turnStarted("pricing"),
      ev.user("pricing.u", "Build the new pricing page, and run it so I can look."),
      read("src/pages/index.astro"),
      edit("src/pages/pricing.astro", "", "<Pricing plans={plans} />", 1),
      run("pnpm dev"),
      ...says(
        "pricing.a",
        "It is up at localhost:4321/pricing, with both plans and the questions people ask most.",
      ),
    ],
  },
  grok: {
    project: "website",
    title: "Fix the broken links",
    ago: 5 * MINUTE,
    status: "running",
    needs: true,
    access: "Ask for approval",
    events: [
      ev.turnStarted("links"),
      ev.user("links.u", "Some links on the docs pages are dead. Find them and fix them."),
      search("/guide/"),
      edit("docs/getting-started.md", "/guide/install", "/docs/install", 8),
      ...says(
        "links.a",
        "Fifteen links were dead, for two reasons:",
        "- **Eleven** pointed to the old guide. They point to the new one now.\n- **Four** pointed to pages that are gone. They lead to what replaced them.",
        "One command checks every link on the site:",
      ),
      ev.toolCall("run-links", { kind: "execute", title: "pnpm check:links" }),
      {
        ...ev.permission("links-permission"),
        title: "Run pnpm check:links",
        raw_input: { command: "pnpm check:links" },
      } as GhostEvent,
    ],
  },
  pi: {
    project: "website",
    title: "Write the release notes",
    ago: 9 * MINUTE,
    status: "running",
    access: "Full access",
    queue: [
      "Thank the people who sent bug reports",
      "Then put it on the website and open a pull request",
    ],
    events: [
      ev.turnStarted("notes"),
      ev.user("notes.u", "Write the release notes for 2.4 from the commits since 2.3."),
      run("git log v2.3..HEAD --oneline"),
      ...says(
        "notes.a",
        "There are 38 commits since 2.3. Three of them matter to people who use Cadence:",
        "1. **Exports are twice as fast**, and they no longer stop when the lid closes.\n2. **Recordings open where you left them**, down to the second.\n3. **The waveform** stays smooth at every zoom.",
        "The rest are fixes, so they get one line each.",
      ),
      read("CHANGELOG.md"),
    ],
  },
  hermes: {
    project: "website",
    title: "This week’s feedback",
    ago: 42 * MINUTE,
    access: "Ask for approval",
    events: [
      ev.turnStarted("feedback"),
      ev.user("feedback.u", "Read this week’s feedback. What do people want most?"),
      read("feedback/week-51.csv"),
      ...says(
        "feedback.a",
        "64 messages came in, and half of them ask for the same three things:",
        "| Wish | Messages | Where it stands |\n| --- | --- | --- |\n| Export to MP3 | 17 | Being built now |\n| Cut out the silences | 9 | Its plan waits for you |\n| Shortcuts for the player | 6 | Nobody is on it yet |",
        "Eleven more are thank-you notes. The best one is from a radio station that now edits its whole morning show in Cadence.",
      ),
      ev.turnEnded("feedback", "end_turn", { durationMs: 33_700 }),
    ],
  },
  any: {
    agent: "codex",
    project: "cadence",
    title: "Fix the build server",
    ago: 12 * MINUTE,
    access: "Workspace access",
    model: "GPT-6 Astra",
    effort: "high",
    events: [
      ev.turnStarted("build"),
      ev.user("build.u", "The tests pass here and fail on the build server. Why?"),
      run("gh run view --log-failed"),
      read("src/audio/device.ts"),
      ...says(
        "build.a",
        "The build server has no sound card, so the first test stops where it opens one.",
        "- **Here** it finds your speakers.\n- **There** it finds nothing.",
        "Two ways to go on:",
        "1. Let the tests use a silent device.\n2. Give the server a virtual one.",
        "I would take the first.",
      ),
      ev.turnEnded("build", "end_turn", { durationMs: 26_100 }),
    ],
  },
};
const SHOTS = Object.keys(SCENES) as Shot[];
const AGENTS = Object.keys(NAMES) as Agent[];
const idOf = (shot: Shot) => `window-${shot}`;
const agentOf = (shot: Shot): Agent => (shot === "any" ? (SCENES.any.agent ?? "claude") : shot);

/** Whose chat is open. */
const OPEN =
  SHOTS.find((shot) => shot === new URLSearchParams(location.search).get("agent")) ?? "claude";

/** The sidebar's chats, as many as fit: the open one takes the last place of its project. */
const USUAL: readonly Shot[] = ["claude", "codex", "cursor", "opencode", "grok", "pi"];
const LISTED = USUAL.includes(OPEN)
  ? USUAL
  : USUAL.with(SCENES[OPEN].project === "cadence" ? 2 : 5, OPEN);
/** One chat waits for the person: the open one, or else the one with the plan. */
const WAITING = SCENES[OPEN].needs ? OPEN : "codex";

// ------------------------------------------------------------------------------ the workspace

const project = (id: "cadence" | "website", color: string): ProjectSummary => ({
  id,
  name: id,
  folders: [
    {
      id: `${id}-folder`,
      project_id: id,
      display_name: id,
      path: `C:/work/${id}`,
      folder_state: "ok",
      unavailable_reason: null,
      kind: "git",
      git_remote_url: null,
      git_default_branch: "main",
    },
  ],
  color,
  default_agent: null,
  default_model: null,
  created_at: Date.now() - 2000 * HOUR,
  updated_at: Date.now() - HOUR,
});
const PROJECTS = [project("cadence", "#d98a6a"), project("website", "#7fa7d6")];
/** The open chat's project stands first: the list has the newest at its top. */
for (const each of PROJECTS) if (each.id === SCENES[OPEN].project) each.created_at += HOUR;

const CHATS = LISTED.map((shot): ChatSummary => {
  const { project, title, status = "ready", ago } = SCENES[shot];
  return chatSummary(idOf(shot), {
    title,
    agent_id: agentOf(shot),
    agent_name: NAMES[agentOf(shot)],
    folder: `C:/work/${project}`,
    status,
    needs_attention: shot === WAITING,
    created_at: Date.now() - ago - HOUR,
    updated_at: Date.now() - ago,
  });
});

const snapshot = (): WorkspaceSnapshot => ({
  projects: structuredClone(PROJECTS),
  chats: LISTED.map((shot, index) => ({
    chat: CHATS[index] as ChatSummary,
    project_id: SCENES[shot].project,
    folder_id: `${SCENES[shot].project}-folder`,
    pinned: false,
    archived: false,
  })),
});

/** What each was at when these were made. */
const VERSIONS: Record<Agent, string> = {
  claude: "2.1.355",
  codex: "0.170.0",
  cursor: "2026.12.18",
  grok: "1.0.70",
  opencode: "2.1.4",
  antigravity: "1.4.7",
  pi: "1.7.0",
  omp: "18.12.6",
  hermes: "0.22.5",
};
const ENTRIES: AgentEntry[] = AGENTS.map((id) => ({
  id,
  name: NAMES[id],
  description: `Your installed ${NAMES[id]} CLI`,
  availability: { state: "ready", version: VERSIONS[id], path: `/usr/local/bin/${id}` },
  launch: id,
  needs_download: false,
  last_verified: "2026-12-20",
  installation: null,
  latest_release: null,
  terminal: true,
}));

// ------------------------------------------------------------------------------ the chats

const CAPABILITIES: Capabilities = {
  images: true,
  steer: true,
  interrupt: true,
  resume: true,
  fork: true,
  rewind: true,
  set_model: true,
  set_effort: true,
  permissions: true,
  plans: true,
  usage: true,
  limits: true,
  slash_commands: true,
  add_dirs: true,
  plan_edits: true,
  plan_notes: true,
  autonomy_levels: ["full_auto", "auto_edit", "ask"],
};

/** One choice in a list of one: what the message box names, without the list behind it. */
const only = (value: string) => ({ value, name: value, description: null, legacy_autonomy: null });
const select = (id: "model" | "effort", name: string, value: string) => ({
  id,
  name,
  category: id,
  description: null,
  pending: null,
  kind: {
    type: "select" as const,
    current: value,
    choices: [{ value, name: value, description: null, group: null }],
  },
});
const listsOf = ({ access, model = "Default", effort }: Scene): SessionLists =>
  lists(1, {
    capabilities: CAPABILITIES,
    controls: {
      version: 1,
      access: {
        requested: access,
        effective: access,
        pending: null,
        native_mode: null,
        note: null,
        choices: [only(access)],
      },
      workflow: {
        requested: "Execute",
        effective: "Execute",
        pending: null,
        native_mode: null,
        note: null,
        choices: [only("Execute"), only("Plan")],
      },
    },
    options: [
      select("model", "Model", model),
      ...(effort ? [select("effort", "Effort", effort)] : []),
    ],
  });

/** What a chat's session says when the window joins it. */
const joined = (shot: Shot, chat: ChatSummary): Partial<ChatSnapshot> => {
  const { queue = [] } = SCENES[shot];
  return {
    chat,
    session: sessionInfo({
      agent_name: NAMES[agentOf(shot)],
      status: chat.status,
      queue_wait: queue.length ? { reason: "working" } : null,
    }),
    queue: queue.map((preview, index) => ({
      prompt_id: `queued-${index + 1}`,
      preview,
      held: false,
      created_at: index + 1,
    })),
  };
};

const GREEN = (text: string) => `\x1b[32m${text}\x1b[39m`;
const DIM = (text: string) => `\x1b[2m${text}\x1b[22m`;
const BLUE = (text: string) => `\x1b[36m${text}\x1b[39m`;
/** As many lines as the terminal shows. */
const SERVER = [
  `${DIM(">")} website@2.4.0 dev`,
  `${DIM(">")} vite dev`,
  "",
  `  ${GREEN("VITE v8.3.5")}  ${DIM("ready in")} 214 ms`,
  "",
  `  ${GREEN("➜")}  Local:   ${BLUE("http://localhost:4321/")}`,
  `  ${GREEN("➜")}  Network: ${DIM("use --host to expose")}`,
].join("\n");

function fixture() {
  const commands = agentTerminalFixture("C:/work/website");
  let serving = false;
  const transport = withPreviewContext(
    new FakeTransport({
      accounts: createAccountsFixture(["Work"], { mainSession: 34 }),
      agentsList: async () => structuredClone(ENTRIES),
      chatsList: async () => structuredClone(CHATS),
      lists: async (id) =>
        structuredClone(listsOf(SCENES[SHOTS.find((shot) => idOf(shot) === id) ?? OPEN])),
      attach: async (id) => {
        const index = LISTED.findIndex((shot) => idOf(shot) === id);
        const shot = LISTED[index];
        const chat = CHATS[index];
        if (!shot || !chat) throw new Error("Unknown chat in the picture.");
        const { events } = SCENES[shot];
        // Its server starts once the chat is open, which opens the terminal under it.
        if (shot === "opencode" && !serving) {
          serving = true;
          setTimeout(() => commands.print(commands.start(id, "pnpm dev"), SERVER), 300);
        }
        return attachResult(
          id,
          events.length,
          historyPage(id, items(numbered(events.map((event) => [null, event] as const)))),
          joined(shot, chat),
        );
      },
      send: unavailable,
      chatCreate: unavailable,
      start: unavailable,
    }),
  );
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
  const whole = Object.assign(transport, {
    projectTools: terminalPanelFixture(),
    agentTerminals: commands,
  });
  return {
    transport: whole,
    app: new AppStore(whole),
    workspace: new WorkspaceStore(workspace),
  };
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
  apply: async () => structuredClone(preferences),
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

/** The window itself, made once: StrictMode builds a component's state twice. */
let made: ReturnType<typeof fixture> | null = null;

function AgentWindow() {
  const [{ app, transport, workspace }] = useState(() => {
    made ??= fixture();
    return made;
  });
  const [request] = useState({ id: idOf(OPEN) });
  return (
    <ChatsScreen
      active
      app={app}
      transport={transport}
      workspace={workspace}
      info={info}
      setup={setup}
      openChatRequest={request}
      onSettings={() => {}}
      onTheme={() => {}}
      onAutomations={() => {}}
      onCustomize={() => {}}
      onDiagnostics={() => {}}
      onRecoveryDismissed={() => {}}
    />
  );
}

export function mountAgentWindowsPreview(container: HTMLElement): void {
  createRoot(container).render(
    <StrictMode>
      <AgentWindow />
    </StrictMode>,
  );
}
