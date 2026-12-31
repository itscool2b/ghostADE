/**
 * Development-only fixture of the tour (`?preview=tour`): the real chats screen over invented
 * projects and chats, with a browser and a device that are stand-ins. No native command runs.
 *
 * `&offer` lets the screen offer the tour by itself, as the app does; `&go` opens the topic list;
 * `&seen=a,b` starts from a profile that has seen those stops; `&nochats` is a profile without a
 * chat; `&arrive` flies the ghost in as setup's end does; `&stopped` has every chat's agent stopped,
 * so one opened by hand would start it; `&working` has the first chat's agent in the middle of a turn;
 * `&full` fills every chat with a long conversation, so there are words all round the controls;
 * `&run` gives every chat a worktree with a saved command, so the header has its Run button;
 * `&late` answers about chats, drafts, models, reading aloud and what a chat's header offers as late
 * as the app does (late.ts), and with `&join=25` a chat itself is there after that many
 * milliseconds, whatever the rest takes.
 * `window.tourFixture` reports what the profile has seen, which controls the tour names and what was
 * really done, for `scripts/check-tour.mjs`; with `&starting` the agent of a chat you make starts
 * until its `tell` says that it is ready (`scripts/check-chat.mjs`).
 * `&closed=tour-search` refuses that chat the first time it is asked for, and `&unread=tour-search`
 * its saved draft twice.
 * `&history` adds a scheduled archive and lets you archive, restore, pin and delete sample chats.
 * `&aside` has chats that are set aside until later, two of them with their agent at work. Any chat
 * can be set aside and brought back; `&open=tour-payments` opens one that is.
 * `&sidebar` lets you create and manage projects in memory. Choose folder supplies a sample folder.
 * `&computers=studio:ready` has other computers in the sidebar (computersFixture.ts).
 * `&loose` adds chats without a folder (one of them asks with `&asks`) and an agent that answers
 * what is sent, `&loose=none` the agent alone. `&noprojects` takes the projects away with their
 * chats, and `&noagent` is a profile that never chose an agent for new chats.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEntry,
  AppInfo,
  ChatStatusUpdate,
  GhostEvent,
  PendingHandoff,
  ProjectFolder,
  ProjectSummary,
  WorkspaceSnapshot,
} from "../bindings";
import { ChatsScreen } from "../components/chat/ChatsScreen";
import {
  getAppearancePreference,
  getTextSizePreference,
  setAppearancePreference,
} from "../lib/appearance";
import { BrowserStore } from "../lib/browser";
import { AHEAD_MS } from "../lib/chat/ahead";
import { AppStore } from "../lib/chat/appStore";
import {
  attachResult,
  autonomyState,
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
import { ComputersStore } from "../lib/computers";
import { installFocusReturn } from "../lib/focusReturn";
import { GameStore } from "../lib/game";
import { MobileStore } from "../lib/mobile";
import { type ProjectEnvApi, projectEnvApi } from "../lib/projectEnv";
import { projectOverviewApi } from "../lib/projectOverview";
import { DEFAULT_GENERAL, type SetupApi } from "../lib/setup";
import { speechPlayer } from "../lib/speech";
import { NOT_TOURED, TOUR_STOPS, TOUR_TOPICS } from "../lib/tour/stops";
import { type WorkspaceApi, WorkspaceStore } from "../lib/workspace";
import { worktreeChatApi } from "../lib/worktreeChat";
import { worktreeRecoveryApi } from "../lib/worktreeRecovery";
import { createAccountsFixture } from "./accountsFixture";
import { FixtureBrowser } from "./browserPreview";
import { computersFixture } from "./computersFixture";
import { fakeCoordinator } from "./coordinatorFixture";
import { fixtureFolderMatches } from "./folderMatches";
import { FakeGame } from "./gameFixture";
import { CORE_MS, LATE, late } from "./late";
import { looseEntry, looseWorkspace, movedNote } from "./looseFixture";
import { FakeMobile } from "./mobileFixture";
import { withPreviewContext } from "./previewContext";
import { envOf } from "./projectPreview";
import { sideFixture } from "./sideFixture";
import { speechFixture } from "./speechFixture";
import { runFixture, terminalPanelFixture } from "./terminalPanelFixture";

declare global {
  interface Window {
    tourFixture?: {
      /** The stops the fixture's profile has saved as seen. */
      readonly seen: () => readonly string[];
      readonly stops: readonly string[];
      readonly topics: readonly { id: string; stops: readonly string[] }[];
      readonly notToured: Readonly<Record<string, string>>;
      /** What the window really did: sent, started, stopped (a turn), created, and shells now open. */
      readonly acts: () => Readonly<
        Record<"sent" | "started" | "stopped" | "created" | "shells", number>
      >;
      /** The folders that would have opened in the file manager. */
      readonly shown: () => readonly string[];
      /** The chats joined, in their order. */
      readonly joins: () => readonly string[];
      /** Those of them that nobody has left yet. */
      readonly joined: () => readonly string[];
      /** What the core says to every window of a chat: that its agent is ready, for one. */
      readonly tell: (update: ChatStatusUpdate) => void;
    };
  }
}

