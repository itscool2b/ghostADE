/**
 * The whole window over two chats whose agents do only what they are told (`?preview=calm`): one
 * nothing was ever sent to, and one with a few finished turns, the first of them on an older page.
 * `window.calm` says what the core says of them: the agent stops, starts, is ready, is being
 * stopped; the window lost its place and joins the chat again, or is refused at first; a message
 * waits for the agent; a turn begins, goes on and ends. Settings opens over the chats from its own
 * row. Nothing changes by itself, so whatever moves was moved by the one thing that was said
 * (scripts/check-calm.mjs). `&chat=calm-long` adds one with a turn of four hundred steps under way,
 * after thirty finished ones (scripts/measure-smooth.mjs). No native command runs.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEntry,
  AppInfo,
  ChatSummary,
  EventBatch,
  GhostEvent,
  HistoryPage,
  ProjectSummary,
  SessionStatus,
  WorkspaceSnapshot,
} from "../bindings";
import { ChatsScreen } from "../components/chat/ChatsScreen";
import { Kept } from "../components/Kept";
import { PullsContext } from "../components/pulls/FromIssue";
import { SettingsScreen } from "../components/settings/SettingsScreen";
import type { ChangesTransport } from "../lib/changes";
import { AppStore } from "../lib/chat/appStore";
import {
  attachResult,
  chatSummary,
  ev,
  FakeTransport,
  frame,
  historyPage,
  isStored,
  items,
  lists,
  sessionInfo,
} from "../lib/chat/testing";
import type { EventEntry } from "../lib/chat/transcript";
import { type WorkspaceApi, WorkspaceStore } from "../lib/workspace";
import { worktreeChatApi } from "../lib/worktreeChat";
import { worktreeRecoveryApi } from "../lib/worktreeRecovery";
import { fixtureFolderMatches } from "./folderMatches";
import { withPreviewContext } from "./previewContext";
import { oneProfile } from "./profilesFixture";
import { pullsFixture } from "./pullsFixture";
import { createSetupFixture } from "./setupFixture";

type Chat = "calm-empty" | "calm-full" | "calm-long";
type Part = "wait" | "begin" | "think" | "read" | "say" | "end";

export interface CalmControls {
  /** The agent of a chat is now this. */
  readonly status: (chat: Chat, status: SessionStatus) => void;
  /** The window lost its place in the chat, and joins it again; `refuse` times it is told no. */
  readonly lose: (chat: Chat, refuse?: number) => void;
  /** A turn, a part at a time: its message may wait first, for an agent that starts. */
  readonly turn: (chat: Chat, part: Part) => void;
  /** Its agent works for so long: steps whose output comes in pieces, and words between them. */
  readonly work: (chat: Chat, ms: number) => Promise<void>;
}

declare global {
  interface Window {
    calm?: CalmControls;
  }
}

const now = Date.now();
const project: ProjectSummary = {
  id: "shop",
  name: "storefront",
  folders: [
    {
      id: "shop-folder",
      project_id: "shop",
      display_name: "storefront",
      path: "C:/Projects/storefront",
      folder_state: "ok",
      unavailable_reason: null,
      kind: "git",
      git_remote_url: null,
      git_default_branch: "main",
    },
  ],
  color: null,
  default_agent: null,
  default_model: null,
  created_at: 1,
  updated_at: 1,
};
const repos = new URLSearchParams(location.search).has("repos");
if (repos) {
  const primary = project.folders[0];
  if (primary)
    for (const name of ["service", "long-folder-name-for-the-shopping-website-design-system"])
      project.folders.push({
        ...primary,
        id: name,
        display_name: name,
        path: ["C:/Projects", name].join("/"),
      });
}
const claude: AgentEntry = {
  id: "claude",
  name: "Claude Code",
  description: "Your installed Claude Code CLI",
  availability: { state: "ready", version: "2.1.355", path: "C:/Tools/claude.exe" },
  launch: "claude",
  needs_download: false,
  last_verified: "2026-12-20",
  installation: null,
  latest_release: null,
  terminal: true,
};
const chat = (id: Chat, title: string, ago: number): ChatSummary =>
  chatSummary(id, {
    title,
    agent_id: "claude",
    agent_name: "Claude Code",
    folder: "C:/Projects/storefront",
    status: "ready",
    created_at: now - ago,
    updated_at: now - ago,
  });

