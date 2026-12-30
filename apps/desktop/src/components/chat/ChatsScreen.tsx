import { listen } from "@tauri-apps/api/event";
import { ListChecks, PanelLeft } from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type {
  AppInfo,
  ChatRole,
  FactoryMode,
  InstructionsTarget,
  ProjectSummary,
  RoleModel,
  SeveralReport,
  WorkspaceChat,
} from "../../bindings";
import { commands } from "../../bindings";
import {
  type AgentUpdate,
  availableUpdates,
  updateNotices,
  workingChats,
} from "../../lib/agentUpdates";
import { followRunRequests } from "../../lib/botRun";
import { MADE_MS } from "../../lib/chat/ahead";
import { type AppSnapshot, type AppStore, NewChatDraft } from "../../lib/chat/appStore";
import {
  type ChatsView,
  commandFolder,
  createdChatOpens,
  newChatAgent,
  projectChatContext,
} from "../../lib/chat/newChatContext";
import type { Transport } from "../../lib/chat/transport";
import { chatImports, followChatImport } from "../../lib/chatImport";
import { type ComputersStore, computersStore, useComputers } from "../../lib/computers";
import { type CoordinatorApi, coordinatorApi, useCoordinationMembers } from "../../lib/coordinator";
import { useFinishes } from "../../lib/finishes";
import { restoreFocusSoon } from "../../lib/focusReturn";
import { inTauri, settle } from "../../lib/ipc";
import { acceptLegal, legalNotice, usePublishedLegal } from "../../lib/legal";
import { LOOSE, lastPlace, looseActs, NO_FOLDER } from "../../lib/looseChats";
import { navigationTarget } from "../../lib/nativeNavigation";
import { isDone, markDone, useRequest } from "../../lib/once";
import {
  agentEditText,
  agentEditToast,
  memoryChats,
  type ProjectMemoryApi,
  projectMemoryApi,
  useAgentMemoryEdits,
} from "../../lib/projectMemory";
import type { ProjectTab } from "../../lib/projectTabs";
import { type PickStart, type PullsApi, isDone as pullDone, pullsApi } from "../../lib/pulls";
import { remoteApi } from "../../lib/remote";
import { type SchedulesStore, type SchedulesView, switchedOff } from "../../lib/schedules";
import { type SetupApi, setupApi } from "../../lib/setup";
import { membersOf } from "../../lib/several";
import { asideText, snoozeChoices } from "../../lib/snooze";
import { speechPlayer } from "../../lib/speech";
import { TerminalPanels } from "../../lib/terminalPanel";
import { type TourOccasion, type TourRequest, WINDOW_OPENED } from "../../lib/tour/stops";
import { flies } from "../../lib/turn";
import type { UpdatesApi } from "../../lib/updates";
import {
  type ChatListView,
  chatLists,
  EMPTY_WORKSPACE,
  isLoose,
  listedProjects,
  type WorkspaceStore,
  type WorkspaceView,
} from "../../lib/workspace";
import { PaneDivider } from "../browser/BrowserPanel";
import { computerNotices } from "../computers/ComputerNotices";
import { ComputerView } from "../computers/ComputerView";
import { useOpenComputer } from "../computers/useOpenComputer";
import { CoordinatorTeam } from "../factory/CoordinatorTeam";
import { SoftwareFactory } from "../factory/SoftwareFactory";
import { Kept } from "../Kept";
import { PaneRoom } from "../PaneRoom";
import { ChatChecks, useCheckStanding } from "../project/ProjectChecks";
import { ProjectPanel } from "../project/ProjectPanel";
import { IssueChip } from "../pulls/FromIssue";
import { PullsPage } from "../pulls/PullsPage";
import { Tour } from "../tour/Tour";
import { useTour } from "../tour/useTour";
import {
  type AgentUpdateActions,
  AgentUpdateBanner,
  canUpdate,
  type Updatability,
  UpdateAllRow,
  useUpdatability,
} from "./AgentUpdateBanner";
import { AppUpdate } from "./AppUpdate";
import { Banners, noticeItems } from "./Banners";
import { useBeside } from "./Beside";
import { ChatActionsDialog } from "./ChatActionsDialog";
import { ChatList, projectName } from "./ChatList";
import { ChatView } from "./ChatView";
import { CommandPalette, type PaletteCommand } from "./CommandPalette";
import { LaunchArt } from "./LaunchArt";
import { useLooseChats } from "./LooseChatDialogs";
import { NewChat } from "./NewChat";
import { type NoticeItem, Notifications } from "./Notifications";
import { ProjectDialog } from "./ProjectDialog";
import { RemoteLight, type RemoteLightApi } from "./RemoteLight";
import { SetAsideDialog } from "./SetAside";
import { GroupStrip, SeveralCompare } from "./SeveralCompare";
import { SidebarFooter } from "./SidebarFooter";
import { TypingAhead } from "./TypingAhead";
import { createAgentXtermRuntime, createXtermRuntime } from "./terminalRuntime";
import { readViewAhead } from "./viewAhead";
import { WorkspaceRemovalDialog } from "./WorkspaceRemovalDialog";

const noSubscribe = () => () => {};
const NO_SCHEDULES: SchedulesView = { list: null, error: null };
const noSchedules = () => NO_SCHEDULES;

/**
 * Leaving the start screen for New chat, the start screen's ghost flies up into New chat's own: the
 * two share the view-transition name `ghost-mark` (launch-art.css, new-chat.css). Only where the
 * webview has view transitions and motion is welcome; anywhere else New chat simply opens.
 */
export function flyGhost(update: () => void): void {
  const root = document.documentElement;
  const still =
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    root.matches('[data-motion="reduced"], [data-motion="off"]');
  if (
    still ||
    typeof document.startViewTransition !== "function" ||
    !document.querySelector(".launch-art")
  ) {
    update();
    return;
  }
  root.setAttribute("data-ghost-flight", "");
  const flight = document.startViewTransition(() => flushSync(update));
  flies(flight);
  void flight.finished.finally(() => root.removeAttribute("data-ghost-flight"));
}

/** `set` with `key` in or out, the same set when nothing changes. */
function toggled(set: ReadonlySet<string>, key: string, present: boolean): ReadonlySet<string> {
  if (set.has(key) === present) return set;
  const next = new Set(set);
  if (present) next.add(key);
  else next.delete(key);
  return next;
}

/**
 * The agents' rows in the notifications panel, under one Update all while two or more can update
 * now (owner, 5 December 2026: update Grok Build and Claude Code at the same time). A failed
 * update turns the bell red until it is settled; a finished one goes once the panel that showed it
 * closes.
 */
function updateItems(
  updates: readonly AgentUpdate[],
  {
    working,
    updatability,
    actions,
  }: {
    readonly working: (agentId: string) => number;
    readonly updatability: ReadonlyMap<string, Updatability>;
    readonly actions: AgentUpdateActions;
  },
): NoticeItem[] {
  const ready = updates.filter((update) =>
    canUpdate(update, updatability.get(update.agentId) ?? null, working(update.agentId)),
  );
  const items: NoticeItem[] = [];
  if (ready.length >= 2)
    items.push({
      key: "update-all",
      quiet: true,
      node: (
        <UpdateAllRow
          count={ready.length}
          onUpdateAll={() => {
            // Each says how it went in its own row; a refusal to start shows there too.
            for (const update of ready) void actions.update(update.agentId).catch(() => {});
          }}
        />
      ),
    });
  for (const update of updates) {
    const finished = update.run?.state === "updated" && update.latest === null;
    items.push({
      key: `update:${update.key}`,
      ...(update.run?.state === "failed" ? { level: "error" as const } : {}),
      ...(finished ? { settles: () => updateNotices.dismiss(update.key) } : {}),
      node: (
        <AgentUpdateBanner
          update={update}
          working={working(update.agentId)}
          maintenance={updatability.get(update.agentId) ?? null}
          actions={actions}
          several={ready.length >= 2}
          onDismiss={() => updateNotices.dismiss(update.key)}
        />
      ),
    });
  }
  return items;
}
const emptyWorkspace = () => EMPTY_WORKSPACE;