const params = new URLSearchParams(location.search);
const computers = new ComputersStore(computersFixture());
const working = params.has("working");
const historyDemo = params.has("history");
const aside = params.has("aside");
const sidebar = params.has("sidebar") || historyDemo;
const folder = (id: string, project: string, name: string): ProjectFolder => ({
  id,
  project_id: project,
  display_name: name,
  path: `C:/Projects/${name}`,
  folder_state: "ok",
  unavailable_reason: null,
  kind: "git",
  git_remote_url: null,
  git_default_branch: "main",
});
const project = (id: string, name: string): ProjectSummary => ({
  id,
  name,
  folders: [folder(`${id}-folder`, id, name)],
  color: null,
  default_agent: null,
  default_model: null,
  created_at: 1,
  updated_at: 1,
});
const noProjects = params.has("noprojects");
const projects = noProjects ? [] : [project("shop", "storefront"), project("docs", "handbook")];
if (sidebar && params.has("long")) {
  for (let i = 0; i < 12; i++) projects.push(project(`demo-${i}`, `Example ${i + 1}`));
}
/** Chats set aside for a few hours, a day, until the new year and until they need somebody. */
function setAside() {
  const now = Date.now();
  const at = (days: number, hour: number) => {
    const day = new Date(now);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, hour).getTime();
  };
  return (
    [
      ["tour-payments", "Upgrade the payment library", "storefront", "running", at(1, 9)],
      ["tour-vendors", "Compare the two search providers", "storefront", "stopped", at(4, 9)],
      ["tour-stock", "Watch the stock import", "storefront", "running", null],
      ["tour-terms", "Go through the reader’s comments", "handbook", "stopped", at(24, 14)],
    ] as const
  ).map(([id, title, folder, status, until]) =>
    chatSummary(id, {
      title,
      updated_at: now - 5 * 3_600_000,
      folder: `C:/Projects/${folder}`,
      status,
      agent_id: "claude",
      agent_name: "Claude Code",
      snoozed: { set_at: now - 3_600_000, until },
    }),
  );
}

const chats =
  params.has("nochats") || noProjects
    ? []
    : [
        chatSummary("tour-checkout", {
          title: "Fix the checkout total",
          updated_at: Date.now() - 4 * 60_000,
          folder: "C:/Projects/storefront",
          status: params.has("stopped") ? "stopped" : working ? "running" : "ready",
          agent_id: "claude",
          agent_name: "Claude Code",
        }),
        chatSummary("tour-search", {
          title: "Add search to the catalog",
          updated_at: Date.now() - 2 * 3_600_000,
          folder: "C:/Projects/storefront",
          status: "stopped",
          agent_id: "codex",
          agent_name: "Codex",
        }),
        chatSummary("tour-guide", {
          title: "Rewrite the onboarding guide",
          updated_at: Date.now() - 86_400_000,
          folder: "C:/Projects/handbook",
          status: "stopped",
          agent_id: "claude",
          agent_name: "Claude Code",
        }),
        ...(aside ? setAside() : []),
      ];