const ANSWERS = {
  cent: [
    "Why is the checkout total a cent off?",
    "The total was rounded per line before tax. It now rounds once, at the end, and the three totals that were a cent off match the receipts.",
  ],
  refunds: [
    "And the refunds?",
    "They were rounded twice, once for each line and once for the whole.\n\n- Orders in another currency keep four places until the end.\n- Three tests hold it.",
  ],
  docs: [
    "Write down how it rounds.",
    "`docs/totals.md` says it in four sentences, with the example from the receipt.",
  ],
} as const;
const TOLD: readonly (readonly [string, GhostEvent])[] = Object.entries(ANSWERS).flatMap(
  ([turn, [asked, answer]]) =>
    [
      ev.turnStarted(turn),
      ev.user(`${turn}.u`, asked),
      ev.toolCall(`${turn}-read`, { title: "Read src/totals.ts", status: "completed" }),
      ev.message(`${turn}.a`, answer),
      ev.messageDone(`${turn}.a`),
      ev.turnEnded(turn, "end_turn", { durationMs: 21_000 }),
    ].map((event) => [turn, event] as const),
);

const ASKED = "Check the receipts of last month too.";

const OUTPUT = Array.from({ length: 24 }, (_, at) => `ok ${at + 1} - receipt ${1000 + at} adds up`);
const shown = (lines: number) => [
  { type: "text" as const, text: OUTPUT.slice(0, lines).join("\n"), truncated: null },
];
/** One step of a long turn: a command with its output, a file read, a file searched. */
const step = (id: string, at: number): GhostEvent =>
  at % 3 === 0
    ? ev.toolCall(id, {
        kind: "execute",
        title: `node receipts.mjs --month ${at}`,
        status: "completed",
        tool_name: "Bash",
        raw_input: { command: `node receipts.mjs --month ${at}` },
        content: shown(12),
      })
    : ev.toolCall(id, {
        kind: at % 3 === 1 ? "read" : "search",
        title: at % 3 === 1 ? `Read src/receipts/${at}.ts` : `Search for total ${at}`,
        status: "completed",
      });
/** A chat of a long day: thirty finished turns, then one that is at its four hundredth step. */
const long = (): readonly (readonly [string, GhostEvent])[] => [
  ...Array.from({ length: 30 }, (_, turn) => {
    const id = `day-${turn}`;
    return [
      ev.turnStarted(id),
      ev.user(`${id}.u`, `Go through the receipts of week ${turn + 1}.`),
      ...Array.from({ length: 24 }, (_, at) => step(`${id}-${at}`, at)),
      ev.message(`${id}.a`, `Week ${turn + 1} adds up. Two receipts had no currency and now do.`),
      ev.messageDone(`${id}.a`),
      ev.turnEnded(id, "end_turn", { durationMs: 95_000 }),
    ].map((event) => [id, event] as const);
  }).flat(),
  ...[
    ev.session({ status: "running" }),
    ev.turnStarted("now"),
    ev.user("now.u", "Now the whole year, month by month."),
    ...Array.from({ length: 400 }, (_, at) => [
      step(`now-${at}`, at),
      ...(at % 20 === 19
        ? [
            ev.message(`now.a${at}`, `That was month ${(at + 1) / 20}.`),
            ev.messageDone(`now.a${at}`),
          ]
        : []),
    ]).flat(),
  ].map((event) => ["now", event] as const),
];

/** What the core keeps of a chat: its events with their numbers, and who watches it. */
class Core {
  readonly summary: ChatSummary;
  readonly #events: EventEntry[] = [];
  readonly #views = new Map<string, { frame: (batch: EventBatch) => void; ended: () => void }>();
  /** Where its newest page begins; what is older is asked for. */
  readonly #first: number;
  #turn: string | null = null;
  #turns = 0;
  #waits = false;
  #refuse = 0;
  #joins = 0;

