import { AgentMark, PixelLoader, StatusDot } from "@ghost/ui/graphite";
import {
  AlarmClock,
  AlarmClockOff,
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Factory,
  Folder,
  FolderOpen,
  FolderPlus,
  GitPullRequest,
  LayoutDashboard,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  SquarePen,
  Workflow,
} from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ChatCheckStatus,
  ChatSummary,
  CoordinationMember,
  OtherComputer,
  ProjectSummary,
  WorkspaceSnapshot,
} from "../../bindings";
import { goesOnWords } from "../../lib/chat/goesOn";
import { folderStateLabel, shortAgo, statusWord } from "../../lib/chat/present";
import { composing } from "../../lib/composing";
import { markEdges } from "../../lib/edges";
import { memberWords } from "../../lib/factory";
import { focusLeft } from "../../lib/focusReturn";
import { type LooseAct, looseChatItems } from "../../lib/looseChats";
import { type ProjectTab, projectMenuItems } from "../../lib/projectTabs";
import { asideText, shortWhen } from "../../lib/snooze";
import { steady } from "../../lib/steady";
import { type ChatListView, deletionDate, isLoose, listedProjects } from "../../lib/workspace";
import { ComputersGroup, RailComputer, railComputers } from "../computers/ComputersGroup";
import { useDashboardButton } from "../dashboard/useDashboardButton";
import { MakeRoom } from "../MakeRoom";
import { RowMenu, type RowMenuHandle } from "../RowMenu";
import { ChatEntry } from "./ChatEntry";
import { GoesOnMark } from "./GoesOnMark";
import { commandKey, Keys } from "./Keys";
import { LooseChats, LooseList } from "./LooseChats";

export function projectsOf(
  chats: readonly ChatSummary[],
): { folder: string; chats: ChatSummary[] }[] {
  const projects = new Map<string, ChatSummary[]>();
  for (const chat of chats) {
    const list = projects.get(chat.folder) ?? [];
    list.push(chat);
    projects.set(chat.folder, list);
  }
  return [...projects].map(([folder, list]) => ({ folder, chats: list }));
}

/**
 * The chats the sidebar's list shows, top to bottom: each open project's chats, in the order they
 * are drawn. Folded projects and a folded section show none. The "Needs you" rows repeat chats
 * that are also in this list, so they are not counted twice.
 */
export function visibleChatIds(
  projects: readonly { readonly folder: string; readonly chats: readonly ChatSummary[] }[],
  folded: ReadonlySet<string>,
  sectionFolded: boolean,
): string[] {
  if (sectionFolded) return [];
  return projects.flatMap((project) =>
    folded.has(project.folder) ? [] : project.chats.map((chat) => chat.id),
  );
}

/**
 * Which chat Ctrl+1 to Ctrl+9 (Cmd on macOS) opens: 0 for the first. The physical digit key
 * counts too, for layouts whose digits need Shift. `null` for any other key or while composing.
 */
export function chatShortcutIndex(event: {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly isComposing: boolean;
}): number | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || composing(event)) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? /^[1-9]$/.exec(event.key)?.[0];
  return digit === undefined ? null : Number(digit) - 1;
}

/** A chat whose agent is at work now, as its row's loader says. */
function working(chat: ChatSummary): boolean {
  return chat.status === "running" || chat.status === "starting";
}

function checkLabel(check?: ChatCheckStatus) {
  switch (check?.state) {
    case "running":
      return "Checks running";
    case "waiting":
      return "Checks waiting";
    case "stopped":
      return "Review check changes";
    case "timed_out":
      return "Checks timed out";
    case "failed":
      return "Checks failed";
    default:
      return undefined;
  }
}

function CheckMark({ check }: { readonly check: ChatCheckStatus }) {
  const label = checkLabel(check) ?? "Checks";
  return check.state === "running" || check.state === "waiting" ? (
    <PixelLoader size={12} tempo="tool" label={label} />
  ) : (
    <StatusDot tone="red" label={label} />
  );
}

/** The most chats the collapsed rail holds; the Dashboard has every one. */
export const RAIL_CHATS = 8;

/**
 * The chats the collapsed rail keeps in view: those that need you, then those at work, then those
 * that failed, lost their folder or go on after a usage limit, each in the list's own order; and
 * the open chat, always, last when it asks for nothing.
 */
export function railChats(
  chats: readonly ChatSummary[],
  selected: string | null,
  limit = RAIL_CHATS,
  checks?: ReadonlyMap<string, ChatCheckStatus>,
): ChatSummary[] {
  const rank = (chat: ChatSummary): number | null =>
    chat.needs_attention
      ? 0
      : working(chat) || checks?.get(chat.id)?.state === "running"
        ? 1
        : checks?.has(chat.id) ||
            chat.status === "failed" ||
            chat.goes_on_at != null ||
            folderStateLabel(chat.folder_state) !== null
          ? 2
          : null;
  const open = chats.find((chat) => chat.id === selected && rank(chat) === null);
  const asking = chats
    .map((chat, index) => ({ chat, index, rank: rank(chat) }))
    .filter(
      (entry): entry is { chat: ChatSummary; index: number; rank: number } => entry.rank !== null,
    )
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.chat);
  if (open === undefined) return asking.slice(0, limit);
  // The open chat keeps its place even when more ask than the rail holds.
  const others = asking.filter((chat) => chat.id !== open.id).slice(0, limit - 1);
  return [...others, open];
}

export function projectName(folder: string): string {
  const parts = folder.split(/[\\/]/).filter((part) => part !== "");
  return parts[parts.length - 1] ?? folder;
}

/**
 * A sidebar with nothing to show yet waits this long before it draws placeholder rows: a list
 * that answers at once must never flash them.
 */
export const SKELETON_AFTER_MS = 150;
/** The lists are this late before the sidebar says, quietly, what the app is doing. */
export const OPENING_NOTE_AFTER_MS = 2000;