const inDocs = (folder: string) => folder.endsWith("handbook");
const snapshot: WorkspaceSnapshot = {
  projects,
  chats: chats.map((chat, index) => ({
    chat,
    project_id: inDocs(chat.folder) ? "docs" : "shop",
    folder_id: inDocs(chat.folder) ? "docs-folder" : "shop-folder",
    pinned: false,
    archived: historyDemo && index === 2,
    ...(historyDemo && index === 2 ? { auto_archived_at: chat.updated_at } : {}),
  })),
};
if (params.has("loose") && params.get("loose") !== "none") {
  const claude = { agent_id: "claude", agent_name: "Claude Code" };
  const codex = { agent_id: "codex", agent_name: "Codex" };
  const minutes = (count: number) => Date.now() - count * 60_000;
  for (const { project, entry } of [
    looseEntry("loose-k7qd", {
      ...claude,
      title: "Read this crash log",
      status: working ? "running" : "ready",
      needs_attention: params.has("asks"),
      updated_at: minutes(3),
    }),
    looseEntry("loose-m2tx", {
      ...codex,
      title: "Name ideas for the CLI",
      status: "stopped",
      updated_at: minutes(130),
    }),
    looseEntry("loose-c9ph", {
      ...claude,
      title: "Postgres or SQLite?",
      status: "stopped",
      updated_at: minutes(1500),
    }),
  ]) {
    projects.push(project);
    snapshot.chats.push(entry);
    chats.push(entry.chat);
  }
}
/** As the core lists them: pinned ones first, then by when each last changed. */
const inOrder = () =>
  snapshot.chats.toSorted(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) || (b.chat.updated_at ?? 0) - (a.chat.updated_at ?? 0),
  );
