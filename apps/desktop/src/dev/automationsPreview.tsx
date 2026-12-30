/**
 * The Automations page over an empty pane (`?preview=automations`), as it opens over the chats,
 * with a button in the pane that opens it again (`&closed` starts closed, `&new` with the dialog
 * that makes one). Nothing starts and nothing connects.
 *
 * `?case=`: the schedules (dev/schedulesFixture.ts), and `no-project`, `no-agent` (the demo alone)
 * or `detecting`. `?remote=on`, `?plan=`: remote access (dev/remoteFixture.ts). `?account=`: the
 * account (dev/accountFixture.ts). `?late`: the answers come as late as the app's.
 */
import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AgentEntry, ProjectFolder, ProjectSummary, WorkspaceSnapshot } from "../bindings";
import { AutomationsPage } from "../components/automations/AutomationsPage";
import type { AppStore } from "../lib/chat/appStore";
import { FakeTransport } from "../lib/chat/testing";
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
  chats: [],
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

/** What the page reads, made once: what `window` holds of it is what the page has. */
function fixtures() {
  const workspace = new WorkspaceStore(late(workspaceApi));
  void workspace.refresh();
  const state = { agents: kind === "detecting" ? null : agents, chats: [] };
  const app = {
    subscribe: () => () => {},
    getSnapshot: () => state,
  } as unknown as AppStore;
  return {
    app,
    workspace,
    transport: new FakeTransport({ pickFolder: async () => "C:/code/new" }),
    store: new SchedulesStore(late(schedulesFixture()), [1000]),
    remote: late(remoteFixture()),
    account: late(accountFixture(), SITE_MS),
    catalog: late(catalog),
    setup: late(createSetupFixture()),
  };
}

function Preview({ world }: { readonly world: ReturnType<typeof fixtures> }) {
  const [open, setOpen] = useState(!search.has("closed"));
  const button = useRef<HTMLButtonElement>(null);
  const opened = (what: string) => {
    // The checks read what the page asked to open.
    document.body.dataset.opened = what;
  };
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
          onClick={() => setOpen(true)}
        >
          Automations
        </button>
      </main>
      {open ? (
        <AutomationsPage
          {...world}
          os={search.get("os") ?? "windows"}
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
  createRoot(container).render(
    <StrictMode>
      <Preview world={world} />
    </StrictMode>,
  );
}