  constructor(
    summary: ChatSummary,
    told: readonly (readonly [string, GhostEvent])[],
    first = told.findIndex(
      ([, event]) => event.type === "turn_started" && event.turn_id !== told[0]?.[0],
    ),
  ) {
    this.summary = summary;
    this.#events = told.map(([turnId, event], seq) => ({ seq, turnId, event }));
    this.#first = Math.max(0, first);
    const [last, end] = told.at(-1) ?? [null, null];
    this.#turn = end?.type === "turn_ended" ? null : last;
  }

  say(events: readonly GhostEvent[]): void {
    const start = this.#events.length;
    for (const event of events) {
      if (event.type === "turn_started") this.#turn = event.turn_id;
      this.#events.push({ seq: this.#events.length, turnId: this.#turn, event });
      if (event.type === "turn_ended") this.#turn = null;
    }
    for (const view of [...this.#views.values()]) view.frame(frame(this.summary.id, start, events));
  }

  status(status: SessionStatus): void {
    this.summary.status = status;
    this.say([ev.session({ status })]);
  }

  turn(part: Part): void {
    if (part === "wait" || (part === "begin" && !this.#waits)) this.#turns += 1;
    this.#waits = part === "wait";
    const id = `${this.summary.id}-${this.#turns}`;
    const parts: Record<Part, readonly GhostEvent[]> = {
      wait: [ev.lifecycle(`${id}.p`, "queued", ASKED, false), ev.session({ status: "starting" })],
      begin: [
        ev.lifecycle(`${id}.p`, "started"),
        ev.session({ status: "running" }),
        ev.turnStarted(id, `${id}.p`),
        ev.user(`${id}.u`, ASKED),
      ],
      think: [
        ev.thought(`${id}.t`, "Last month has two currencies."),
        ev.thoughtDone(`${id}.t`, 900),
      ],
      read: [ev.toolCall(`${id}.r`, { title: "Read receipts/november.csv", status: "completed" })],
      say: [ev.message(`${id}.a`, "Every receipt of November adds up now. ")],
      end: [
        ev.messageDone(`${id}.a`),
        ev.turnEnded(id, "end_turn", { durationMs: 4_000 }),
        ev.session({ status: "ready" }),
      ],
    };
    this.say(parts[part]);
  }

  /** Works for so long, a word or a piece of output every 25 ms, as two agents at once give it. */
  work(ms: number): Promise<void> {
    const until = performance.now() + ms;
    let beat = 0;
    return new Promise((done) => {
      const timer = setInterval(() => {
        const at = beat % 40;
        const id = `${this.summary.id}-${performance.timeOrigin}-${beat - at}`;
        beat += 1;
        if (at < 28) {
          const tool = `${id}-${Math.floor(at / 14)}`;
          const piece = at % 14;
          if (piece === 0)
            this.say([
              ev.toolCall(tool, {
                kind: "execute",
                title: "node receipts.mjs --all",
                tool_name: "Bash",
                raw_input: { command: "node receipts.mjs --all" },
              }),
            ]);
          else if (piece < 13) this.say([ev.toolUpdate(tool, { content: shown(piece * 2) })]);
          else this.say([ev.toolUpdate(tool, { status: "completed", content: shown(24) })]);
        } else if (at < 39)
          this.say([ev.message(`${id}.a`, at % 4 ? "Every receipt adds up " : "so far. ")]);
        else this.say([ev.messageDone(`${id}.a`)]);
        if (performance.now() < until) return;
        clearInterval(timer);
        done();
      }, 25);
    });
  }

  async attach(receive: (batch: EventBatch) => void, ended: () => void) {
    await new Promise((done) => setTimeout(done, 25));
    if (this.#refuse > 0) {
      this.#refuse -= 1;
      throw new Error("Ghost is still tidying up this chat.");
    }
    this.#joins += 1;
    const id = `sub-${this.summary.id}-${this.#joins}`;
    this.#views.set(id, { frame: receive, ended });
    return {
      ...attachResult(
        this.summary.id,
        this.#events.length,
        this.#page(this.#first, Number.POSITIVE_INFINITY),
        {
          chat: structuredClone(this.summary),
          session: sessionInfo({ status: this.summary.status }),
          open_turn_id: this.#turn,
        },
      ),
      subscription_id: id,
    };
  }

  #page(from: number, before: number): HistoryPage {
    const rows = this.#events.filter((entry) => entry.seq >= from && entry.seq < before);
    return historyPage(this.summary.id, items(rows.filter(isStored)), {
      has_more: from > 0,
      before_seq: from > 0 ? from : null,
    });
  }

  async history(before: number): Promise<HistoryPage> {
    return this.#page(0, before);
  }

  detach(subscription: string): void {
    this.#views.delete(subscription);
  }

  lose(refuse: number): void {
    this.#refuse = refuse;
    const views = [...this.#views.values()];
    this.#views.clear();
    for (const view of views) view.ended();
  }
}

const pullApi = new URLSearchParams(location.search).has("pulls")
  ? pullsFixture(null, null).api
  : undefined;
const asked = new URLSearchParams(location.search).get("chat");
const cores = {
  "calm-empty": new Core(chat("calm-empty", "A chat with nothing in it", 1000), []),
  "calm-full": new Core(chat("calm-full", "Totals a cent off", 60_000), TOLD),
  ...(asked === "calm-long"
    ? { "calm-long": new Core(chat("calm-long", "Every receipt of the year", 500), long(), 0) }
    : {}),
} as Record<Chat, Core>;
if (asked === "calm-long") cores["calm-long"].summary.status = "running";
const every = Object.values(cores);
const several = new URLSearchParams(location.search).has("several");
let showingGroup = several;
const snapshot = (): WorkspaceSnapshot => ({
  projects: [project],
  chats: every.map(({ summary }) => ({
    chat: structuredClone(summary),
    project_id: "shop",
    folder_id: "shop-folder",
    marks: showingGroup ? { group: "task" } : undefined,
    pinned: false,
    archived: false,
  })),
});
const info: AppInfo = {
  app_version: "0.31.0",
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
const unavailable = async (): Promise<never> => {
  throw new Error("Nothing happens here that was not asked for.");
};

function window_() {
  const base = new FakeTransport({
    agentsList: async () => [structuredClone(claude)],
    agentsRefresh: async () => [structuredClone(claude)],
    chatsList: async () => every.map(({ summary }) => structuredClone(summary)),
    lists: async () =>
      lists(1, {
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
        ],
      }),
    attach: (id, receive, ended) => cores[id as Chat].attach(receive, ended),
    history: (id, before) => cores[id as Chat].history(before),
    detach: async (subscription) => {
      for (const core of every) core.detach(subscription);
    },
    send: unavailable,
    chatCreate: unavailable,
    start: async () => {},
    interrupt: async () => {},
    forceStop: async () => {},
  });
  const transport = withPreviewContext(base);
  // A folder takes a moment to read, and every read brings new objects.
  const read = transport.changes.snapshot;
  Object.assign(transport.changes, {
    snapshot: async (chat, turn) => {
      await new Promise((done) => setTimeout(done, 120));
      const found = structuredClone(await read(chat, turn));
      return chat === "calm-empty" ? { ...found, files: [] } : found;
    },
  } satisfies Partial<ChangesTransport>);
  const fixture = async () => ({
    group_id: "task",
    chats: every.map(({ summary }) => structuredClone(summary)),
    refused: {},
    comparison: Object.fromEntries(
      await Promise.all(
        every.map(async ({ summary }, i) => [
          summary.id,
          {
            checks: i === 0 ? [] : ["Passed · 3 checks"],
            answer: i === 0 ? null : "I fixed the totals and ran the tests.",
            changes: await transport.changes.snapshot(summary.id, null),
          },
        ]),
      ),
    ),
  });
  const api: WorkspaceApi = {
    ...(repos
      ? {
          repos: {
            create: unavailable,
            inspect: unavailable,
            select: unavailable,
            read: unavailable,
          },
        }
      : {}),
    ...(several
      ? {
          createLoose: unavailable,
          several: {
            create: fixture,
            act: async (_group, action) => {
              if (action.type === "keep" || action.type === "keep_all") showingGroup = false;
              if (action.type === "undo") showingGroup = true;
              if (action.type === "send") for (const core of every) core.status("running");
              return fixture();
            },
          },
        }
      : {}),
    snapshot: async () => snapshot(),
    createProject: unavailable,
    updateProject: unavailable,
    addFolder: unavailable,
    rename: unavailable,
    pin: unavailable,
    setRole: unavailable,
    archive: unavailable,
    move: unavailable,
    preview:
      repos || pullApi
        ? async (id) => {
            const folder = project.folders.find((f) => f.id === id);
            if (!folder) return unavailable();
            return { folder, busy_chats: [] };
          }
        : unavailable,
    folderMatches: fixtureFolderMatches(snapshot),
    createChat: unavailable,
  };
  if (pullApi) pullApi.preview = async (input) => worktreeChatApi.preview(input);
  if (repos || pullApi)
    worktreeChatApi.preview = async () => ({
      type: "not_git_repository",
      folder: "C:/Projects/storefront",
      message: "The chat works in this folder.",
      chip: { mode: "direct", starting_branch: null, branch: null, label: "This folder" },
    });
  worktreeRecoveryApi.list = async () => [];
  const tell = (core: Core) => {
    for (const { onUpdate } of base.statusChannels)
      onUpdate({
        chat_id: core.summary.id,
        status: core.summary.status,
        needs_attention: false,
        title: core.summary.title,
        updated_at: core.summary.updated_at,
      });
  };
  window.calm = {
    status: (id, status) => {
      cores[id].status(status);
      tell(cores[id]);
    },
    lose: (id, refuse = 0) => cores[id].lose(refuse),
    work: (id, ms) => cores[id].work(ms),
    turn: (id, part) => {
      cores[id].summary.status =
        part === "end" ? "ready" : part === "wait" ? "starting" : "running";
      cores[id].turn(part);
      tell(cores[id]);
    },
  };
  return {
    transport,
    app: new AppStore(transport),
    workspace: new WorkspaceStore(api),
    setup: createSetupFixture(),
  };
}

/** Made once: StrictMode builds a component's state twice. */
let made: ReturnType<typeof window_> | null = null;

function Calm() {
  const [fixture] = useState(() => {
    made ??= window_();
    return made;
  });
  const [settings, setSettings] = useState(false);
  const [open] = useState({ id: asked ?? "calm-empty" });
  // As App.tsx has them: the chats stay mounted behind Settings.
  return (
    <>
      <Kept away={settings} className="app-view">
        <PullsContext.Provider value={pullApi ?? null}>
          <ChatsScreen
            pulls={pullApi}
            active={!settings}
            app={fixture.app}
            transport={fixture.transport}
            workspace={fixture.workspace}
            info={info}
            setup={fixture.setup}
            openChatRequest={open}
            onSettings={() => setSettings(true)}
            onDashboard={() => {}}
            onAutomations={() => {}}
            onCustomize={() => {}}
            onDiagnostics={() => {}}
            onRecoveryDismissed={() => {}}
          />
        </PullsContext.Provider>
      </Kept>
      {settings ? (
        <SettingsScreen
          profiles={oneProfile}
          info={info}
          setup={fixture.setup}
          workspace={fixture.workspace}
          agents={{ app: fixture.app, transport: fixture.transport }}
          onBack={() => setSettings(false)}
          onDiagnostics={() => {}}
          onSetup={() => {}}
        />
      ) : null}
    </>
  );
}

export function mountCalmPreview(container: HTMLElement): void {
  createRoot(container).render(
    <StrictMode>
      <Calm />
    </StrictMode>,
  );
}