const info: AppInfo = {
  app_version: "0.1.0",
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
// One finished turn in every chat, so an answer's own controls (the speaker) are there to visit.
const answered = [
  ev.turnStarted("tour-turn"),
  ev.user("tour-turn.u", "Why is the checkout total a cent off?"),
  ev.toolCall("checkout-test", {
    kind: "execute",
    title: "pnpm test checkout",
    status: "failed",
    content: [
      {
        type: "terminal",
        output: "Expected $12.35, received $12.34",
        exit_code: 1,
        truncated: null,
      },
    ],
  }),
  ev.message(
    "tour-answer",
    "The total was rounded per line before tax. It now rounds once, at the end, and the three totals that were a cent off match the receipts.",
  ),
  ev.turnEnded("tour-turn"),
];
/** A conversation longer than any window, its lines of every length. */
const told = params.has("full")
  ? Array.from({ length: 14 }, (_, turn) => [
      ev.turnStarted(`tour-told-${turn}`),
      ev.user(
        `tour-told-${turn}.u`,
        turn % 3
          ? "And the refunds?"
          : "Look at the receipts of last month as well, line by line, and say which of them are a cent off and why.",
      ),
      ev.message(
        `tour-told-${turn}-answer`,
        [
          "Every receipt adds up now. I went through them line by line and compared what was charged with what the order says.",
          "- The refunds were rounded twice, once for each line and once for the whole.\n- Orders in another currency keep four places until the end.\n- Three tests hold it.",
          "Done. The totals agree.",
        ]
          .slice(turn % 3)
          .join("\n\n"),
      ),
      ev.turnEnded(`tour-told-${turn}`),
    ]).flat()
  : [];
const unavailable = async (): Promise<never> => {
  throw new Error("This fixture only shows the tour.");
};
/** The chat and the draft that are refused: the one until it has heard so, the other so many times. */
let closed = params.get("closed");
let unread = 2;

const agent = (id: string, name: string, version: string): AgentEntry => ({
  id,
  name,
  description: `Your installed ${name} CLI`,
  availability: { state: "ready", version, path: `C:/Tools/${id}.exe` },
  launch: id,
  needs_download: false,
  last_verified: "2026-12-20",
  installation: null,
  latest_release: null,
  terminal: true,
});
const agents = [
  agent("claude", "Claude Code", "2.1.355"),
  agent("codex", "Codex", "0.162.0"),
  agent("grok", "Grok Build", "1.4.2"),
];
const acts = { sent: 0, started: 0, stopped: 0, created: 0 };
const joins: string[] = [];
const shown: string[] = [];
const cores: FakeTransport[] = [];
/** What happened in a chat since the page opened, how its open view hears more, and what its next
 * message tells the agent first (`&loose`). */
const since = new Map<string, GhostEvent[]>();
const views = new Map<string, (more: readonly GhostEvent[]) => void>();
const carried = new Map<string, PendingHandoff>();
const publish = (chat: string, more: readonly GhostEvent[]) => {
  since.set(chat, [...(since.get(chat) ?? []), ...more]);
  views.get(chat)?.(more);
};
const answers = async (chat: string, text: string) => {
  await new Promise((done) => setTimeout(done, 20));
  const first = carried.get(chat);
  carried.delete(chat);
  const turn = `tour-sent-${acts.sent}`;
  publish(chat, [
    ev.turnStarted(turn),
    ev.user(`${turn}.u`, first ? `${first.handoff}\n\nCurrent user prompt\n${text}` : text),
    ev.message(`${turn}-answer`, "Done. It is in this chat’s folder."),
    ev.turnEnded(turn),
  ]);
  return { prompt_id: turn, queued: false };
};
/** A turn under way, for the chat whose agent is at work. */
const underWay = [
  ev.turnStarted("tour-more"),
  ev.user("tour-more.u", "Check the receipts from last month too."),
  ev.message("tour-more-answer", "Reading last month’s receipts."),
];
const stopTurn = async () => {
  acts.stopped += 1;
};
/** Shells opened and not closed again, the one of a saved command with them. */
const shells = () => {
  const { terminalPanelFixture } = window as { terminalPanelFixture?: { calls(): string[] } };
  const calls = terminalPanelFixture?.calls() ?? [];
  const count = (name: string) => calls.filter((call) => call === name).length;
  return count("reserve") + count("run:reserve") - count("close") - count("run:close");
};

// The profile's saved setup: finished, with whatever the address says it has seen of the tour.
let revision = 1;
let seen: string[] = (params.get("seen") ?? "").split(",").filter(Boolean);
const saved = () => ({
  cold_start: false,
  notice: null,
  preferences: {
    revision,
    step: "project" as const,
    motion: "full" as const,
    appearance: getAppearancePreference(),
    text_size: getTextSizePreference(),
    completed: true,
    first_project_id: "shop",
    tour_seen: [...seen],
    // Software Factory is on, so its row in the sidebar is flown to as well.
    general: {
      ...DEFAULT_GENERAL,
      default_agent: params.has("noagent") ? null : "claude",
      coordinated_projects: true,
      auto_delete_days: historyDemo ? 30 : 0,
    },
  },
});
const setup: SetupApi = {
  snapshot: async () => saved(),
  apply: async (at, action) => {
    if (action.type === "appearance" && sessionStorage.getItem("settings-fail-save"))
      throw new Error("Preferences could not be saved. Your previous setting is unchanged.");
    if (at !== revision) throw new Error("Setup changed in another view.");
    if (action.type === "appearance") setAppearancePreference(action.value);
    else if (action.type === "tour_seen") seen = [...new Set([...seen, ...action.stops])];
    else throw new Error("This fixture only saves the tour and the appearance.");
    revision += 1;
    return saved();
  },
};

/** One stand-in browser and device for the page (StrictMode builds the state twice). */
let browser: FixtureBrowser | null = null;
let mobile: FakeMobile | null = null;
let game: FakeGame | null = null;

/** What a chat's agent offers with `&late`: the pickers say it from the chat's first frame. */
const offered = async () =>
  lists(1, {
    options: (
      [
        ["model", "Model", "sonnet", "Sonnet 5.6"],
        ["effort", "Thinking", "high", "High"],
      ] as const
    ).map(([id, name, value, label]) => ({
      id,
      name,
      category: id,
      description: null,
      pending: null,
      kind: {
        type: "select",
        current: value,
        choices: [{ value, name: label, description: null, group: null }],
      },
    })),
  });

/** The fixture's window, on its own and after setup (firstRunPreview.tsx). */
export function TourWindow() {
  const [fixture] = useState(() => {
    browser ??= new FixtureBrowser();
    mobile ??= new FakeMobile();
    // The tour's chat is a game's, so the header shows the Game button the tour stops at.
    game ??= Object.assign(new FakeGame(), { everyChat: true });
    const join = Number(params.get("join")) || undefined;
    const core = new FakeTransport({
      side: sideFixture(null),
      accounts: createAccountsFixture(["Work"]),
      pickFolder: async () => (sidebar ? `C:/Projects/sample-${projects.length + 1}` : null),
      chatsList: async () =>
        structuredClone(
          snapshot.chats.filter((entry) => !entry.archived).map((entry) => entry.chat),
        ),
      ...late(
        {
          attach: async (id: string, onFrame: Parameters<FakeTransport["attach"]>[1]) => {
            joins.push(id);
            if (id === closed) {
              // Its view asks again as it comes (StrictMode), which is the same opening.
              setTimeout(
                () => {
                  closed = null;
                },
                (join ?? CORE_MS) + AHEAD_MS,
              );
              throw new Error("This chat could not be read.");
            }
            const chat = chats.find((entry) => entry.id === id);
            if (!chat) throw new Error("Unknown fixture chat.");
            const busy = chat.status === "running";
            const events = [
              // A chat made without a folder begins with its first message.
              ...(id.startsWith("loose-made") ? [] : [...told, ...answered]),
              ...(busy ? underWay : []),
              ...(since.get(id) ?? []),
            ];
            let last = events.length;
            views.set(id, (more) => {
              onFrame(frame(id, last + 1, more));
              last += more.length;
            });
            return attachResult(
              id,
              events.length,
              historyPage(id, items(numbered(events.map((event) => [null, event])))),
              {
                chat,
                session: sessionInfo({ status: chat.status }),
                open_turn_id: busy ? "tour-more" : null,
              },
            );
          },
        },
        join,
      ),
      agentsList: async () => agents,
      agentsRefresh: async () => agents,
      send: (chat: string, text: string) => {
        acts.sent += 1;
        return params.has("loose") ? answers(chat, text) : unavailable();
      },
      chatCreate: unavailable,
      ...(LATE ? { lists: late({ offered }).offered } : {}),
      ...(params.has("loose")
        ? {
            // Without a folder a chat starts on "Allow edits", and moving it changes nothing of that.
            lists: async (chat: string) =>
              lists(1, {
                autonomy: autonomyState(chat.startsWith("loose") ? "auto_edit" : "full_auto"),
              }),
          }
        : {}),
      start: async () => {
        acts.started += 1;
      },
      interrupt: stopTurn,
      forceStop: stopTurn,
    });
    cores.push(core);
    const transport = withPreviewContext(core);
    const loose = looseWorkspace(snapshot, {
      made: (chat) => {
        acts.created += 1;
        chats.push(chat);
      },
      moved: (chat, from) => {
        carried.set(chat.id, {
          agent_id: chat.agent_id,
          handoff: movedNote(from, chat.folder),
          uses_native_fork: false,
        });
        publish(chat.id, [
          ev.notice(
            `This chat works in ${chat.folder} from now on. The files it made so far are still in ${from}.`,
          ),
        ]);
      },
      shown: (path) => shown.push(path),
      agentName: (id) => agents.find((entry) => entry.id === id)?.name ?? id,
    });
    const api: WorkspaceApi = {
      ...loose,
      snapshot: async () => structuredClone({ ...snapshot, chats: inOrder() }),
      createProject: async ({ project: input, folder: path }) => {
        if (!sidebar) return unavailable();
        const now = Date.now();
        const entry = project(`sample-${projects.length + 1}`, input.name);
        const added = {
          ...entry,
          ...input,
          folders: entry.folders.map((item) => ({ ...item, path })),
          created_at: now,
          updated_at: now,
        };
        projects.push(added);
        return added;
      },
      updateProject: async (id, input) => {
        const at = projects.findIndex((entry) => entry.id === id);
        const current = projects[at];
        if (!sidebar || !current) return unavailable();
        const updated = { ...current, ...input, updated_at: Date.now() };
        projects[at] = updated;
        return updated;
      },
      addFolder: unavailable,
      rename: unavailable,
      pin: async (id, pinned) => {
        const entry = snapshot.chats.find((row) => row.chat.id === id);
        if (!historyDemo || !entry) return unavailable();
        entry.pinned = pinned;
        entry.chat.updated_at = Date.now();
        return structuredClone(entry);
      },
      setRole: unavailable,
      archive: async (id, archived) => {
        const entry = snapshot.chats.find((row) => row.chat.id === id);
        if (!historyDemo || !entry) return unavailable();
        entry.archived = archived;
        delete entry.auto_archived_at;
        entry.chat.updated_at = Date.now();
        return structuredClone(entry);
      },
      // As the core does: a passed time is refused, and so is waiting for what is there already.
      snooze: async (id, until) => {
        const entry = snapshot.chats.find((row) => row.chat.id === id);
        if (!entry) return unavailable();
        if (until !== null && until <= Date.now())
          throw new Error("That time has passed. Choose a later one.");
        if (until === null && entry.chat.needs_attention)
          throw new Error("This chat needs you already. See to it first, or choose a time.");
        entry.chat.snoozed = { set_at: Date.now(), until };
        return structuredClone(entry);
      },
      wake: async (id) => {
        const entry = snapshot.chats.find((row) => row.chat.id === id);
        if (!entry) return unavailable();
        if (params.get("aside") === "stuck") throw new Error("The database is not open.");
        delete entry.chat.snoozed;
        entry.chat.updated_at = Date.now();
        return structuredClone(entry);
      },
      ...(historyDemo
        ? {
            deleteArchived: async (id: string, updatedAt: number) => {
              const index = snapshot.chats.findIndex(
                (row) =>
                  row.chat.id === id &&
                  row.archived &&
                  !row.pinned &&
                  row.chat.updated_at === updatedAt,
              );
              if (index < 0) return unavailable();
              snapshot.chats.splice(index, 1);
              return null;
            },
          }
        : {}),
      preview: async (id) => {
        const found = projects.flatMap((entry) => entry.folders).find((entry) => entry.id === id);
        // Whoever works in a folder is in the way of a chat that moves there (`&loose&working`).
        const busy = snapshot.chats
          .filter((entry) => entry.folder_id === id && entry.chat.status === "running")
          .map((entry) => entry.chat);
        return found
          ? { folder: found, busy_chats: params.has("loose") ? busy : [] }
          : unavailable();
      },
      folderMatches: fixtureFolderMatches(() => snapshot),
      createChat: async ({ folder_id, agent_id }) => {
        const found = projects.flatMap((entry) => entry.folders);
        const place = found.find((entry) => entry.id === folder_id);
        const made = agents.find((entry) => entry.id === agent_id);
        if (!place || !made) return unavailable();
        acts.created += 1;
        const chat = chatSummary(`tour-made-${acts.created}`, {
          title: "A chat of your own",
          updated_at: Date.now(),
          folder: place.path ?? "",
          // `&starting`: its agent starts until `tell` says otherwise.
          status: params.has("starting") ? "starting" : "ready",
          agent_id,
          agent_name: made.name,
        });
        chats.push(chat);
        const entry = {
          chat,
          project_id: place.project_id,
          folder_id: place.id,
          pinned: false,
          archived: false,
        };
        snapshot.chats.push(entry);
        return structuredClone(entry);
      },
    };
    // A chat works in the folder itself here: no worktree is reviewed or made.
    worktreeChatApi.preview = async () => ({
      type: "not_git_repository",
      folder: "C:/Projects",
      message: "This example works in the folder itself.",
      chip: { mode: "direct", starting_branch: null, branch: null, label: "This folder" },
    });
    worktreeRecoveryApi.list = async () => [];
    const { composer, conversation } = transport;
    const whole = Object.assign(transport, {
      conversation: {
        ...conversation,
        pending: async (chat: string) => carried.get(chat) ?? conversation.pending(chat),
      },
      composer: late({
        ...composer,
        draft: async (chat: string) => {
          if (chat === params.get("unread") && unread-- > 0) throw new Error("The file is in use.");
          return composer.draft(chat);
        },
      }),
      // Search finds the chats of the sidebar by their titles.
      search: {
        search: async (query: string) => ({
          chats: chats
            .filter(({ title }) => title?.toLowerCase().includes(query.toLowerCase()))
            .map(({ id, title }) => ({
              id,
              title: title ?? "",
              project: "storefront",
              snippet: null,
              archived: false,
            })),
          projects: [],
        }),
      },
      browser: new BrowserStore(late(browser)),
      mobile: new MobileStore(late(mobile)),
      game: new GameStore(late(game)),
      // The chat's folder has its shells, as every chat in the app does: the header's Terminal.
      projectTools: terminalPanelFixture(),
      ...(params.has("run") ? { run: late(runFixture()) } : {}),
    });
    return {
      transport: whole,
      app: new AppStore(whole),
      workspace: new WorkspaceStore(api),
      coordinator: fakeCoordinator("empty"),
    };
  });
  // In the tour check, Settings replays the tour. In sidebar previews it opens Settings.
  const [request, setRequest] = useState(params.has("go") ? { id: "go" } : undefined);
  const [occasion] = useState({ fromSetup: params.has("arrive") });
  return (
    <ChatsScreen
      app={fixture.app}
      transport={fixture.transport}
      workspace={fixture.workspace}
      coordinator={fixture.coordinator}
      computers={computers}
      info={info}
      setup={setup}
      offersTour={params.has("offer")}
      tourOccasion={occasion}
      tourRequest={request}
      openChatRequest={
        params.has("open") ? { id: params.get("open") || "tour-checkout" } : undefined
      }
      onDiagnostics={() => {}}
      onRecoveryDismissed={() => {}}
      onSettings={() => {
        if (sidebar) location.href = "/?preview=settings";
        else setRequest({ id: String(Date.now()) });
      }}
      onCustomize={() => {
        if (sidebar) location.href = "/?preview=customize";
      }}
      onDashboard={() => {
        if (sidebar) location.href = "/?preview=dashboard";
      }}
      onAutomations={() => {
        if (sidebar) location.href = "/?preview=automations";
      }}
    />
  );
}

/** What the window leans on outside React. */
export function prepareTourPreview(): void {
  // As App.tsx has it: after the tour the keyboard is back on what held it before.
  installFocusReturn();
  if (sidebar) {
    // Each example chat has one finished turn. New projects start empty.
    projectOverviewApi.read = async (projectId) => {
      const own = snapshot.chats.filter((row) => row.project_id === projectId);
      return {
        project_id: projectId,
        chats: own.length,
        active_this_week: own.length,
        turns: own.length,
        worked_ms: 0,
        lines: 0,
        lines_complete: true,
        tokens: 0,
        agents: own.map(({ chat }) => ({ agent: chat.agent_id, chats: 1, turns: 1 })),
        chat_turns: own.map(({ chat }) => ({
          chat_id: chat.id,
          turns: 1,
          last_turn_at: chat.updated_at,
        })),
        activity: own.map(({ chat }) => ({ at: chat.updated_at, turns: 1 })),
      };
    };
    const environments = new Map<string, ProjectEnvApi>();
    const environment = (id: string) => {
      const stored = environments.get(id);
      if (stored) return stored;
      const api = envOf(id === "shop" ? null : "empty", id);
      environments.set(id, api);
      return api;
    };
    projectEnvApi.read = (id) => environment(id).read(id);
    projectEnvApi.set = (id, entries) => environment(id).set(id, entries);
    projectEnvApi.remove = (id, name) => environment(id).remove(id, name);
  }
  window.speechFixture = speechFixture();
  speechPlayer.use(late(window.speechFixture.api));
  window.tourFixture = {
    seen: () => [...seen],
    stops: TOUR_STOPS.map((stop) => stop.id),
    topics: TOUR_TOPICS.map(({ id }) => ({
      id,
      stops: TOUR_STOPS.filter((stop) => stop.topic === id).map((stop) => stop.id),
    })),
    notToured: NOT_TOURED,
    shown: () => [...shown],
    acts: () => ({ ...acts, shells: shells() }),
    joins: () => [...joins],
    joined: () => {
      const open = [...joins];
      for (const [id] of [...cores].flatMap((core) => core.callsOf("detach")))
        open.splice(
          open.findIndex((chat) => String(id).startsWith(`sub-${chat}-`)),
          1,
        );
      return open;
    },
    tell: (update) => {
      const told = snapshot.chats.find((entry) => entry.chat.id === update.chat_id)?.chat;
      // What it is asked for next comes from the same chat.
      if (aside && told) {
        const { status, needs_attention, updated_at, snoozed } = update;
        Object.assign(told, { status, needs_attention, updated_at, snoozed });
      }
      for (const core of cores) for (const { onUpdate } of core.statusChannels) onUpdate(update);
    },
  };
}

export function mountTourPreview(container: HTMLElement): void {
  prepareTourPreview();
  createRoot(container).render(
    <StrictMode>
      <TourWindow />
    </StrictMode>,
  );
}
