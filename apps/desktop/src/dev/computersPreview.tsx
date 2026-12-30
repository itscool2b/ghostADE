/**
 * The whole window beside the person's other computers (`?preview=computers`): two projects with a
 * few chats, the computers of `computersFixture.ts` in the sidebar, and Settings over the chats on
 * the tab that lists them, as App.tsx has them. `&open=studio` begins with one in the place of a
 * chat, `&chat` with a chat open, `&settings` in Settings, and `&many` has a sidebar longer than
 * its window. No native command runs, and a frame stands in for each computer's page.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  AgentEntry,
  AppInfo,
  ChatSummary,
  ProjectFolder,
  ProjectSummary,
  WorkspaceSnapshot,
} from "../bindings";
import { ChatsScreen } from "../components/chat/ChatsScreen";
import { Kept } from "../components/Kept";
import { SettingsScreen } from "../components/settings/SettingsScreen";
import { AppStore } from "../lib/chat/appStore";
import {
  attachResult,
  chatSummary,
  ev,
  FakeTransport,
  historyPage,
  items,
  numbered,
  sessionInfo,
} from "../lib/chat/testing";
import { ComputersStore } from "../lib/computers";
import { installFocusReturn, restoreFocusSoon } from "../lib/focusReturn";
import { type WorkspaceApi, WorkspaceStore } from "../lib/workspace";
import { worktreeRecoveryApi } from "../lib/worktreeRecovery";
import { accountFixture } from "./accountFixture";
import { computersFixture } from "./computersFixture";
import { fixtureFolderMatches } from "./folderMatches";
import { late } from "./late";
import { withPreviewContext } from "./previewContext";
import { oneProfile } from "./profilesFixture";
import { remoteFixture } from "./remoteFixture";
import { createSetupFixture } from "./setupFixture";

const query = new URLSearchParams(location.search);

const project = (id: string, name: string): ProjectSummary => {
  const folder: ProjectFolder = {
    id: `${id}-folder`,
    project_id: id,
    display_name: name,
    path: `C:/Projects/${name}`,
    folder_state: "ok",
    unavailable_reason: null,
    kind: "git",
    git_remote_url: null,
    git_default_branch: "main",
  };
  return {
    id,
    name,
    folders: [folder],
    color: null,
    default_agent: null,
    default_model: null,
    created_at: 1,
    updated_at: 1,
  };
};
const chat = (
  id: string,
  title: string,
  name: string,
  minutes: number,
  part: Partial<ChatSummary> = {},
): ChatSummary =>
  chatSummary(id, {
    title,
    folder: `C:/Projects/${name}`,
    updated_at: Date.now() - minutes * 60_000,
    status: "stopped",
    agent_id: "claude",
    agent_name: "Claude Code",
    ...part,
  });
const chats: readonly (readonly [project: string, chat: ChatSummary])[] = [
  ["shop", chat("here-total", "Fix the checkout total", "storefront", 4, { status: "running" })],
  [
    "shop",
    chat("here-search", "Add search to the catalog", "storefront", 120, {
      agent_id: "codex",
      agent_name: "Codex",
    }),
  ],
  ["docs", chat("here-guide", "Rewrite the onboarding guide", "handbook", 1_440)],
  ...(query.has("many")
    ? Array.from(
        { length: 18 },
        (_, at) =>
          [
            "docs",
            chat(`here-${at}`, `Chapter ${at + 1} of the handbook`, "handbook", 1_500 + at * 90),
          ] as const,
      )
    : []),
];
const projects = [project("shop", "storefront"), project("docs", "handbook")];
const snapshot = (): WorkspaceSnapshot => ({
  projects,
  chats: chats.map(([project_id, entry]) => ({
    chat: structuredClone(entry),
    project_id,
    folder_id: `${project_id}-folder`,
    pinned: false,
    archived: false,
  })),
});
const info: AppInfo = {
  app_version: "0.32.0",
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
const answered = [
  ev.turnStarted("turn"),
  ev.user("turn.u", "Why is the checkout total a cent off?"),
  ev.message(
    "answer",
    "It was rounded for each line before tax. It rounds once now, at the end, and the three totals that were a cent off match the receipts.",
  ),
  ev.turnEnded("turn"),
];
const unavailable = async (): Promise<never> => {
  throw new Error("This fixture only shows other computers.");
};

function fixture() {
  const transport = withPreviewContext(
    new FakeTransport({
      agentsList: async () => [claude],
      agentsRefresh: async () => [claude],
      chatsList: async () => chats.map(([, entry]) => structuredClone(entry)),
      attach: async (id) => {
        const found = chats.find(([, entry]) => entry.id === id)?.[1];
        if (!found) throw new Error("Unknown fixture chat.");
        const events = numbered(answered.map((event) => [null, event]));
        return attachResult(id, events.length, historyPage(id, items(events)), {
          chat: found,
          session: sessionInfo({ status: found.status }),
        });
      },
      send: unavailable,
      chatCreate: unavailable,
      start: async () => {},
    }),
  );
  const api: WorkspaceApi = {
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
  worktreeRecoveryApi.list = async () => [];
  return {
    transport,
    app: new AppStore(transport),
    workspace: new WorkspaceStore(api),
    setup: createSetupFixture(),
    remote: late(remoteFixture()),
    account: late(accountFixture()),
    computers: new ComputersStore(late(computersFixture())),
  };
}

/** Made once: StrictMode builds a component's state twice. */
let made: ReturnType<typeof fixture> | null = null;