/** Whether `on` has held for `ms` without a break. */
function useHeldFor(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && held;
}

/**
 * The sidebar before its first list, on a launch with nothing kept from the last one: two projects
 * and their chats as bars of the rows' own size. It says nothing and is not read out; the section
 * around it is marked busy.
 */
function SidebarSkeleton() {
  return (
    <ul className="chat-skeleton" aria-hidden="true" data-testid="chats-skeleton">
      <li data-project="" />
      <li />
      <li />
      <li />
      <li data-project="" />
      <li />
    </ul>
  );
}

/** The time now, to the minute: the rows' "4m" and "2h" move on without a render a second. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * Takes the list to the part a new thing came into. It stands before MakeRoom, so the list is there
 * when the rows' new places are read, and they glide to them. The part's place is read and not its
 * box, which is elsewhere while the part is on its way.
 */
function Reveal({
  list,
  part,
  for: thing,
}: {
  readonly list: RefObject<HTMLElement | null>;
  readonly part: RefObject<HTMLElement | null>;
  /** The new thing, once the list can show it. */
  readonly for: string | null;
}) {
  useLayoutEffect(() => {
    const [view, target] = [list.current, part.current];
    if (!thing || !view || !target) return;
    const place = target.offsetTop - (target.offsetParent === view ? 0 : view.offsetTop);
    view.scrollTop = place - Number.parseFloat(getComputedStyle(view).scrollPaddingTop);
  }, [list, part, thing]);
  return null;
}

/**
 * New chat and Search share the first row. The workspace tools stay above the scrolling list
 * of chats waiting on you, chats without a folder, projects with their chats, the way to the archive, and the person's
 * other computers once there is one.
 */