/**
 * Whether the sidebar still waits for the database's own lists: nothing was read yet, or what
 * shows is what the last launch kept. `workspace` says whether this screen reads the workspace
 * at all.
 */
export function sidebarOpening(
  snapshot: Pick<AppSnapshot, "chats" | "chatsCached">,
  organization: Pick<WorkspaceView, "data" | "cached">,
  workspace: boolean,
): boolean {
  return (
    snapshot.chats === null ||
    snapshot.chatsCached ||
    organization.cached ||
    (workspace && organization.data === null)
  );
}

/**
 * The sidebar's top band: the collapse toggle at the right (Grok's). The band drags the window and
 * leaves the left to the macOS traffic lights; the logo sits in the footer beside Settings.
 */
export function SidebarBand({
  collapsed,
  onToggle,
}: {
  readonly collapsed: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <>
      <div className="chat-drag" data-tauri-drag-region="" />
      <button
        type="button"
        className="g-button g-button-ghost g-button-icon g-button-28 chat-sidebar-toggle"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        aria-keyshortcuts="Control+\ Meta+\"
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        <PanelLeft size={16} />
      </button>
    </>
  );
}

/**
 * The chats: the sidebar with New chat and the projects' chats, the banners, and the open chat
 * (or New chat). Diagnostics (the M0 info card and stress view) is one button away.
 */
