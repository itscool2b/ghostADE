/**
 * The Automations page over an empty pane (`?preview=automations`), as it opens over the chats,
 * with a button in the pane that opens it again (`&closed` starts closed, `&new` with the dialog
 * that makes one). Nothing starts and nothing connects.
 *
 * `?case=`: the schedules (dev/schedulesFixture.ts), and `no-project`, `no-agent` (the demo alone)
 * or `detecting`. `?remote=on`, `?plan=`: remote access (dev/remoteFixture.ts). `?account=`: the
 * account (dev/accountFixture.ts). `?late`: the answers come as late as the app's.
 *
 * `&window`: the real chats instead of the empty pane, as App.tsx has them: the sidebar's button
 * with its dot, the bell and the palette lead to the page.
 */
import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEntry,
  AppInfo,
  ChatSummary,
  ProjectFolder,
  ProjectSummary,
  WorkspaceSnapshot,
} from "../bindings";
import { AutomationsPage } from "../components/automations/AutomationsPage";
import { ChatsScreen } from "../components/chat/ChatsScreen";
import { AppStore } from "../lib/chat/appStore";
import { chatSummary, FakeTransport } from "../lib/chat/testing";
import type { RoleCatalog } from "../lib/roles";
import { SchedulesStore } from "../lib/schedules";
import { type WorkspaceApi, WorkspaceStore } from "../lib/workspace";
import { accountFixture } from "./accountFixture";
import { fixtureFolderMatches } from "./folderMatches";
import { late, SITE_MS } from "./late";
import { remoteFixture } from "./remoteFixture";
import { schedulesFixture } from "./schedulesFixture";
import { createSetupFixture } from "./setupFixture";

const search = new URLSearchParams(location.search);
const kind = search.get("case");

const folder = (
  id: string,
  project: string,
  name: string,
  change: Partial<ProjectFolder> = {},
): ProjectFolder => ({
  id,
  project_id: project,
  display_name: name,
  path: `C:/code/${name}`,
  folder_state: "ok",
  unavailable_reason: null,
  kind: "local",
  git_remote_url: null,
  git_default_branch: null,
  ...change,
});
const project = (
  id: string,
  name: string,
  folders: ProjectFolder[],
  change: Partial<ProjectSummary> = {},
): ProjectSummary => ({
  id,
  name,
  color: null,
  default_agent: null,
  default_model: null,
  folders,
  created_at: 1,
  updated_at: 1,
  ...change,
});
const long = kind === "long";
const chat = (id: string, title: string, change: Partial<ChatSummary>): ChatSummary =>
  chatSummary(`chat-${id}`, {
    title,
    agent_id: "claude",
    agent_name: "Claude Code",
    folder: "C:/code/web",
    status: "stopped",
    updated_at: Date.now() - 2 * 3_600_000,
    ...change,
  });
/** What the schedules started, and one chat of the person's own. */
const chats = [
  chat("flaky", "Look for flaky tests", { status: "running", needs_attention: true }),
  chat("triage", "Morning triage", {}),
  chat("own", "Why is the build slow?", { updated_at: Date.now() - 26 * 3_600_000 }),
];
const snapshot: WorkspaceSnapshot = {
  projects:
    kind === "no-project"
      ? []
      : [
          ...(long
            ? [
                project("project-long", "a-project-with-a-name-nobody-would-choose-on-a-good-day", [
                  folder(
                    "folder-long",
                    "project-long",
                    "packages-and-applications-of-the-whole-company",
                  ),
                  folder("folder-short", "project-long", "short"),
                ]),
              ]
            : []),
          project("project-web", "web", [
            folder("folder-web", "project-web", "web"),
            // A worktree of Ghost's: never a place for a schedule.
            folder("folder-tree", "project-web", "3f9a2c1d7e4b", { worktree_of: "folder-web" }),
          ]),
          project(
            "project-api",
            "api",
            [
              folder("folder-api", "project-api", "server"),
              folder("folder-client", "project-api", "client"),
              folder("folder-gone", "project-api", "old", { folder_state: "missing" }),
            ],
            { default_agent: "codex" },
          ),
          project("project-notes", "notes", [folder("folder-notes", "project-notes", "notes")]),
        ],
  chats:
    kind === "no-project"
      ? []
      : chats.map((one) => ({
          chat: one,
          project_id: "project-web",
          folder_id: "folder-web",
          pinned: false,
          archived: false,
        })),
};
const fail = async (): Promise<never> => {
  throw new Error("The fixture does not change this.");
};
const workspaceApi: WorkspaceApi = {
  snapshot: async () => structuredClone(snapshot),
  createProject: async (request) => {
    const name = request.project.name.trim() || "new";
    const made = project(`project-${name}`, name, [
      folder(`folder-${name}`, `project-${name}`, name),
    ]);
    snapshot.projects = [...snapshot.projects, made];
    return made;
  },
  updateProject: fail,
  addFolder: fail,
  rename: fail,
  pin: fail,
  setRole: fail,
  archive: fail,
  move: fail,
  preview: fail,
  folderMatches: fixtureFolderMatches(() => snapshot),
  createChat: fail,
};