export const ChatList = steady(function ChatList({
  active = true,
  checks,
  onChecks,
  chats,
  error,
  selected,
  second,
  onBeside,
  onSelect,
  onNewChat,
  composing = false,
  organization,
  createdProjectId,
  onNewProject,
  onProjectNewChat,
  onProjectOpen,
  onProjectRemove,
  onCustomize,
  dashboardOpen = false,
  onDashboard,
  onPulls,
  pullsOpen = false,
  onAutomations,
  automationsOpen = false,
  automationsStopped = 0,
  onChatOptions,
  view = "chats",
  onView,
  snoozed = 0,
  onWake,
  board = chats,
  onLoose,
  autoDeleteDays = 0,
  onSearch,
  onFactory,
  factoryOpen = false,
  members,
  computers,
  computer = null,
  onComputer,
  opening = false,
  onRetry,
  rail = false,
}: {
  readonly active?: boolean;
  readonly checks?: ReadonlyMap<string, ChatCheckStatus>;
  readonly onChecks?: (id: string) => void;
  readonly chats: readonly ChatSummary[] | null;
  readonly error: string | null;
  /**
   * The database has not answered with the lists yet: `chats` is what the last launch kept, or
   * nothing. The rows read as they will; only a wait long enough to notice is mentioned.
   */
  readonly opening?: boolean;
  /** Reads the lists again, for the error's Retry. */
  readonly onRetry?: () => void;
  /**
   * The sidebar is folded to its rail: the chats that ask for something stand there as marks
   * (`railChats`), since the projects' rows are not drawn.
   */
  readonly rail?: boolean;
  readonly selected: string | null;
  readonly second?: string | null;
  readonly onBeside?: (chatId: string) => void;
  readonly onSelect: (chatId: string) => void;
  readonly onNewChat: () => void;
  /** New chat's page is the one on show: its button is the chosen one, as an open chat's row is. */
  readonly composing?: boolean;
  readonly organization?: WorkspaceSnapshot | null;
  readonly createdProjectId?: string | null;
  readonly onNewProject?: () => void;
  readonly onProjectNewChat?: (project: ProjectSummary) => void;
  /**
   * Opens the project's page on a tab: its overview, its chats, its variables and secrets, its
   * settings. Its name opens it; its menu opens each tab.
   */
  readonly onProjectOpen?: (project: ProjectSummary, tab?: ProjectTab) => void;
  /** Removes a project from the workspace (its menu's last entry). */
  readonly onProjectRemove?: (project: ProjectSummary) => void;
  readonly onCustomize?: () => void;
  /**
   * Opens the Dashboard; the row counts the chats whose agent works now, after a volt dot while
   * one needs you.
   */
  readonly onPulls?: () => void;
  readonly pullsOpen?: boolean;
  readonly onDashboard?: () => void;
  /** The Dashboard is open over the window (its button says so to assistive technology). */
  readonly dashboardOpen?: boolean;
  /** Opens Automations: what starts by itself, at a time or when something is sent. */
  readonly onAutomations?: () => void;
  readonly automationsOpen?: boolean;
  /** How many schedules Ghost switched off that nobody has looked at yet: a dot on its button. */
  readonly automationsStopped?: number;
  readonly onChatOptions?: (chat: ChatSummary) => void;
  /** The list on show, whose chats `chats` are; its foot leads to the others (lib/workspace.ts). */
  readonly view?: ChatListView;
  readonly onView?: (view: ChatListView) => void;
  /** How many chats are set aside until later: their list is offered while there are any. */
  readonly snoozed?: number;
  /** Brings a chat back that was set aside, from its row. */
  readonly onWake?: (chat: ChatSummary) => void;
  /** The chats the Dashboard shows, which its row counts, whichever list is on show here. */
  readonly board?: readonly ChatSummary[] | null;
  /** What the menu of a chat without a folder does; without it such a chat has its options alone. */
  readonly onLoose?: (chat: ChatSummary, what: LooseAct) => void;
  readonly autoDeleteDays?: number;
  readonly onSearch?: () => void;
  /**
   * Software Factory (an experiment): opens it over the window, on a project or, from its own row,
   * on the open chat's. Absent while the experiment is off, and then nothing of it shows here.
   */
  readonly onFactory?: (project: ProjectSummary | null) => void;
  /** Software Factory is open over the window (its row says so to assistive technology). */
  readonly factoryOpen?: boolean;
  /** Membership groups each project's running workers under its coordinator. */
  readonly members?: ReadonlyMap<string, CoordinationMember>;
  /** The person's other computers, a group of their own once there is one. */
  readonly computers?: readonly OtherComputer[] | null;
  /** The one in the place of a chat, by id. */
  readonly computer?: string | null;
  readonly onComputer?: (id: string) => void;
}) {
  const archived = view === "archived";
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [sectionFolded, setSectionFolded] = useState(false);
  const [computersFolded, setComputersFolded] = useState(false);
  const [looseFolded, setLooseFolded] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // A project just made is shown: its section unfolds, a search ends, and Reveal goes to it.
  const revealed = useRef<string | null>(null);
  const reveal =
    createdProjectId && createdProjectId !== revealed.current && view === "chats" && !rail
      ? createdProjectId
      : null;
  useLayoutEffect(() => {
    if (!reveal) return;
    if (sectionFolded || query) {
      setSectionFolded(false);
      setQuery("");
    } else revealed.current = reveal;
  }, [reveal, sectionFolded, query]);
  const fold = (folder: string, folded: boolean) =>
    setFolded((current) => {
      if (current.has(folder) === folded) return current;
      const next = new Set(current);
      if (folded) next.add(folder);
      else next.delete(folder);
      return next;
    });
  const search = useRef<HTMLInputElement>(null);
  const dashboardButton = useDashboardButton(dashboardOpen);
  const now = useMinute();
  // Answer requests keep priority over a failed check. A run sent back for an
  // automatic fix stays visible in its own row without asking a person too.
  const asking = new Set<string>();
  const all = (chats ?? []).map((chat) => {
    if (chat.needs_attention || !checks?.get(chat.id)?.needs) return chat;
    asking.add(chat.id);
    return { ...chat, needs_attention: true };
  });
  const unanswered = opening && error === null;
  const skeleton = useHeldFor(unanswered && chats === null, SKELETON_AFTER_MS);
  const late = useHeldFor(unanswered, OPENING_NOTE_AFTER_MS);
  // The rows that take the placeholders' place ease in once, so the swap is not a cut.
  const followsSkeleton = useRef(false);
  if (skeleton) followsSkeleton.current = true;
  // Workers stay in the global activity count. Project navigation, its numeric
  // shortcuts and the folded rail all use the same coordinator row.
  const teams = new Map<string, { busy: number; attention: boolean; failed: boolean }>();
  for (const chat of all) {
    const worker = members?.get(chat.id);
    if (worker?.role !== "worker") continue;
    const team = teams.get(worker.project_id) ?? { busy: 0, attention: false, failed: false };
    if (working(chat)) team.busy++;
    team.attention ||= chat.needs_attention;
    team.failed ||= chat.status === "failed" || chat.status === "auth_required";
    teams.set(worker.project_id, team);
  }
  const rows =
    view !== "chats" || !members?.size
      ? all
      : all.flatMap((chat) => {
          const member = members.get(chat.id);
          if (!member) return [chat];
          if (member.role === "worker") return [];
          const team = teams.get(member.project_id);
          if (!team) return [chat];
          const status: ChatSummary["status"] =
            working(chat) || chat.status === "failed"
              ? chat.status
              : team.busy
                ? "running"
                : team.failed
                  ? "failed"
                  : chat.status;
          return [{ ...chat, status, needs_attention: chat.needs_attention || team.attention }];
        });
  const filtered = rows.filter((chat) =>
    `${chat.title ?? "New chat"} ${chat.folder} ${chat.agent_name}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const membership = new Map(organization?.chats.map((entry) => [entry.chat.id, entry]));
  const listed = listedProjects(organization);
  const projects = organization
    ? [...listed]
        // Leave other pickers alone. UUIDv7 breaks ties within a millisecond.
        .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))
        .map((project) => ({
          folder: project.id,
          name: project.name,
          color: project.color,
          project,
          chats: filtered
            .filter((chat) => membership.get(chat.id)?.project_id === project.id)
            .sort((a, b) =>
              // What is set aside stands by when it comes back, pinned or not.
              view === "snoozed"
                ? 0
                : Number(membership.get(b.id)?.pinned) - Number(membership.get(a.id)?.pinned) ||
                  Number(members?.get(b.id)?.role === "coordinator") -
                    Number(members?.get(a.id)?.role === "coordinator"),
            ),
        }))
        .filter(
          (project) =>
            project.chats.length > 0 ||
            (view !== "snoozed" &&
              (!query || project.name.toLowerCase().includes(query.toLowerCase()))),
        )
    : projectsOf(filtered).map((project) => ({
        ...project,
        name: projectName(project.folder),
        color: null,
        project: null,
      }));
  // Without a folder there is no project to stand under: they have a heading of their own, over the
  // projects, and in the archive they stand first.
  const loose = filtered
    .filter((chat) => isLoose(membership.get(chat.id)))
    .sort((a, b) => Number(membership.get(b.id)?.pinned) - Number(membership.get(a.id)?.pinned));
  // One set aside with a question still open was asked before: it says so in its row alone.
  const waiting = view === "snoozed" ? [] : filtered.filter((chat) => chat.needs_attention);
  // A coordinator can be archived or set aside. Keep outstanding approvals reachable until replaced.
  if (view === "chats" && !query && members?.size) {
    const present = new Set(
      rows
        .map((chat) => members.get(chat.id))
        .filter((m) => m?.role === "coordinator")
        .map((m) => m?.project_id),
    );
    for (const chat of all) {
      const member = members.get(chat.id);
      if (chat.needs_attention && member?.role === "worker" && !present.has(member.project_id))
        waiting.push(chat);
    }
  }
  const visible = [
    ...((archived ? sectionFolded : looseFolded) ? [] : loose.map((chat) => chat.id)),
    ...visibleChatIds(projects, folded, sectionFolded),
  ];
  // The chats come first: the group takes its place under them.
  const others =
    onComputer && chats !== null
      ? (computers ?? []).filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
      : [];
  // What the list holds, in its order: when it changes, the rows that stay glide to their places.
  const held = [
    waiting.map((chat) => chat.id),
    loose.length,
    sectionFolded ? [] : projects.map((project) => project.folder),
    visible,
    snoozed > 0,
    computersFolded ? others.length > 0 : others.map(({ id }) => id),
  ].join("|");
  const shortcuts = useRef(visible);
  shortcuts.current = visible;
  useEffect(() => {
    if (!active) return;
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      // Like Ctrl+J, none of these acts behind an open dialog (the Dashboard, the palette, a
      // sheet): what they open would land unseen under it.
      if (document.querySelector("dialog[open]")) return;
      const index = chatShortcutIndex(event);
      if (index !== null) {
        const chatId = shortcuts.current[index];
        if (chatId === undefined) return;
        event.preventDefault();
        onSelect(chatId);
      } else if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (onSearch) onSearch();
        else setSearching(true);
      } else if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        onNewChat();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [onNewChat, onSearch, onSelect, active]);
  useEffect(() => {
    if (searching) search.current?.focus();
  }, [searching]);
  // A row that leaves with the keyboard on it gives it to the next (lib/focusReturn.ts).
  const keyboard = useRef<Element | null>(null);
  useEffect(() => {
    if (keyboard.current === null || keyboard.current.isConnected) return;
    keyboard.current = null;
    focusLeft();
  });
  const section = { chats: "Projects", snoozed: "Snoozed", archived: "Archived" }[view];
  const busy = board?.filter((chat) => chat.status === "running").length ?? 0;
  const needing =
    board?.filter((chat) => chat.needs_attention || checks?.get(chat.id)?.needs).length ?? 0;
  const railedComputers = rail ? railComputers(others, computer) : [];
  const railed = rail ? railChats(rows, selected, RAIL_CHATS - railedComputers.length, checks) : [];
  const dashboardWords = [
    "Dashboard",
    needing > 0 ? `${needing} ${needing === 1 ? "needs" : "need"} you` : null,
    busy > 0 ? `${busy} working` : null,
  ]
    .filter(Boolean)
    .join(", ");
  // Software Factory's row counts its coordinators and workers at work, as the Dashboard's does.
  const factoryBusy = board?.filter((chat) => members?.has(chat.id) && working(chat)).length ?? 0;
  const factoryWords =
    factoryBusy > 0 ? `Software Factory, ${factoryBusy} working` : "Software Factory";
  const automationsWords =
    automationsStopped > 0 ? `Automations, ${automationsStopped} switched off` : "Automations";
  // The project the open chat is in: Software Factory's row opens on it.
  const selectedProject =
    listed.find((project) => project.id === membership.get(selected ?? "")?.project_id) ?? null;
  const row = (chat: ChatSummary, project?: string) => (
    <ChatEntry
      key={chat.id}
      chat={chat}
      onOptions={onChatOptions}
      items={
        project === undefined && onLoose && !archived
          ? looseChatItems(
              listed.length,
              (what) => onLoose(chat, what),
              onChatOptions && (() => onChatOptions(chat)),
            )
          : undefined
      }
    >
      <ChatRow
        check={chat.needs_attention && !asking.has(chat.id) ? undefined : checks?.get(chat.id)}
        chat={chat}
        selected={chat.id === selected}
        second={chat.id === second}
        onBeside={onBeside}
        onSelect={onSelect}
        shortcut={visible.indexOf(chat.id)}
        member={members?.get(chat.id)}
        workerCount={
          project !== undefined && members?.get(chat.id)?.role === "coordinator"
            ? teams.get(project)?.busy
            : undefined
        }
        pinned={membership.get(chat.id)?.pinned === true}
        deletion={archived ? deletionDate(membership.get(chat.id), autoDeleteDays) : null}
        now={now}
      />
      {chat.snoozed && onWake ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-24 chat-row-menu chat-row-wake"
          aria-label={`Bring back ${chat.title ?? "New chat"}`}
          data-tip="Bring back"
          data-testid="chat-row-wake"
          onClick={() => onWake(chat)}
        >
          <AlarmClockOff size={14} />
        </button>
      ) : null}
    </ChatEntry>
  );
  const groupedRows = (items: readonly ChatSummary[], project?: string) => {
    const groups = new Map<string, ChatSummary[]>();
    if (!query && view === "chats")
      for (const item of items) {
        const id = membership.get(item.id)?.marks?.group;
        if (id) {
          const group = groups.get(id) ?? [];
          group.push(item);
          groups.set(id, group);
        }
      }
    return items.map((item) => {
      const id = membership.get(item.id)?.marks?.group;
      const group = id ? groups.get(id) : undefined;
      if (!id || !group || group.length < 2) return row(item, project);
      if (item !== group[0]) return null;
      const done = group.filter(
        (chat) => chat.status === "ready" || chat.status === "stopped",
      ).length;
      return (
        <li key={id} className="several-row">
          <details open={group.some((chat) => chat.id === selected)}>
            <summary className="g-button g-button-ghost g-button-28">
              <ChevronRight size={14} aria-hidden="true" />
              <span>{item.title ?? "One task"}</span>
              {group.map((chat) => (
                <AgentMark key={chat.id} agent={chat.agent_id} size={14} />
              ))}
              <small>
                {done}/{group.length} done
              </small>
            </summary>
            <ul className="chat-chats">{group.map((chat) => row(chat, project))}</ul>
          </details>
        </li>
      );
    });
  };
  return (
    <nav aria-label="Chats" className="chat-navigation" data-testid="chat-list">
      <div className="chat-nav-actions">
        {/* In the window's band, beside the fold button; folded, the first of the rail's column. */}
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28 chat-nav-search"
          data-tour="search"
          aria-label="Search"
          aria-keyshortcuts="Control+K Meta+K"
          data-tip={`Search (${commandKey()} K)`}
          onClick={() => (onSearch ? onSearch() : setSearching((value) => !value))}
          aria-expanded={onSearch ? undefined : searching}
        >
          <Search size={16} />
        </button>
        <div className="chat-nav-new">
          <button
            type="button"
            className="chat-nav-action chat-nav-create"
            data-testid="new-chat-button"
            data-tour="new-chat"
            aria-label="New chat"
            aria-current={composing ? "page" : undefined}
            aria-keyshortcuts="Control+N Meta+N"
            data-tip={`New chat (${commandKey()} N)`}
            onClick={onNewChat}
          >
            <SquarePen size={16} />
            <span>New chat</span>
          </button>
          {/* Shown under the pointer, and apart from the button's spoken and voice-control name. */}
          <Keys keys={[commandKey(), "N"]} />
        </div>
        {onDashboard ? (
          <button
            ref={dashboardButton}
            type="button"
            className="chat-nav-action"
            onClick={onDashboard}
            data-testid="dashboard-button"
            data-tour="dashboard"
            aria-haspopup="dialog"
            aria-expanded={dashboardOpen}
            aria-label={dashboardWords}
            data-tip={dashboardWords}
          >
            <LayoutDashboard size={16} />
            <span>Dashboard</span>
            {needing > 0 || busy > 0 ? (
              <span className="chat-nav-count" aria-hidden="true">
                {needing > 0 ? <StatusDot tone="volt" /> : null}
                {busy > 0 ? busy : null}
              </span>
            ) : null}
          </button>
        ) : null}
        {onFactory ? (
          <button
            type="button"
            className="chat-nav-action"
            onClick={(event) => {
              // WebKit does not focus a clicked button; the factory hands focus back to it.
              event.currentTarget.focus();
              onFactory(selectedProject);
            }}
            data-testid="factory-button"
            data-tour="software-factory"
            aria-haspopup="dialog"
            aria-expanded={factoryOpen}
            aria-label={factoryWords}
            data-tip={factoryWords}
          >
            <Factory size={16} />
            <span>Software Factory</span>
            {factoryBusy > 0 ? (
              <span className="chat-nav-count" aria-hidden="true">
                {factoryBusy}
              </span>
            ) : null}
          </button>
        ) : null}
        {onPulls ? (
          <button
            type="button"
            className="chat-nav-action"
            onClick={(event) => {
              event.currentTarget.focus();
              onPulls();
            }}
            data-testid="pulls-button"
            aria-haspopup="dialog"
            aria-expanded={pullsOpen}
            aria-label="Pull requests"
            data-tip="Pull requests and issues"
          >
            <GitPullRequest size={16} />
            <span>Pull requests</span>
          </button>
        ) : null}
        {onAutomations ? (
          <button
            type="button"
            className="chat-nav-action"
            onClick={(event) => {
              // WebKit does not focus a clicked button; the page hands focus back to it.
              event.currentTarget.focus();
              onAutomations();
            }}
            data-testid="automations-button"
            data-tour="automations"
            aria-haspopup="dialog"
            aria-expanded={automationsOpen}
            aria-label={automationsWords}
            data-tip={automationsWords}
          >
            <Workflow size={16} />
            <span>Automations</span>
            {automationsStopped > 0 ? (
              <span className="chat-nav-count" aria-hidden="true">
                <StatusDot tone="red" />
              </span>
            ) : null}
          </button>
        ) : null}
        {onCustomize ? (
          <button
            type="button"
            className="chat-nav-action"
            onClick={onCustomize}
            data-testid="customize-button"
            data-tour="customize"
            aria-label="Customize"
            data-tip="Customize"
          >
            <SlidersHorizontal size={16} />
            <span>Customize</span>
          </button>
        ) : null}
        {searching ? (
          <input
            ref={search}
            className="g-input chat-sidebar-search"
            aria-label="Search chats"
            placeholder="Find a chat…"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setSearching(false);
                setQuery("");
              }
            }}
          />
        ) : null}
      </div>
      {railed.length + railedComputers.length > 0 ? (
        <ul className="chat-rail" aria-label="Chats at work">
          {railed.map((chat) => (
            <li key={chat.id}>
              <RailChat
                check={
                  chat.needs_attention && !asking.has(chat.id) ? undefined : checks?.get(chat.id)
                }
                chat={chat}
                selected={chat.id === selected}
                onSelect={onSelect}
                onBeside={onBeside}
                second={chat.id === second}
              />
            </li>
          ))}
          {onComputer
            ? railedComputers.map((entry) => (
                <li key={entry.id}>
                  <RailComputer
                    computer={entry}
                    open={entry.id === computer}
                    now={now}
                    onOpen={onComputer}
                  />
                </li>
              ))
            : null}
        </ul>
      ) : null}
      {error !== null ? (
        <p role="alert" className="ui-error chat-sidebar-error" data-testid="chats-error">
          <span>{error}</span>
          {onRetry ? (
            <button type="button" className="g-button g-button-ghost g-button-24" onClick={onRetry}>
              Retry
            </button>
          ) : null}
        </p>
      ) : null}
      <Reveal list={scroll} part={sectionRef} for={sectionFolded || query ? null : reveal} />
      <MakeRoom list={scroll} order={held} still={chats === null || query !== "" || rail} />
      <div
        ref={scroll}
        className="chat-project-scroll"
        data-glide=""
        onScroll={(event) => markEdges(event.currentTarget, null)}
      >
        {waiting.length > 0 ? (
          <section className="chat-attention" aria-label="Needs you" data-room="">
            <h2 className="chat-section-label">
              <span className="chat-section-title">Needs you</span>
              <span className="chat-section-count">{waiting.length}</span>
            </h2>
            {waiting.map((chat) => (
              <button
                key={chat.id}
                type="button"
                className="chat-attention-row"
                data-room=""
                onClick={() =>
                  asking.has(chat.id) && onChecks ? onChecks(chat.id) : onSelect(chat.id)
                }
              >
                <span className="chat-attention-mark">
                  <StatusDot tone="volt" />
                </span>
                <span>
                  {chat.title ?? "New chat"}
                  <small>
                    {" · "}
                    {asking.has(chat.id)
                      ? checkLabel(checks?.get(chat.id))
                      : (organization?.projects.find(
                          (project) => project.id === membership.get(chat.id)?.project_id,
                        )?.name ?? projectName(chat.folder))}
                  </small>
                </span>
              </button>
            ))}
          </section>
        ) : null}
        {loose.length > 0 && !archived ? (
          <LooseChats open={!looseFolded} onToggle={() => setLooseFolded((value) => !value)}>
            {groupedRows(loose)}
          </LooseChats>
        ) : null}
        <section
          ref={sectionRef}
          className="chat-project-section"
          data-room=""
          data-goes-on=""
          aria-label={section}
          aria-busy={unanswered && chats === null ? true : undefined}
          onFocus={(event) => {
            keyboard.current = event.target;
          }}
          onBlur={() => {
            keyboard.current = null;
          }}
        >
          <h2 className="chat-section-label" data-tour={view === "chats" ? "projects" : undefined}>
            <button
              type="button"
              className="chat-section-toggle"
              aria-expanded={!sectionFolded}
              onClick={() => setSectionFolded((value) => !value)}
            >
              <span className="chat-section-title">{section}</span>
              <ChevronDown className="chat-section-chevron" size={12} aria-hidden="true" />
            </button>
            {onNewProject && view === "chats" ? (
              <button
                type="button"
                className="g-button g-button-ghost g-button-icon g-button-24 chat-section-action"
                title="New project"
                aria-label="New project"
                onClick={onNewProject}
              >
                <FolderPlus size={16} aria-hidden="true" />
              </button>
            ) : null}
          </h2>
          {sectionFolded ? null : (
            <>
              {chats !== null &&
              (view === "chats" ? !query && projects.length === 0 : all.length === 0) ? (
                view !== "chats" ? (
                  <p className="chat-sidebar-empty">No {section.toLowerCase()} chats.</p>
                ) : (
                  // A new profile: what a project is, and the one way to make one.
                  <div className="chat-sidebar-start" data-testid="chats-empty">
                    <p>No projects yet</p>
                    <p className="chat-sidebar-start-note">
                      A project is a folder your agents work in, with its chats. You do not need one
                      to start a chat.
                    </p>
                    {onNewProject ? (
                      <button
                        type="button"
                        className="g-button g-button-outline g-button-28"
                        onClick={onNewProject}
                      >
                        <Plus size={14} aria-hidden="true" />
                        New project
                      </button>
                    ) : null}
                  </div>
                )
              ) : null}
              {query && filtered.length === 0 ? (
                <p className="chat-sidebar-empty">No chats match “{query}”.</p>
              ) : null}
              {skeleton ? <SidebarSkeleton /> : null}
              {loose.length > 0 && archived ? <LooseList>{groupedRows(loose)}</LooseList> : null}
              <ul
                className="chat-projects"
                data-settled={followsSkeleton.current && chats !== null ? "" : undefined}
              >
                {projects.map((project) => {
                  const open = !folded.has(project.folder);
                  return (
                    <li key={project.folder} data-room="">
                      <ProjectHeading
                        name={project.name}
                        folder={project.folder}
                        project={project.project}
                        chats={project.chats}
                        open={open}
                        archived={view !== "chats"}
                        onFold={(folded) => fold(project.folder, folded)}
                        onOpen={onProjectOpen}
                        onNewChat={onProjectNewChat}
                        onRemove={onProjectRemove}
                        onFactory={onFactory}
                      />
                      {open ? (
                        <ul className="chat-chats" data-room="">
                          {groupedRows(project.chats, project.folder)}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {onView && view === "chats" && snoozed > 0 ? (
            <button
              type="button"
              className="chat-see-all"
              data-room=""
              data-testid="chats-snoozed"
              onClick={() => onView("snoozed")}
            >
              <AlarmClock size={16} />
              Snoozed
              <span className="chat-see-all-count">{snoozed}</span>
            </button>
          ) : null}
          {onView ? (
            <button
              type="button"
              className="chat-see-all"
              data-room=""
              data-tour="archived-chats"
              onClick={() => onView(view === "chats" ? "archived" : "chats")}
            >
              {view === "chats" ? <Archive size={16} /> : <ArrowLeft size={16} />}
              {view === "chats" ? "Archived chats" : "Back to projects"}
            </button>
          ) : null}
        </section>
        {onComputer && others.length > 0 ? (
          <ComputersGroup
            computers={others}
            open={computer}
            folded={computersFolded}
            now={now}
            onFold={() => setComputersFolded((value) => !value)}
            onOpen={onComputer}
          />
        ) : null}
      </div>
      {/* Under the lists: above them it would push every row away from the hand that goes for one. */}
      {late ? (
        <p role="status" className="chat-sidebar-empty g-enter" data-testid="chats-opening">
          Finishing the last session
        </p>
      ) : null}
    </nav>
  );
});

/**
 * One chat in the collapsed rail: its agent's mark in the nav's column, wearing on its shoulder what
 * its row shows at its end (a volt dot while it needs you, red when it failed, the loader while it
 * works, a clock while it waits for a usage limit). Its title is its tip; its name says the title
 * and how it stands.
 */
function RailChat({
  check,
  second,
  onBeside,
  chat,
  selected,
  onSelect,
}: {
  readonly check?: ChatCheckStatus;
  readonly chat: ChatSummary;
  readonly selected: boolean;
  readonly second: boolean;
  readonly onBeside?: (id: string) => void;
  readonly onSelect: (chatId: string) => void;
}) {
  const folder = folderStateLabel(chat.folder_state);
  const title = chat.title ?? "New chat";
  const goesOn = folder === null ? (chat.goes_on_at ?? null) : null;
  const state =
    checkLabel(check)?.toLowerCase() ??
    (chat.needs_attention
      ? "waiting for your answer"
      : goesOn !== null
        ? goesOnWords(goesOn).toLowerCase()
        : (folder ?? statusWord(chat.status).toLowerCase()));
  return (
    <button
      type="button"
      className="chat-rail-chat"
      aria-current={selected}
      data-second={second ? "" : undefined}
      aria-label={`${title}, ${chat.agent_name}, ${state}`}
      data-tip={title}
      data-testid="rail-chat"
      data-test-chat-id={chat.id}
      onClick={(event) => {
        if ((event.ctrlKey || event.metaKey) && onBeside) onBeside(chat.id);
        else onSelect(chat.id);
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && onBeside) {
          event.preventDefault();
          onBeside(chat.id);
        }
      }}
    >
      <span className="chat-rail-mark" aria-hidden="true">
        <AgentMark agent={chat.agent_id} size={16} />
        {chat.needs_attention ? (
          <StatusDot tone="volt" />
        ) : check ? (
          <CheckMark check={check} />
        ) : goesOn !== null ? (
          <GoesOnMark at={goesOn} />
        ) : chat.status === "failed" || folder !== null ? (
          <StatusDot tone="red" />
        ) : working(chat) ? (
          <PixelLoader size={12} tempo="tool" />
        ) : null}
      </span>
    </button>
  );
}

/**
 * The folder folds the chats. The name opens the project and the arrow beside it opens its menu.
 * Left and Right on the name fold and unfold. A right-click opens the same menu as the arrow.
 */
function ProjectHeading({
  name,
  folder,
  project,
  chats,
  open,
  archived,
  onFold,
  onOpen,
  onNewChat,
  onRemove,
  onFactory,
}: {
  readonly name: string;
  readonly folder: string;
  /** The project, where the workspace is read; without it the heading only folds. */
  readonly project: ProjectSummary | null;
  readonly chats: readonly ChatSummary[];
  readonly open: boolean;
  readonly archived: boolean;
  readonly onFold: (folded: boolean) => void;
  readonly onOpen?: (project: ProjectSummary, tab?: ProjectTab) => void;
  readonly onNewChat?: (project: ProjectSummary) => void;
  readonly onRemove?: (project: ProjectSummary) => void;
  readonly onFactory?: (project: ProjectSummary | null) => void;
}) {
  const menu = useRef<RowMenuHandle>(null);
  const page = project && onOpen ? (tab?: ProjectTab) => onOpen(project, tab) : null;
  const items = projectMenuItems({
    project,
    archived,
    open: page,
    factory: onFactory,
    remove: onRemove,
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a right-click opens what the heading's own menu button opens, and the keyboard reaches that button.
    <div
      className="chat-project-heading"
      data-open={open ? "" : undefined}
      data-tour={archived ? undefined : "project-page"}
      onContextMenu={
        items.length > 0
          ? (event) => {
              event.preventDefault();
              menu.current?.open();
            }
          : undefined
      }
    >
      {/* The folder doubles as the fold control. Its name opens the project. */}
      <button
        type="button"
        className="chat-project-fold"
        aria-label={`Chats in ${name}`}
        aria-expanded={open}
        data-tip={open ? "Fold" : "Unfold"}
        data-testid="project-fold"
        onClick={() => onFold(open)}
      >
        {open ? <FolderOpen size={16} /> : <Folder size={16} />}
        <ChevronRight className="chat-project-chevron" size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="chat-project-name"
        title={page ? `Open ${name}` : folder}
        aria-keyshortcuts={items.length > 0 ? "Alt+ArrowDown" : undefined}
        aria-expanded={page ? undefined : open}
        data-testid="project-open"
        onClick={(event) => {
          // WebKit does not focus a clicked button; the page hands focus back to it on close.
          event.currentTarget.focus();
          if (page) page();
          else onFold(open);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && open) {
            event.preventDefault();
            onFold(true);
          } else if (event.key === "ArrowRight" && !open) {
            event.preventDefault();
            onFold(false);
          } else if (event.altKey && event.key === "ArrowDown" && menu.current) {
            event.preventDefault();
            menu.current.open();
          }
        }}
      >
        <span className="chat-project-label">{name}</span>
        {open ? null : <FoldedState chats={chats} />}
      </button>
      {items.length > 0 ? (
        <RowMenu
          label={`Manage ${name}`}
          variant="dropdown"
          items={items}
          size={24}
          className="chat-project-menu"
          testId="project-menu"
          handle={menu}
        />
      ) : null}
      {onNewChat && project && !archived ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-24 chat-project-new"
          aria-label={`New chat in ${name}`}
          data-tip={`New chat in ${name}`}
          data-testid="project-new-chat"
          onClick={() => onNewChat(project)}
        >
          <Plus size={14} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * A folded project says what its chats are doing at the end of its name: a volt square while one
 * needs you, the loader while one works, a red square when one failed, a clock while one goes on
 * after a usage limit. Otherwise it is quiet.
 */
function FoldedState({ chats }: { readonly chats: readonly ChatSummary[] }) {
  if (chats.some((chat) => chat.needs_attention))
    return (
      <span className="chat-project-state">
        <StatusDot tone="volt" label="A chat needs you" />
      </span>
    );
  if (chats.some((chat) => chat.status === "running" || chat.status === "starting"))
    return (
      <span className="chat-project-state">
        <PixelLoader size={12} tempo="tool" label="A chat is working" />
      </span>
    );
  if (chats.some((chat) => chat.status === "failed" && chat.goes_on_at == null))
    return (
      <span className="chat-project-state">
        <StatusDot tone="red" label="A chat failed" />
      </span>
    );
  const goesOn = chats.flatMap((chat) => chat.goes_on_at ?? []);
  if (goesOn.length > 0)
    return (
      <span className="chat-project-state">
        <GoesOnMark at={Math.min(...goesOn)} />
      </span>
    );
  return null;
}

/**
 * One chat under its folder. The agent appears over the branch on hover or keyboard focus.
 * A pin, status or age stays at the end of the title.
 */
function ChatRow({
  check,
  chat,
  selected,
  second,
  onBeside,
  onSelect,
  shortcut = -1,
  member,
  workerCount = 0,
  pinned = false,
  deletion,
  now,
}: {
  readonly check?: ChatCheckStatus;
  readonly chat: ChatSummary;
  readonly selected: boolean;
  readonly second: boolean;
  readonly onBeside?: (chatId: string) => void;
  readonly onSelect: (chatId: string) => void;
  /** The chat's part in a project's Software Factory, if it has one. */
  readonly member?: CoordinationMember;
  readonly workerCount?: number;
  /** The row's place among the visible chats: the first nine open with Ctrl+1 to Ctrl+9. */
  readonly shortcut?: number;
  readonly pinned?: boolean;
  readonly deletion?: Date | null;
  /** The time the rows' ages are counted from. */
  readonly now: number;
}) {
  const folder = folderStateLabel(chat.folder_state);
  const goesOn = folder === null ? (chat.goes_on_at ?? null) : null;
  const label =
    checkLabel(check) ??
    (chat.needs_attention
      ? "Waiting for your answer"
      : goesOn !== null
        ? goesOnWords(goesOn, now)
        : (folder ?? statusWord(chat.status)));
  const running = chat.status === "running" || chat.status === "starting";
  // A chat that is set aside says when it comes back where another says how old it is, beside its
  // state. Without a time that is only "Until needed", which gives way to its state.
  const until = chat.snoozed ? shortWhen(chat.snoozed, now) : null;
  const timed = chat.snoozed?.until != null;
  const age = deletion
    ? deletion.getTime() <= now
      ? "Due"
      : `Expires ${deletion.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
    : shortAgo(chat.updated_at, now);
  const activity = workerCount
    ? `${workerCount} ${workerCount === 1 ? "worker" : "workers"} active`
    : null;
  const expiry = deletion
    ? `\nEligible for deletion on ${deletion.toLocaleDateString()}. Restore or pin to keep.`
    : "";
  const aside = chat.snoozed ? `\n${asideText(chat.snoozed, now)}` : "";
  const details = `${member ? `${memberWords(member)} · ` : ""}${chat.agent_name} · ${activity ?? label}\n${chat.folder}${aside}${expiry}`;
  return (
    <button
      type="button"
      className="chat-row"
      aria-current={selected}
      data-second={second ? "" : undefined}
      title={`${chat.title ?? "New chat"}\n${details}`}
      aria-description={details}
      data-test-role={member?.role}
      data-testid="chat-row"
      data-test-chat-id={chat.id}
      data-test-status={chat.status}
      data-test-attention={String(chat.needs_attention)}
      data-test-folder-state={chat.folder_state}
      data-running={running ? "" : undefined}
      aria-keyshortcuts={
        shortcut >= 0 && shortcut < 9 ? `Control+${shortcut + 1} Meta+${shortcut + 1}` : undefined
      }
      onClick={(event) => {
        if ((event.ctrlKey || event.metaKey) && onBeside) onBeside(chat.id);
        else onSelect(chat.id);
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && onBeside) {
          event.preventDefault();
          onBeside(chat.id);
        }
      }}
    >
      {/* The agent is named even when the branch is showing. */}
      <span className="chat-row-mark" aria-hidden="true">
        <AgentMark agent={chat.agent_id} size={16} />
      </span>
      <span className="chat-row-title" data-testid="chat-row-title">
        {chat.title ?? "New chat"}
      </span>
      {member?.role === "coordinator" ? (
        <span className="chat-row-role">
          <Factory
            size={14}
            aria-label={activity ? `Project coordinator, ${activity}` : "Project coordinator"}
          />
          {workerCount ? <span aria-hidden="true">{workerCount}</span> : null}
        </span>
      ) : null}
      {pinned ? <Pin className="chat-pin-mark" size={10} aria-label="Pinned" /> : null}
      {chat.needs_attention ? (
        <span className="chat-row-status">
          <StatusDot tone="volt" label={label} />
        </span>
      ) : check ? (
        <span className="chat-row-status">
          <CheckMark check={check} />
        </span>
      ) : goesOn !== null ? (
        <span className="chat-row-status">
          <GoesOnMark at={goesOn} now={now} />
        </span>
      ) : chat.status === "failed" || folder !== null ? (
        <span className="chat-row-status">
          <StatusDot tone="red" label={label} />
        </span>
      ) : running ? (
        <span className="chat-row-status">
          <PixelLoader size={12} tempo="tool" label={label} />
        </span>
      ) : !timed && (until ?? age) ? (
        <span className="chat-row-time" aria-hidden="true">
          {until ?? age}
        </span>
      ) : null}
      {timed ? (
        <span className="chat-row-time" aria-hidden="true">
          {until}
        </span>
      ) : null}
    </button>
  );
}