export function ChatsScreen({
  app,
  transport,
  info,
  onRecoveryDismissed,
  onDiagnostics,
  onAgents,
  dashboardOpen = false,
  pulls = inTauri() ? pullsApi : undefined,
  onDashboard,
  automationsOpen = false,
  onAutomations,
  schedules,
  onSettings,
  onRemote,
  onAppearance,
  onFactorySettings,
  remote = remoteApi,
  computers = computersStore,
  onComputers,
  onCustomize,
  onInstructions,
  onRulesFromChats,
  active = true,
  workspace,
  openChatRequest,
  computerRequest,
  newChatRequest,
  setup = setupApi,
  memory = projectMemoryApi,
  onOpenMemory,
  updates,
  coordinator = coordinatorApi,
  offersTour = false,
  tourRequest,
  tourOccasion = WINDOW_OPENED,
}: {
  readonly app: AppStore;
  readonly transport: Transport;
  readonly info: AppInfo;
  /** The shell acknowledged the database repair, so its notice goes for good. */
  readonly onRecoveryDismissed: () => void;
  readonly onDiagnostics: () => void;
  readonly onAgents?: () => void;
  /** The Dashboard is open over the chats: its button in the sidebar shows it. */
  readonly pulls?: PullsApi;
  readonly dashboardOpen?: boolean;
  /** Opens the Dashboard: every chat by what it needs, and what its agent runs. */
  readonly onDashboard?: () => void;
  readonly automationsOpen?: boolean;
  /** Opens Automations on the project that is open, or straight on the dialog that makes one. */
  readonly onAutomations?: (projectId: string | null, making?: boolean) => void;
  /** What starts by itself at a time: the sidebar marks and the bell says what Ghost switched off. */
  readonly schedules?: SchedulesStore;
  readonly onSettings?: () => void;
  /** Opens Settings on Remote access: its light at the sidebar's foot, and the palette. */
  readonly onRemote?: () => void;
  /** Opens Settings on light or dark, from the palette. */
  readonly onAppearance?: () => void;
  /** Opens Settings > Software Factory, where its rules for each kind of work are. */
  readonly onFactorySettings?: () => void;
  /** What Remote access's light reads: this computer's own state, never the relay. */
  readonly remote?: RemoteLightApi;
  /** The person's other computers, each used in the place of a chat. */
  readonly computers?: ComputersStore;
  /** Opens Settings on the other computers, or on the button that adds one. */
  readonly onComputers?: (setting?: "Computers" | "Add a computer") => void;
  readonly onCustomize?: (projectId: string | null) => void;
  /** Opens Settings' Instructions on a scope: global, a project folder, or a chat's folder. */
  readonly onInstructions?: (target: InstructionsTarget, chatLabel?: string) => void;
  /** Opens them at the rules Ghost proposes from the person's own messages. */
  readonly onRulesFromChats?: () => void;
  readonly active?: boolean;
  readonly workspace?: WorkspaceStore;
  readonly openChatRequest?: { id: string };
  /** Opens another computer, on a chat there when one is named: from Settings or a notification. */
  readonly computerRequest?: { readonly computer: string; readonly chat: string | null };
  /** Opens New chat with this agent chosen (setup's "Explore the local demo" asks for the Demo agent). */
  readonly newChatRequest?: { id: string; agent: string };
  /** Settings' saved preferences: New chat starts with the default agent selected. */
  readonly setup?: SetupApi;
  /** Project memory: an agent's direct edit shows a banner with Review and Undo. */
  readonly memory?: ProjectMemoryApi;
  /** Opens Customize > Project memory on a revision, with its changes. */
  /** Opens Settings' Project memory on a project, from a notice of an agent's edit. */
  readonly onOpenMemory?: (projectId: string) => void;
  /** The app's updater: Update shows at the sidebar's foot while a newer version is on offer. */
  readonly updates?: UpdatesApi;
  /**
   * Software Factory (an experiment; stored as coordinated projects): shown only while Settings >
   * Experiments has it on.
   */
  readonly coordinator?: CoordinatorApi;
  /**
   * Offer the tour here by itself: to a profile that never met it, and the stops added since to
   * one that has. Off in previews and checks, which ask for the tour when they want it.
   */
  readonly offersTour?: boolean;
  /** The tour was asked for, in Settings > General or on What's new. */
  readonly tourRequest?: TourRequest;
  /** What it offers itself for: after setup the ghost flies in to the sidebar's foot first. */
  readonly tourOccasion?: TourOccasion;
}) {
  const snapshot = useSyncExternalStore(app.subscribe, app.getSnapshot, app.getSnapshot);
  const dismissedUpdates = useSyncExternalStore(
    updateNotices.subscribe,
    updateNotices.getSnapshot,
    updateNotices.getSnapshot,
  );
  // One object for the screen's life, so each notice asks its agent's maintenance once.
  const [updateActions] = useState<AgentUpdateActions>(() => ({
    maintenance: (agentId) => transport.agentMaintenance(agentId),
    // Rust's word that the agent changed reads the agents again; this read is for a shell that
    // cannot send it.
    update: (agentId) =>
      transport.agentUpdate(agentId).finally(() => {
        void app.readAgents();
      }),
    refresh: () => app.refreshAgents(),
    openAgents: onAgents,
    terminal: transport.updateTerminal,
  }));
  // Every agent the panel shows, and what each installation can do.
  const agentUpdates = availableUpdates(snapshot.agents).filter(
    (update) => !dismissedUpdates.has(update.key),
  );
  const updatability = useUpdatability(agentUpdates, updateActions.maintenance);
  // Stable, so the chat's agent pill is not drawn again with every render of the screen.
  const refreshAgents = useCallback(() => app.refreshAgents(), [app]);
  const memoryEdits = useAgentMemoryEdits(memory);
  // A memory edit's toast moves on by itself; the edit stays in the notifications panel.
  const [toastedEdits, setToastedEdits] = useState<ReadonlySet<string>>(new Set());
  // The Terms of Service and Privacy Policy, once, until this copy accepts them (lib/legal.ts), in
  // the newest version the site publishes; read again as it changes or as OK is pressed.
  const legalPublished = usePublishedLegal(false);
  const [, setLegalAccepted] = useState(0);
  const legal = legalNotice(undefined, legalPublished);
  const { list: scheduled } = useSyncExternalStore(
    schedules?.subscribe ?? noSubscribe,
    schedules?.getSnapshot ?? noSchedules,
    schedules?.getSnapshot ?? noSchedules,
  );
  const stoppedSchedules = switchedOff(scheduled);
  // Startup notices put away for this run.
  const [dismissedNotices, setDismissedNotices] = useState<ReadonlySet<string>>(new Set());
  // The chat in the pane, and the one on its way there.
  const pair = useBeside(
    transport,
    snapshot.storage,
    info.profile?.id ?? "local",
    snapshot.chatsCached ? null : snapshot.chats,
    active,
  );
  const { selected, coming, open: openChat, show: showChat } = pair;
  // A chat switch by keyboard (Ctrl+1 to 9) takes the focused terminal or composer away with the
  // old chat: focus returns to what held it last and is on screen (lib/focusReturn.ts).
  useEffect(() => {
    if (selected !== null) restoreFocusSoon();
  }, [selected]);
  // Launch shows the start screen's aircraft; New chat, a project's New chat and Ctrl+N open the
  // composer, which then stays whenever no chat is open.
  const [composing, setComposing] = useState(false);
  const checkStanding = useCheckStanding(active);
  const [checkingPull, setCheckingPull] = useState<string | null>(null);
  const [pullsTab, setPullsTab] = useState<"issues" | "pulls" | null>(null);
  const [startIssue, setStartIssue] = useState<{ draft: NewChatDraft; start: PickStart } | null>(
    null,
  );
  const [draft, setDraft] = useState(() => new NewChatDraft(transport));
  // What shows now, for a create that finishes later: its chat opens only while its draft shows.
  const showing = useRef<ChatsView<NewChatDraft>>({ selected, composing, draft });
  useLayoutEffect(() => {
    showing.current = { selected: coming ?? selected, composing, draft };
  });
  // Settings' default agent, read again whenever the chats come back into view (from Settings).
  const [defaultAgent, setDefaultAgent] = useState<string | null | undefined>(undefined);
  // Software Factory, an experiment: read with the default agent, so turning it on or off in
  // Settings shows here when the chats come back into view.
  const [coordination, setCoordination] = useState(false);
  // Settings' router mode, for a project that has not chosen its own.
  const [factoryMode, setFactoryMode] = useState<FactoryMode>("balanced");
  // Software Factory over the window, on a project (`null`: the open chat's), its task box
  // focused when it was opened to give a task.
  const [factory, setFactory] = useState<{
    readonly projectId: string | null;
    readonly task: boolean;
  } | null>(null);
  const [autoDeleteDays, setAutoDeleteDays] = useState(0);
  const members = useCoordinationMembers(coordinator, coordination);
  const member = coordination && selected ? members.get(selected) : undefined;
  // Leaving the chats for Settings ends what was being read aloud, as closing its chat does
  // (ChatView): no voice is left talking with its stop button out of reach.
  // biome-ignore lint/correctness/useExhaustiveDependencies: leaving the view is what ends it.
  useEffect(() => () => speechPlayer.stop(), [active]);
  useEffect(() => speechPlayer.ask(), []);
  // What the header of a chat offers is asked for as the window opens, not by the first chat: its
  // button came after the header was drawn and moved the others along to make room.
  useEffect(() => {
    const stops = [transport.browser, transport.mobile, transport.game].map((store) =>
      store?.subscribe(() => {}),
    );
    return () => {
      for (const stop of stops) stop?.();
    };
  }, [transport]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    setup.snapshot().then(
      (saved) => {
        if (!live) return;
        setDefaultAgent(saved.preferences.general.default_agent);
        setAutoDeleteDays(saved.preferences.general.auto_delete_days);
        // The voice answers are read in, chosen in Settings > Voice.
        speechPlayer.setVoice(saved.preferences.general.speech_voice ?? null);
        // A profile still in setup is not offered the tour; setup's end offers it.
        setTourSeen(saved.preferences.completed ? (saved.preferences.tour_seen ?? []) : null);
        setCoordination(saved.preferences.general.coordinated_projects);
        setFactoryMode(saved.preferences.general.factory.mode);
        if (!saved.preferences.general.coordinated_projects) setFactory(null);
      },
      () => {
        // Without saved preferences New chat simply waits for a choice.
        if (live) setDefaultAgent(null);
      },
    );
    return () => {
      live = false;
    };
  }, [active, setup]);
  const shell = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  // The ghost at the sidebar's foot is glad when an agent finishes out of sight.
  const finished = useFinishes(snapshot.chats, selected, pair.second);
  /** The stops of the tour this profile has seen, once its preferences are read. */
  const [tourSeen, setTourSeen] = useState<readonly string[] | null>(null);
  const organization = useSyncExternalStore(
    workspace?.subscribe ?? noSubscribe,
    workspace?.getSnapshot ?? emptyWorkspace,
    workspace?.getSnapshot ?? emptyWorkspace,
  );
  const [listView, setListView] = useState<ChatListView>("chats");
  useLayoutEffect(() => {
    if (organization.createdProjectId) {
      setListView("chats");
      setCollapsed(false);
    }
  }, [organization.createdProjectId]);
  // A project's page over the window: its overview, its chats and its variables.
  const [projectPanel, setProjectPanel] = useState<{
    readonly project: ProjectSummary;
    readonly tab: ProjectTab;
  } | null>(null);
  // New project; an existing project's settings are its page's Settings tab.
  const [newProject, setNewProject] = useState<boolean | string>(false);
  // Remove project…, from its heading's menu.
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  const [chatOptions, setChatOptions] = useState<string | null>(null);
  // The chat that is about to be set aside, and why that was just refused.
  const [settingAside, setSettingAside] = useState<{
    readonly chatId: string;
    readonly refused?: string;
  } | null>(null);
  // Why a chat could not be brought back from the list.
  const [wakeError, setWakeError] = useState<string | null>(null);
  const [compare, setCompare] = useState<{ id: string; initial?: SeveralReport } | null>(null);
  const [palette, setPalette] = useState(false);
  const [chatCommands, setChatCommands] = useState<readonly PaletteCommand[]>([]);
  // Docked terminals belong to the screen, not the open chat, so a chat's shells keep running
  // while another chat shows. Leaving the screen stops them all.
  const [terminals] = useState(() =>
    transport.projectTools ? new TerminalPanels(transport.projectTools, createXtermRuntime) : null,
  );
  useEffect(() => () => void terminals?.dispose(), [terminals]);
  // The commands agents run through Ghost's terminal tools show in the same panels; they belong
  // to their chats and keep running when this screen goes.
  useEffect(() => {
    if (!terminals || !transport.agentTerminals) return;
    return terminals.connectAgents(transport.agentTerminals, createAgentXtermRuntime);
  }, [terminals, transport.agentTerminals]);
  const chatIds = snapshot.chats?.map((chat) => chat.id).join(",") ?? "";
  // A new or externally created chat can also create a project. Live status text is merged below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Membership refresh depends on the set of listed IDs, not each status update.
  useEffect(() => {
    void workspace?.refresh();
  }, [workspace, chatIds]);
  useEffect(() => {
    if (!workspace || !inTauri()) return;
    return followChatImport(chatImports, () => {
      void app.reloadChats();
      void workspace.refresh();
    });
  }, [app, workspace]);

  // A quiet startup and an hourly pass. The host reads this profile's policy on each pass.
  useEffect(() => {
    if (!workspace?.api.maintain || !active) return;
    const maintain = workspace.api.maintain;
    let disposed = false;
    const sweep = async () => {
      try {
        const changed = await maintain();
        if (!disposed && changed) await Promise.all([app.reloadChats(), workspace.refresh()]);
      } catch {
        // Storage may still be opening or paused. Retry on the next pass.
      }
      if (!disposed) timer = window.setTimeout(sweep, 60 * 60 * 1000);
    };
    let timer = window.setTimeout(sweep, 15_000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [active, workspace, app]);
  const liveById = useMemo(
    () => new Map(snapshot.chats?.map((chat) => [chat.id, chat])),
    [snapshot.chats],
  );
  const lists = useMemo(() => {
    const entries =
      organization.data?.chats ?? snapshot.chats?.map((chat) => ({ chat, archived: false }));
    return entries ? chatLists(entries, liveById) : null;
  }, [organization.data, liveById, snapshot.chats]);
  // Folded, the sidebar draws no list: its marks and shortcuts are the projects' chats.
  const shownList = collapsed ? "chats" : listView;
  // Saved chats first, then the live list, so a chat's current title names its agent's edits.
  const knownChats = memoryChats([
    ...(organization.data?.chats.map((entry) => entry.chat) ?? []),
    ...(snapshot.chats ?? []),
  ]);
  const memoryBanners = memoryEdits.notices.map((notice) => {
    const project =
      organization.data?.projects.find((project) => project.id === notice.projectId)?.name ?? null;
    return {
      key: `${notice.projectId}:${notice.revision}`,
      ...agentEditToast(notice, knownChats, project),
      text: agentEditText(notice, knownChats, project),
      state: notice.state,
      onReview: onOpenMemory
        ? () => {
            memoryEdits.dismiss(notice);
            onOpenMemory(notice.projectId);
          }
        : undefined,
      onUndo: () => void memoryEdits.undo(notice),
      onDismiss: () => memoryEdits.dismiss(notice),
    };
  });
  const projects = useMemo(() => listedProjects(organization.data), [organization.data]);
  const loose = useLooseChats({
    store: workspace,
    workspace: organization.data,
    live: liveById,
    selected,
    show: showChat,
    open: openChat,
    terminals,
    onChanged: (chat) => {
      if (chat) app.addChat(chat);
      void app.reloadChats();
    },
  });
  const optionsEntry = organization.data?.chats.find((entry) => entry.chat.id === chatOptions);
  const selectedEntry = organization.data?.chats.find((entry) => entry.chat.id === selected);
  // The open chat's Plan with or Build with, saved with the chat; a refusal says why in the menu.
  const activeGroup = workspace?.api.several ? selectedEntry?.marks?.group : null;
  const listedChat = selectedEntry?.chat.id ?? null;
  const setRole = useCallback(
    async (role: ChatRole, choice: RoleModel | null) => {
      if (!workspace || listedChat === null) return;
      const outcome = await workspace.perform(() =>
        workspace.api.setRole(listedChat, role, choice),
      );
      if (!outcome.ok) throw new Error(outcome.error);
    },
    [workspace, listedChat],
  );
  const selectedProject =
    projects.find((project) => project.id === selectedEntry?.project_id) ?? null;
  const selectedLoose = isLoose(selectedEntry);
  /** The project of the open chat, or of the chat being written: what opens over them opens on it. */
  const openProjectId =
    selectedProject?.id ?? (selected === null ? draft.context?.projectId : null) ?? null;
  const projectCoordinator = [...members.values()].find(
    (entry) => entry.role === "coordinator" && entry.project_id === selectedProject?.id,
  );
  // A new chat in a project: from its sidebar heading and from its page.
  const team = useMemo(
    () =>
      member ? (
        <CoordinatorTeam
          api={coordinator}
          member={member}
          chats={snapshot.chats ?? []}
          onOpenChat={openChat}
          onBoard={() => setFactory({ projectId: member.project_id, task: false })}
        />
      ) : null,
    [coordinator, member, snapshot.chats, openChat],
  );
  // Sets a chat aside until later, or brings it back. Each answers with why it was refused.
  const aside = useMemo(() => {
    const { snooze, wake } = workspace?.api ?? {};
    if (!workspace || !snooze || !wake) return null;
    const change = async (run: () => Promise<WorkspaceChat>) => {
      const outcome = await workspace.perform(run);
      if (!outcome.ok) return outcome.error;
      app.addChat(outcome.value.chat);
      return null;
    };
    return {
      set: (chatId: string, until: number | null) => change(() => snooze(chatId, until)),
      wake: (chatId: string) => change(() => wake(chatId)),
    };
  }, [workspace, app]);
  const settingChat =
    settingAside &&
    (liveById.get(settingAside.chatId) ??
      organization.data?.chats.find((entry) => entry.chat.id === settingAside.chatId)?.chat);
  const openAside = selected !== null && !selectedEntry?.archived ? aside : null;
  const newChatIn = workspace
    ? (project: ProjectSummary) => {
        const data = organization.data;
        if (!data) return;
        flyGhost(() => {
          showChat(null);
          setComposing(true);
          setListView("chats");
          setDraft(new NewChatDraft(transport, projectChatContext(project, data)));
        });
      }
    : undefined;
  const selectedFolder = selectedProject?.folders.find(
    (folder) => folder.id === selectedEntry?.folder_id,
  );
  // A fresh New chat selects the default agent once detection says it can run here; a choice the
  // person made (the dock, a click) is never replaced.
  const profileId = info.profile?.id ?? "local";
  useEffect(() => {
    if (!terminals || !transport.run || !inTauri()) return;
    return followRunRequests(terminals, transport.run, profileId);
  }, [terminals, transport.run, profileId]);
  const preselected = useRef(new WeakSet<NewChatDraft>());
  const recentAgent = snapshot.chats?.[0]?.agent_id ?? null;
  const listsRead = snapshot.chats !== null || snapshot.chatsError !== null;
  useEffect(() => {
    if (selected !== null || defaultAgent === undefined || preselected.current.has(draft)) return;
    // It opens on the folder used last, whose project may name an agent: the lists say which.
    const place = draft.place ?? lastPlace.of(profileId);
    if (!listsRead || (!draft.context && place !== LOOSE && workspace && !organization.data))
      return;
    const home = projects.find((project) => project.folders.some((folder) => folder.id === place));
    const agent = newChatAgent(
      draft.context ?? (home ? { defaultAgent: home.default_agent } : null),
      defaultAgent,
      snapshot.agents,
      draft.getSnapshot().agentId,
      recentAgent,
    );
    if (agent === "wait") return;
    preselected.current.add(draft);
    if (agent !== null) draft.chooseAgent(agent);
  }, [
    selected,
    draft,
    defaultAgent,
    snapshot.agents,
    recentAgent,
    listsRead,
    profileId,
    projects,
    workspace,
    organization.data,
  ]);
  // Setup's demo: New chat opens with the Demo agent chosen, which the default never replaces.
  useRequest(newChatRequest, ({ agent }) => {
    const next = new NewChatDraft(transport);
    preselected.current.add(next);
    next.chooseAgent(agent);
    showChat(null);
    setComposing(true);
    setDraft(next);
  });
  // A notification's chat opens only once the lists confirm this profile has it (docs/native-shell.md).
  // Until then it is not done: if the chats make way meanwhile, it waits on when they come back.
  const [pendingOpen, setPendingOpen] = useState<{ readonly id: string }>();
  useEffect(() => setPendingOpen(openChatRequest), [openChatRequest]);
  useEffect(() => {
    if (!pendingOpen || isDone(pendingOpen)) return;
    // Only the database's own lists confirm it: the lists kept from the last launch are there to
    // be looked at, and count as not read yet.
    const read = organization.cached ? null : organization.data;
    const target = navigationTarget(pendingOpen.id, {
      chats: snapshot.chatsCached ? null : snapshot.chats,
      chatsFailed: snapshot.chatsError !== null,
      workspace: read,
      workspacePending: workspace !== undefined && read === null && organization.error === null,
    });
    if (target.kind === "wait") return;
    markDone(pendingOpen);
    if (target.kind === "open")
      openChat(target.chatId, () => setListView(target.archived ? "archived" : "chats"));
  }, [
    pendingOpen,
    snapshot.chats,
    snapshot.chatsCached,
    snapshot.chatsError,
    organization,
    workspace,
    openChat,
  ]);

  useEffect(() => {
    app.start();
    return () => app.stop();
  }, [app]);

  const firstChat = lists?.chats[0]?.id;
  const opening = sidebarOpening(snapshot, organization, workspace !== undefined);
  // Once the lists are there and before any chat is opened (viewAhead.tsx).
  const reads = !opening && selected === null && coming === null;
  useEffect(() => (reads ? readViewAhead() : undefined), [reads]);
  const touring = useTour({
    setup,
    profile: info.profile?.id ?? "local",
    active,
    opening,
    firstChat: firstChat ?? null,
    factory: coordination,
    seen: tourSeen,
    onSeen: setTourSeen,
    view: { selected, composing, collapsed, list: listView },
    show: (view) => {
      if (view.selected !== undefined) showChat(view.selected);
      if (view.composing !== undefined) setComposing(view.composing);
      if (view.collapsed !== undefined) setCollapsed(view.collapsed);
      if (view.list !== undefined) setListView(view.list);
    },
    terminals,
    offers: offersTour,
    occasion: tourOccasion,
    request: tourRequest,
  });
  // The other computers are read once the chats are in. One of them is in the pane while no chat and
  // no New chat is (useOpenComputer.ts).
  const others = useComputers(computers, !opening);
  const elsewhere = useOpenComputer({
    computers: others.computers,
    selected,
    coming,
    composing,
    rests: active && !touring.out,
    has: (chat) => knownChats.has(chat),
    show: (place) => {
      if (place.chat !== null) {
        void openChat(place.chat, () => setComposing(place.composing));
        return;
      }
      showChat(null);
      setComposing(place.composing);
    },
  });
  useRequest(computerRequest, ({ computer, chat }) => elsewhere.open(computer, chat));
  const openNewChat = (place: string | null) => {
    // A first prompt begun in the tour is shown again instead of a new one.
    const kept = touring.keepsDraft();
    const open = () => {
      showChat(null);
      setComposing(true);
      if (!kept) setDraft(new NewChatDraft(transport, null, place));
    };
    // While the tour's ghost is out, that is the one that flies.
    if (touring.out) open();
    else flyGhost(open);
    if (kept)
      setTimeout(() =>
        document.querySelector<HTMLElement>('[data-testid="new-chat-message"]')?.focus(),
      );
  };

  // The command may arrive before the workspace or while a draft is on screen. Ask for
  // its pending folder only when a new draft can safely take the foreground.
  const canOffer =
    !!workspace &&
    !!organization.data &&
    !newProject &&
    !opening &&
    active &&
    !touring.out &&
    !(composing && selected === null);
  const commandOpen = useRef<(folder: string) => void>(() => {});
  useLayoutEffect(() => {
    commandOpen.current = (folder) => {
      if (!canOffer || !organization.data) return;
      const match = commandFolder(projects, folder);
      if (match) {
        const context = projectChatContext(match.project, organization.data);
        flyGhost(() => {
          showChat(null);
          setComposing(true);
          setListView("chats");
          setDraft(new NewChatDraft(transport, { ...context, folderId: match.folderId }));
        });
      } else setNewProject(folder);
    };
  });
  useEffect(() => {
    if (!inTauri() || !canOffer) return;
    let live = true;
    const take = () => {
      if (!live) return;
      void commands
        .terminalTakeFolder(profileId)
        .then((folder) => {
          if (live && folder) commandOpen.current(folder);
        })
        .catch(() => {});
    };
    const stop = listen("ghost-command-open", take)
      .then((off) => {
        take();
        return off;
      })
      .catch(() => undefined);
    return () => {
      live = false;
      void stop.then((off) => off?.());
    };
  }, [profileId, canOffer]);

  /** Setting the open chat aside, by name: the dialog, each of its times, and the way back. */
  const asideCommands = (): PaletteCommand[] => {
    const chat = selected === null ? undefined : liveById.get(selected);
    if (!chat || !openAside) return [];
    const now = Date.now();
    const ask = (refused?: string) => setSettingAside({ chatId: chat.id, refused });
    return [
      ...(chat.snoozed
        ? [
            {
              id: "chat-bring-back",
              title: "Bring this chat back",
              detail: asideText(chat.snoozed, now).replace("Set aside", "Snoozed"),
              run: () =>
                void openAside.wake(chat.id).then((reason) => reason && setWakeError(reason)),
            },
          ]
        : []),
      {
        id: "chat-set-aside",
        title: chat.snoozed ? "Set this chat aside for longer" : "Set this chat aside",
        detail: "Snooze it until later today, tomorrow, next week or until it needs you",
        run: () => ask(),
      },
      ...snoozeChoices(now).map((choice) => ({
        id: `chat-set-aside:${choice.id}`,
        title:
          choice.until === null
            ? "Set aside until it needs me"
            : asideText({ set_at: now, until: choice.until }, now),
        detail:
          choice.until === null
            ? "Snooze until it asks, fails or is done"
            : `Snooze until ${choice.label.toLowerCase()}`,
        searchOnly: true,
        // What was refused is asked again where the reason can be read.
        run: () =>
          void openAside.set(chat.id, choice.until).then((reason) => reason && ask(reason)),
      })),
    ];
  };

  useEffect(() => {
    if (!active) return;
    const toggle = (event: KeyboardEvent) => {
      // Not with Alt: AltGr (Ctrl+Alt on Windows) types the backslash on layouts such as German.
      if (
        event.defaultPrevented ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.key !== "\\" ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      setCollapsed((value) => !value);
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [active]);

  return (
    <div
      ref={shell}
      className="chat-app"
      data-glass={info.glass}
      data-os={info.os}
      data-sidebar-collapsed={collapsed}
      data-computer-open={elsewhere.computer ? "" : undefined}
    >
      <PaneRoom within={shell} order={String(collapsed)} />
      <aside className="chat-sidebar" aria-label="Sidebar">
        <SidebarBand collapsed={collapsed} onToggle={() => setCollapsed((value) => !value)} />
        <ChatList
          checks={checkStanding}
          onChecks={setCheckingPull}
          rail={collapsed}
          active={active}
          onSearch={transport.search && active ? () => setPalette(true) : undefined}
          chats={lists?.[shownList] ?? null}
          error={organization.error ?? snapshot.chatsError ?? wakeError}
          opening={opening}
          onRetry={() => {
            setWakeError(null);
            void app.reloadChats();
            void workspace?.refresh();
          }}
          organization={organization.data}
          createdProjectId={organization.createdProjectId}
          view={shownList}
          onView={workspace ? setListView : undefined}
          snoozed={lists?.snoozed.length}
          onWake={aside ? (chat) => void aside.wake(chat.id).then(setWakeError) : undefined}
          board={lists?.chats}
          autoDeleteDays={autoDeleteDays}
          onNewProject={workspace ? () => setNewProject(true) : undefined}
          onProjectNewChat={newChatIn}
          onProjectOpen={
            workspace
              ? (project, tab) => setProjectPanel({ project, tab: tab ?? "Overview" })
              : undefined
          }
          onProjectRemove={workspace ? (project) => setRemoving(project) : undefined}
          onCustomize={onCustomize ? () => onCustomize(openProjectId) : undefined}
          pullsOpen={pullsTab !== null}
          onPulls={pulls ? () => setPullsTab("pulls") : undefined}
          dashboardOpen={dashboardOpen}
          onDashboard={onDashboard}
          automationsOpen={automationsOpen}
          automationsStopped={stoppedSchedules.length}
          onAutomations={onAutomations ? () => onAutomations(openProjectId) : undefined}
          onChatOptions={workspace ? (chat) => setChatOptions(chat.id) : undefined}
          onLoose={loose.act ? (chat, what) => loose.act?.(chat.id, what) : undefined}
          onFactory={
            coordination && workspace
              ? (project) => setFactory({ projectId: project?.id ?? null, task: false })
              : undefined
          }
          factoryOpen={factory !== null}
          members={members}
          computers={others.computers}
          computer={coming === null ? (elsewhere.computer?.id ?? null) : null}
          onComputer={(id) => elsewhere.open(id)}
          second={pair.second}
          onBeside={pair.beside}
          selected={coming ?? selected}
          onSelect={openChat}
          onNewChat={() => openNewChat(null)}
          composing={composing && selected === null && coming === null}
        />
        <SidebarFooter
          onSettings={onSettings}
          ghostAway={touring.out}
          finished={finished}
          update={updates ? <AppUpdate api={updates} /> : undefined}
          remote={onRemote ? <RemoteLight api={remote} onOpen={onRemote} /> : undefined}
          notifications={
            <Notifications
              items={[
                ...computerNotices(others.computers, elsewhere.open),
                ...noticeItems({
                  storage: snapshot.storage,
                  env: snapshot.env,
                  onRetryEnv: () => void app.retryEnv(),
                  recoveryNotice: info.recovery_notice,
                  onRecoveryDismissed,
                  notices: info.notices.filter((notice) => !dismissedNotices.has(notice)),
                  onDismissNotice: (notice) =>
                    setDismissedNotices((current) => toggled(current, notice, true)),
                  schedules: stoppedSchedules.map((schedule) => ({
                    id: schedule.id,
                    name: schedule.name,
                    text: schedule.stopped?.text ?? "",
                    onOpen: onAutomations ? () => onAutomations(openProjectId) : undefined,
                    onDismiss: () =>
                      void schedules?.change(() => schedules.api.seen(schedule.id)).catch(() => {}),
                  })),
                  memoryEdits: memoryBanners,

                  updates: updateItems(agentUpdates, {
                    working: (agentId) => workingChats(snapshot.chats, agentId),
                    updatability,
                    actions: updateActions,
                  }),
                }),
              ]}
            />
          }
        />
      </aside>
      <TypingAhead api={transport.composer} />
      <main
        className="chat-main"
        data-beside={pair.both ? "" : undefined}
        style={pair.both ? ({ "--beside-share": pair.share } as CSSProperties) : undefined}
        // Not as it is captured: what the tour then draws would put a field back to what it held
        // before the letter you typed.
        onInput={touring.used}
        onPasteCapture={touring.used}
        onDropCapture={touring.used}
      >
        <div className="chat-drag" data-tauri-drag-region="" />
        <Banners
          storage={snapshot.storage}
          memoryEdits={memoryBanners.filter((edit) => !toastedEdits.has(edit.key))}
          onExpire={(key) => setToastedEdits((current) => toggled(current, key, true))}
          legal={
            legal
              ? {
                  ...legal,
                  onAccept: () => {
                    acceptLegal(undefined, legalPublished);
                    setLegalAccepted((times) => times + 1);
                  },
                }
              : null
          }
        />
        {elsewhere.computer ? (
          <ComputerView
            key={elsewhere.computer.id}
            store={computers}
            computer={elsewhere.computer}
            request={elsewhere.request}
            unavailable={others.unavailable}
            onBack={elsewhere.back}
            onManage={onComputers ? () => onComputers("Computers") : undefined}
          />
        ) : selected === null && !composing ? (
          <LaunchArt quiet={touring.out} />
        ) : null}
        {/* A first prompt somebody began, with its files, stays while the tour shows a chat. */}
        {(composing && selected === null) || touring.held ? (
          <Kept
            className="tour-draft"
            away={selected !== null || !composing}
            onClickCapture={touring.used}
          >
            <NewChat
              key={draft.key}
              workspace={workspace}
              profile={profileId}
              agents={snapshot.agents}
              refreshing={snapshot.agentsRefreshing}
              draft={draft}
              rehearsal={touring.prompt}
              onRefreshAgents={() => void app.refreshAgents()}
              begin={startIssue?.draft === draft ? startIssue.start : undefined}
              onSeveral={(report) => {
                for (const chat of report.chats) app.addChat(chat);
                if (Object.keys(report.refused).length)
                  setCompare({ id: report.group_id, initial: report });
              }}
              onCreated={async (chat) => {
                // It is in the list before it is opened: what the core says of it meanwhile, that
                // its agent is ready, is said of a chat the list has.
                app.addChat(chat);
                void workspace?.refresh();
                // New chat stays as it is, its Send saying that it starts, until the chat it made
                // can be drawn: the pane stood empty in between.
                if (createdChatOpens(showing.current, draft))
                  await openChat(chat.id, touring.created, MADE_MS);
              }}
            />
          </Kept>
        ) : null}
        {pair.both ? <PaneDivider pair share={pair.share} save={pair.setShare} /> : null}
        {pair.frames.map(({ id, joined, frame }) => {
          const current = id === selected;
          const entry = current
            ? selectedEntry
            : organization.data?.chats.find((row) => row.chat.id === id);
          const project = current
            ? selectedProject
            : projects.find((candidate) => candidate.id === entry?.project_id);
          const folder = current
            ? selectedFolder
            : project?.folders.find((item) => item.id === entry?.folder_id);
          const noFolder = current ? selectedLoose : isLoose(entry);
          const group = entry?.marks?.group;
          const belongs = current ? member : coordination ? members.get(id) : undefined;
          return (
            <ChatView
              key={id}
              groupStrip={
                entry?.marks?.issue ? (
                  <IssueChip pick={entry.marks.issue} />
                ) : group && workspace?.api.several ? (
                  <GroupStrip
                    current={id}
                    chats={membersOf(group, organization.data?.chats, liveById)}
                    onOpen={openChat}
                    onCompare={() => setCompare({ id: group })}
                  />
                ) : null
              }
              frame={frame}
              onBeside={pair.beside}
              coordinator={belongs?.role === "coordinator"}
              team={
                current ? (
                  team
                ) : belongs ? (
                  <CoordinatorTeam
                    api={coordinator}
                    member={belongs}
                    chats={snapshot.chats ?? []}
                    onOpenChat={openChat}
                    onBoard={() => setFactory({ projectId: belongs.project_id, task: false })}
                  />
                ) : null
              }
              active={active && current}
              visited={current && touring.visiting}
              rehearsesView={current && touring.rehearsesView}
              onOpenChat={(next) => {
                openChat(next);
                void app.reloadChats();
                void workspace?.refresh();
              }}
              chatId={id}
              joined={joined}
              onCommands={current ? setChatCommands : undefined}
              terminals={terminals}
              transport={transport}
              listed={liveById.get(id) ?? null}
              project={noFolder ? NO_FOLDER : (project?.name ?? null)}
              projectId={project?.id ?? null}
              onProjectPage={project ? (tab) => setProjectPanel({ project, tab }) : undefined}
              folderLabel={folder?.display_name ?? null}
              loose={
                noFolder && loose.act
                  ? { projects: projects.length, onAct: (what) => loose.act?.(id, what) }
                  : undefined
              }
              storage={snapshot.storage}
              agents={snapshot.agents}
              onManageAccounts={onAgents}
              onOpenAgents={onAgents}
              onRefreshAgents={refreshAgents}
              onSetAside={
                aside && !entry?.archived ? () => setSettingAside({ chatId: id }) : undefined
              }
              onBringBack={aside && !entry?.archived ? () => aside.wake(id) : undefined}
              roles={entry?.roles ?? null}
              onSetRole={current && workspace && listedChat !== null ? setRole : undefined}
            />
          );
        })}
        {pair.notice ? (
          <p className="conversation-notice" role="status">
            {pair.notice}
          </p>
        ) : null}
      </main>
      {compare && workspace ? (
        <SeveralCompare
          key={compare.id}
          group={compare.id}
          initial={compare.initial}
          workspace={workspace}
          transport={transport}
          onOpen={openChat}
          onClose={() => {
            setCompare(null);
            void workspace.refresh();
            void app.reloadChats();
          }}
        />
      ) : null}
      {palette && active ? (
        <CommandPalette
          transport={transport}
          chatId={selected}
          onClose={() => setPalette(false)}
          onChat={openChat}
          onProject={
            workspace
              ? (id) => {
                  const project = organization.data?.projects.find((project) => project.id === id);
                  if (project) setProjectPanel({ project, tab: "Overview" });
                }
              : undefined
          }
          commands={[
            ...(selected !== null
              ? [
                  ...chatCommands,
                  ...(activeGroup
                    ? [
                        {
                          id: "compare",
                          title: "Compare agents",
                          detail: "Results for this task",
                          run: () => setCompare({ id: activeGroup }),
                        },
                      ]
                    : []),
                  {
                    id: "open-beside",
                    title: pair.both ? "Close other pane" : "Open beside",
                    detail: pair.wide
                      ? "Work in two chats side by side"
                      : "Two chats need a window at least 1200 pixels wide",
                    run: () => pair.beside(),
                  },
                ]
              : []),
            ...asideCommands(),
            ...(selected !== null && selectedLoose && loose.act
              ? looseActs(projects.length).map(({ act, label, detail }) => ({
                  id: `loose-${act}`,
                  title: label,
                  detail,
                  run: () => loose.act?.(selected, act),
                }))
              : []),
            ...(onSettings
              ? [
                  {
                    id: "quick-window",
                    title: "Quick window",
                    detail: "Start a chat from anywhere. Turn it on in General settings.",
                    searchOnly: true,
                    run: () => {
                      if (inTauri()) void settle(commands.quickShow()).catch(() => onSettings());
                      else onSettings();
                    },
                  },
                  {
                    id: "settings",
                    title: "Open settings",
                    detail: "Preferences and application updates",
                    run: onSettings,
                  },
                ]
              : []),
            ...(onAppearance
              ? [
                  {
                    id: "appearance",
                    title: "Change the appearance",
                    detail: "Light, dark, or the same as your computer",
                    run: onAppearance,
                  },
                ]
              : []),
            ...(onRemote
              ? [
                  {
                    id: "remote",
                    title: "Open remote access",
                    detail: "Your phone, bots and automations on this computer",
                    run: onRemote,
                  },
                ]
              : []),
            ...(pulls
              ? [
                  {
                    id: "pull-requests",
                    title: "Pull requests",
                    detail: "Review GitHub pull requests",
                    run: () => setPullsTab("pulls"),
                  },
                  {
                    id: "issues",
                    title: "Issues",
                    detail: "Find a GitHub or Linear issue",
                    run: () => setPullsTab("issues"),
                  },
                ]
              : []),
            ...(onAutomations
              ? [
                  {
                    id: "automations",
                    title: "Open automations",
                    detail: "Schedules, and what a webhook starts",
                    run: () => onAutomations(openProjectId),
                  },
                  {
                    id: "new-automation",
                    title: "New automation",
                    detail: "Have an agent start at a time, or when something is sent",
                    run: () => onAutomations(openProjectId, true),
                  },
                ]
              : []),
            ...(onInstructions
              ? [
                  {
                    id: "instructions",
                    title: "Edit instructions",
                    detail: "Your user files: one for every agent or one per agent",
                    run: () => onInstructions({ type: "global" }),
                  },
                  ...(selected !== null
                    ? [
                        {
                          id: "chat-instructions",
                          title: "Edit this chat's instructions",
                          detail: "AGENTS.md and CLAUDE.md in the chat's folder",
                          run: () => {
                            const chat = liveById.get(selected);
                            onInstructions(
                              { type: "chat", chat_id: selected },
                              chat
                                ? `This chat: ${projectName(chat.folder)}`
                                : "This chat's folder",
                            );
                          },
                        },
                      ]
                    : []),
                ]
              : []),
            ...(onRulesFromChats
              ? [
                  {
                    id: "rules-from-chats",
                    title: "Rules from your chats",
                    detail: "What you keep telling agents, as rules for your instructions",
                    run: onRulesFromChats,
                  },
                ]
              : []),
            {
              id: "new",
              title: "New chat",
              detail: "Choose an agent, and a project if you like",
              run: () => openNewChat(null),
            },
            ...(others.computers ?? []).map(({ id, name }) => ({
              id: `computer:${id}`,
              title: `Open ${name}`,
              detail: "One of your other computers",
              run: () => elsewhere.open(id),
            })),
            ...(onComputers
              ? [
                  {
                    id: "computer-add",
                    title: "Add a computer",
                    detail: "Use the Ghost on another computer from here",
                    run: () => onComputers("Add a computer"),
                  },
                ]
              : []),
            ...(workspace?.api.createLoose
              ? [
                  {
                    id: "new-loose",
                    title: "New chat without a folder",
                    detail: "Ghost makes an empty one for it",
                    run: () => openNewChat(LOOSE),
                  },
                ]
              : []),
            ...(workspace
              ? [
                  {
                    id: "project",
                    title: "New project",
                    detail: "Add a folder to your workspace",
                    run: () => setNewProject(true),
                  },
                  ...(selectedProject
                    ? [
                        {
                          id: "project-variables",
                          title: "Project variables and secrets",
                          detail: `${selectedProject.name}: .env values, API keys and tokens`,
                          run: () =>
                            setProjectPanel({ project: selectedProject, tab: "Variables" }),
                        },
                        {
                          id: "project-settings",
                          title: "Project settings",
                          detail: `${selectedProject.name}: name, folders and default agent`,
                          run: () => setProjectPanel({ project: selectedProject, tab: "Settings" }),
                        },
                      ]
                    : []),
                  // Every other project's variables, once env, secret, key or its name is typed.
                  ...projects
                    .filter((project) => project.id !== selectedProject?.id)
                    .map((project) => ({
                      id: `project-variables:${project.id}`,
                      title: `Variables: ${project.name}`,
                      detail: ".env values, secrets, API keys and tokens",
                      searchOnly: true,
                      run: () => setProjectPanel({ project, tab: "Variables" as const }),
                    })),
                  ...(coordination
                    ? [
                        {
                          id: "factory",
                          title: "Open Software Factory",
                          detail: "Its board, agents, context, decisions and routines",
                          run: () =>
                            setFactory({ projectId: selectedProject?.id ?? null, task: false }),
                        },
                        {
                          id: "coordinator-chat",
                          title: projectCoordinator
                            ? "Open coordinator chat"
                            : "Start coordinator chat",
                          detail: selectedProject?.name ?? "Choose a project in Software Factory",
                          run: () => {
                            if (!projectCoordinator) {
                              setFactory({ projectId: selectedProject?.id ?? null, task: true });
                              return;
                            }
                            openChat(projectCoordinator.chat_id, () => {
                              setListView("chats");
                              setComposing(false);
                            });
                          },
                        },
                        {
                          id: "factory-task",
                          title: "Give the Software Factory a task",
                          detail: "Start or continue the project’s coordinator chat",
                          run: () =>
                            setFactory({ projectId: selectedProject?.id ?? null, task: true }),
                        },
                      ]
                    : []),
                  {
                    id: "archived",
                    title: listView === "chats" ? "Show archived chats" : "Show active chats",
                    detail: "Change the sidebar view",
                    run: () => setListView(listView === "chats" ? "archived" : "chats"),
                  },
                  ...(aside && listView !== "snoozed"
                    ? [
                        {
                          id: "snoozed",
                          title: "Show snoozed chats",
                          detail: "The chats you set aside, and when each comes back",
                          run: () => setListView("snoozed"),
                        },
                      ]
                    : []),
                ]
              : []),
            ...(onAgents
              ? [
                  {
                    id: "manage-agents",
                    title: "Open agents",
                    detail: "Install, update and sign in to agents",
                    run: onAgents,
                  },
                ]
              : []),
            {
              id: "agents",
              title: "Refresh agents",
              detail: "Check installed agent availability",
              run: () => {
                void app.refreshAgents();
              },
            },
            {
              id: "sidebar",
              title: collapsed ? "Expand sidebar" : "Collapse sidebar",
              detail: "Make room for the conversation",
              run: () => setCollapsed((value) => !value),
            },
            {
              id: "tour",
              title: "Take the tour",
              detail: "Replay the introduction or choose a topic",
              run: touring.showTopics,
            },
            {
              id: "diagnostics",
              title: "Open diagnostics",
              detail: "Storage and app information",
              run: onDiagnostics,
            },
          ]}
        />
      ) : null}
      {touring.tour ? <Tour {...touring.tour} /> : null}
      {projectPanel && workspace ? (
        <ProjectPanel
          key={`${info.profile?.id}:${projectPanel.project.id}`}
          app={app}
          workspace={workspace}
          project={
            organization.data?.projects.find((project) => project.id === projectPanel.project.id) ??
            projectPanel.project
          }
          transport={transport}
          agents={snapshot.agents}
          profileId={info.profile?.id}
          members={members}
          initialTab={projectPanel.tab}
          // The page closes itself first, through its guard, then each of these runs.
          onClose={() => setProjectPanel(null)}
          onOpenChat={(chatId) => openChat(chatId, () => setComposing(false))}
          onNewChat={(project) => newChatIn?.(project)}
          onLocated={() => app.reloadChats()}
          onInstructions={
            onInstructions
              ? (folderId) => onInstructions({ type: "folder", folder_id: folderId })
              : undefined
          }
          onFactory={
            coordination
              ? (project, task) => setFactory({ projectId: project.id, task })
              : undefined
          }
        />
      ) : null}
      {newProject && workspace ? (
        <ProjectDialog
          initialFolder={typeof newProject === "string" ? newProject : null}
          key={`${info.profile?.id}:new`}
          onLocated={() => app.reloadChats()}
          store={workspace}
          transport={transport}
          agents={snapshot.agents}
          onCreated={(project) => lastPlace.added(profileId, project)}
          onClose={() => setNewProject(false)}
        />
      ) : null}
      {removing && workspace ? (
        <WorkspaceRemovalDialog
          target={{ kind: "project", id: removing.id }}
          onClose={() => setRemoving(null)}
          onChanged={async () => {
            await workspace.refresh();
            await app.reloadChats();
          }}
        />
      ) : null}
      {factory && coordination && workspace ? (
        <SoftwareFactory
          api={coordinator}
          projects={projects}
          projectId={factory.projectId ?? selectedProject?.id ?? null}
          focusTask={factory.task}
          chats={snapshot.chats ?? []}
          agents={snapshot.agents}
          defaultMode={factoryMode}
          onOpenChat={(chatId) => {
            openChat(chatId, () => {
              setListView("chats");
              setComposing(false);
            });
            void app.reloadChats();
            void workspace.refresh();
          }}
          onNewProject={() => setNewProject(true)}
          onSettings={onFactorySettings}
          onClose={() => setFactory(null)}
        />
      ) : null}
      {optionsEntry && workspace ? (
        <ChatActionsDialog
          entry={optionsEntry}
          onBeside={() => {
            setChatOptions(null);
            pair.beside(optionsEntry.chat.id);
          }}
          autoDeleteDays={autoDeleteDays}
          onDeleted={() => void app.reloadChats()}
          chat={liveById.get(optionsEntry.chat.id) ?? optionsEntry.chat}
          store={workspace}
          transport={transport}
          onChanged={(chat) => {
            app.addChat(chat);
            void app.reloadChats();
          }}
          onSetAside={
            aside
              ? () => {
                  setChatOptions(null);
                  setSettingAside({ chatId: optionsEntry.chat.id });
                }
              : undefined
          }
          onClose={() => setChatOptions(null)}
        />
      ) : null}
      {settingChat && aside ? (
        <SetAsideDialog
          key={settingChat.id}
          chat={settingChat}
          refused={settingAside?.refused}
          onSet={(until) => aside.set(settingChat.id, until)}
          onClose={() => setSettingAside(null)}
        />
      ) : null}
      {pullsTab && pulls && active ? (
        <PullsPage
          app={app}
          workspace={workspace}
          api={pulls}
          initialTab={pullsTab}
          more={(row) => {
            const id = row.chat?.id;
            return inTauri() && id && !row.fork && !pullDone(row)
              ? [
                  {
                    label: "Keep working until checks pass…",
                    icon: ListChecks,
                    onSelect: () => setCheckingPull(id),
                  },
                ]
              : [];
          }}
          onClose={() => setPullsTab(null)}
          onOpenChat={(id) => {
            setPullsTab(null);
            void openChat(id, () => {
              setListView("chats");
              setComposing(false);
            });
          }}
          onStart={(start) => {
            const data = organization.data;
            const project = data?.projects.find((p) => p.id === start.projectId);
            const context = data && project ? projectChatContext(project, data) : null;
            const next = new NewChatDraft(
              transport,
              context && start.folderId ? { ...context, folderId: start.folderId } : context,
            );
            setPullsTab(null);
            showChat(null);
            setComposing(true);
            setStartIssue({ draft: next, start });
            setDraft(next);
          }}
        />
      ) : null}
      {checkingPull && pullsTab && active ? (
        <ChatChecks chat={checkingPull} onClose={() => setCheckingPull(null)} />
      ) : null}
      {loose.dialog}
    </div>
  );
}