const agent = (id: string, name: string, state: "ready" | "missing" = "ready"): AgentEntry => ({
  id,
  name,
  description: name,
  availability:
    state === "ready"
      ? { state, version: "1.0.0", path: `/usr/local/bin/${id}` }
      : { state, reason: "Not installed." },
  launch: id,
  needs_download: false,
  last_verified: "",
  installation: null,
  latest_release: null,
});
const real = kind === "no-agent" ? "missing" : "ready";
const agents: AgentEntry[] = [
  agent("claude", "Claude Code", real),
  agent("codex", "Codex", real),
  agent("grok", "Grok Build", real),
  agent("pi", "Pi", "missing"),
  agent("mock", "Demo agent"),
];
const choice = (value: string, name = value) => ({ value, name, description: null, group: null });
/** Codex has listed its models here; Claude Code has started no chat yet. */
const catalog: RoleCatalog = {
  models: async (id) =>
    id === "codex" ? [choice("gpt-5.5-codex", "GPT-5.5 Codex"), choice("gpt-5.5-mini")] : [],
  thinking: async (id) =>
    id === "codex" ? ["default", "low", "medium", "high"].map((level) => choice(level)) : [],
};

const info: AppInfo = {
  app_version: "0.32.0",
  tauri_version: "2.12.5",
  os: search.get("os") ?? "windows",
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

/** What the page reads, made once: what `window` holds of it is what the page has. */
function fixtures() {
  const workspace = new WorkspaceStore(late(workspaceApi));
  void workspace.refresh();
  const transport = new FakeTransport({
    pickFolder: async () => "C:/code/new",
    chatsList: async () => structuredClone(snapshot.chats.map((entry) => entry.chat)),
    agentsList:
      kind === "detecting"
        ? () => new Promise<AgentEntry[]>(() => {})
        : async () => structuredClone(agents),
    agentsRefresh: async () => structuredClone(agents),
    send: fail,
    chatCreate: fail,
    start: fail,
  });
  // The app opens the palette only when search is available. The fixture never reads real chats.
  Object.assign(transport, { search: { search: async () => ({ chats: [], projects: [] }) } });
  return {
    app: new AppStore(transport),
    workspace,
    transport,
    store: new SchedulesStore(late(schedulesFixture()), [1000]),
    remote: late(remoteFixture()),
    account: late(accountFixture(), SITE_MS),
    catalog: late(catalog),
    setup: late(createSetupFixture()),
  };
}

type World = ReturnType<typeof fixtures>;

/** The checks read what the page asked to open. */
const opened = (what: string) => {
  document.body.dataset.opened = what;
};

/** The chats with the page over them, opened as App.tsx opens it. */
function OverChats({ world }: { readonly world: World }) {
  const { app, transport, workspace, setup, store } = world;
  const [page, setPage] = useState<{
    readonly projectId: string | null;
    readonly making: boolean;
  } | null>(null);
  return (
    <>
      <ChatsScreen
        app={app}
        transport={transport}
        workspace={workspace}
        info={info}
        setup={setup}
        schedules={store}
        automationsOpen={page !== null}
        onAutomations={(projectId, making = false) => setPage({ projectId, making })}
        onDashboard={() => {}}
        onCustomize={() => {}}
        onSettings={() => {}}
        onDiagnostics={() => {}}
        onRecoveryDismissed={() => {}}
      />
      {page ? (
        <AutomationsPage
          {...world}
          os={info.os}
          projectId={page.projectId}
          making={page.making}
          onOpenChat={(id) => opened(`chat:${id}`)}
          onRemote={() => opened("remote")}
          onAgents={() => opened("agents")}
          onClose={() => setPage(null)}
        />
      ) : null}
    </>
  );
}

function Preview({ world }: { readonly world: World }) {
  const [open, setOpen] = useState(!search.has("closed"));
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="pane-shell g-root">
      <main
        style={{
          flex: 1,
          padding: "var(--g-space-24)",
          borderRadius: "var(--ui-pane-radius)",
          background: "var(--ui-pane-fill)",
        }}
      >
        <button
          ref={button}
          type="button"
          className="g-button g-button-ghost g-button-28"
          data-testid="automations-button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={(event) => {
            // Match the sidebar button, which takes focus even on WebKit.
            event.currentTarget.focus();
            setOpen(true);
          }}
        >
          Automations
        </button>
      </main>
      {open ? (
        <AutomationsPage
          {...world}
          os={info.os}
          projectId={search.get("project")}
          making={search.has("new")}
          onOpenChat={(id) => opened(`chat:${id}`)}
          onRemote={() => opened("remote")}
          onAgents={() => opened("agents")}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

export function mountAutomationsPreview(container: HTMLElement): void {
  // The app's own frame (App.tsx): the inset pane fills the window and the page opens over it.
  container.style.height = "100vh";
  const world = fixtures();
  const chats = search.has("window");
  // The chats start what the window reads of agents and chats; the empty pane has none that would.
  if (!chats) world.app.start();
  createRoot(container).render(
    <StrictMode>{chats ? <OverChats world={world} /> : <Preview world={world} />}</StrictMode>,
  );
}