type Request = { readonly computer: string; readonly chat: string | null };

function Window() {
  const [held] = useState(() => {
    made ??= fixture();
    return made;
  });
  const [settings, setSettings] = useState<string | null>(
    query.has("settings") ? "Computers" : null,
  );
  const [chat] = useState(query.has("chat") ? { id: "here-total" } : undefined);
  const [request, setRequest] = useState<Request | undefined>(() => {
    const open = query.get("open");
    return open ? { computer: open, chat: null } : undefined;
  });
  useEffect(
    () =>
      held.computers.onOpen((target) => {
        setSettings(null);
        setRequest(target);
      }),
    [held],
  );
  useEffect(() => {
    if (settings === null) restoreFocusSoon();
  }, [settings]);
  return (
    <>
      <Kept away={settings !== null} className="app-view">
        <ChatsScreen
          active={settings === null}
          app={held.app}
          transport={held.transport}
          workspace={held.workspace}
          info={info}
          setup={held.setup}
          remote={held.remote}
          computers={held.computers}
          openChatRequest={chat}
          computerRequest={request}
          onComputers={(setting) => setSettings(setting ?? "Computers")}
          onRemote={() => setSettings("Remote access")}
          onSettings={() => setSettings("Remote access")}
          onDashboard={() => {}}
          onAutomations={() => {}}
          onCustomize={() => {}}
          onDiagnostics={() => {}}
          onRecoveryDismissed={() => {}}
        />
      </Kept>
      {settings !== null ? (
        <SettingsScreen
          profiles={oneProfile}
          info={info}
          setup={held.setup}
          remote={held.remote}
          account={held.account}
          computers={held.computers}
          initialPage="remote"
          initialSetting={settings}
          navigationId={settings}
          workspace={held.workspace}
          agents={{ app: held.app, transport: held.transport }}
          onComputer={(computer) => {
            setRequest({ computer, chat: null });
            setSettings(null);
          }}
          onBack={() => setSettings(null)}
          onDiagnostics={() => {}}
          onSetup={() => {}}
        />
      ) : null}
    </>
  );
}

export function mountComputersPreview(container: HTMLElement): void {
  // As App.tsx has it: the keyboard never falls to nothing.
  installFocusReturn();
  createRoot(container).render(
    <StrictMode>
      <Window />
    </StrictMode>,
  );
}
