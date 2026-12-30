import {
  type ChatMove,
  type ChatRole,
  type ChatSummary,
  commands,
  type ProjectChatCreate,
  type ProjectCreate,
  type ProjectInput,
  type ProjectSummary,
  type RoleModel,
  type StartChoices,
  type WorkspaceChat,
  type WorkspaceSnapshot,
} from "../bindings";
import { errorMessage } from "./errors";
import { settle } from "./ipc";
import { repoApi } from "./repos";
import { severalApi } from "./several";
import { soonestFirst } from "./snooze";

/** Earliest eligibility only. The host also checks open views, queued work and dependencies. */
export function deletionDate(entry: WorkspaceChat | undefined, days: number): Date | null {
  if (!entry?.archived || entry.pinned || !entry.auto_archived_at || !(days > 0)) return null;
  const date = new Date(
    Math.max(entry.auto_archived_at, entry.chat.updated_at) + days * 86_400_000,
  );
  return Number.isFinite(date.getTime()) ? date : null;
}

/** The sidebar's lists: the projects' chats, those set aside until later, and the archive. */
export type ChatListView = "chats" | "snoozed" | "archived";

/**
 * Those lists, each chat as it is now (`live`) and in the workspace's order; what is set aside
 * stands by when it comes back. This is the one place that leaves a chat out of a list: what looks
 * a chat up by its id (an open chat, the palette, a notification) reads all of them.
 */
export function chatLists(
  entries: readonly Pick<WorkspaceChat, "chat" | "archived">[],
  live: ReadonlyMap<string, ChatSummary>,
): Readonly<Record<ChatListView, readonly ChatSummary[]>> {
  const lists: Record<ChatListView, ChatSummary[]> = { chats: [], snoozed: [], archived: [] };
  for (const entry of entries) {
    const chat = live.get(entry.chat.id) ?? entry.chat;
    lists[entry.archived ? "archived" : chat.snoozed ? "snoozed" : "chats"].push(chat);
  }
  return { ...lists, snoozed: soonestFirst(lists.snoozed) };
}

/**
 * Whether this chat runs without a folder of the person's. It has an empty one of its own and a
 * project of its own around it, and that project is never shown.
 */
export function isLoose(entry: Pick<WorkspaceChat, "marks"> | null | undefined): boolean {
  return entry?.marks?.loose === true;
}

/**
 * The projects a person sees, in the workspace's order: every list, count and offer of projects reads
 * them here. A chat without a folder brings its own project, which only its chat is found through.
 */
export function listedProjects(
  workspace: Pick<WorkspaceSnapshot, "projects"> | null | undefined,
): readonly ProjectSummary[] {
  const projects = workspace?.projects ?? NONE;
  return projects.some((project) => project.loose)
    ? projects.filter((project) => !project.loose)
    : projects;
}
const NONE: readonly ProjectSummary[] = [];

/** Presentation transport only. Rust owns validation, persistence and session/folder safeguards. */
export const workspaceApi = {
  snapshot: () => settle(commands.workspaceSnapshot({ include_archived: true, project_id: null })),
  createProject: (request: ProjectCreate) => settle(commands.projectCreate(request)),
  updateProject: (id: string, input: ProjectInput) => settle(commands.projectUpdate(id, input)),
  addFolder: (id: string, path: string) => settle(commands.projectAddFolder(id, path)),
  rename: (id: string, title: string) => settle(commands.chatRename(id, title)),
  pin: (id: string, pinned: boolean) => settle(commands.chatPin(id, pinned)),
  /** A chat's Plan with or Build with, or none to clear it. */
  setRole: (id: string, role: ChatRole, choice: RoleModel | null) =>
    settle(commands.chatSetRole(id, role, choice)),
  archive: (id: string, archived: boolean) => settle(commands.chatArchive(id, archived)),
  /** Sets a chat aside until a time, or without one until it needs somebody. */
  snooze: (id: string, until: number | null) => settle(commands.chatSnooze(id, until)),
  wake: (id: string) => settle(commands.chatWake(id)),
  maintain: () => settle(commands.chatMaintenance()),
  deleteArchived: (id: string, updatedAt: number) => settle(commands.chatDelete(id, updatedAt)),
  move: (id: string, request: ChatMove) => settle(commands.chatMove(id, request)),
  preview: (folderId: string) => settle(commands.chatCreatePreview(folderId)),
  /** What a picked folder already is: its projects (Rust compares canonical folders) and
   * whether it is a managed worktree. */
  folderMatches: (path: string) => settle(commands.workspaceFolderMatches(path)),
  /** `start` is what was chosen for the chat before it was made. */
  createChat: (request: ProjectChatCreate, start: StartChoices | null = null) =>
    settle(commands.chatProjectCreate(request, start)),
  /** A chat without a folder: Rust makes it an empty one of its own. */
  repos: repoApi,
  several: severalApi,
  createLoose: (agentId: string, start: StartChoices | null = null) =>
    settle(commands.chatLooseCreate(agentId, start)),
  /** Makes a project of this name out of a chat without a folder, right where it is. */
  makeProject: (id: string, name: string) => settle(commands.chatMakeProject(id, name)),
  /** Deletes a chat without a folder. Its folder and the files in it stay. */
  deleteLoose: (id: string) => settle(commands.chatLooseDelete(id)),
  /** Opens the chat's folder in the computer's own file manager. */
  showFiles: (id: string) => settle(commands.chatShowFiles(id)),
};
type Cleanup = "maintain" | "deleteArchived" | "snooze" | "wake";
/** What a chat without a folder needs. Where they are missing, New chat asks for a folder. */
type Loose = "repos" | "several" | "createLoose" | "makeProject" | "deleteLoose" | "showFiles";
export type WorkspaceApi = Omit<typeof workspaceApi, Cleanup | Loose> &
  Partial<Pick<typeof workspaceApi, Cleanup | Loose>>;
export interface WorkspaceView {
  readonly data: WorkspaceSnapshot | null;
  /** Last project created from this window, once the snapshot includes it. */
  readonly createdProjectId: string | null;
  /**
   * `data` is the workspace this profile last showed (lib/launchCache.ts), there for the window's
   * first frame until the database answers. Nothing may take it as proof of what exists.
   */
  readonly cached: boolean;
  /** Why the last read of the workspace failed. An operation's own error goes to its caller. */
  readonly error: string | null;
  /** Operations running now, from every screen. None waits for another here. */
  readonly pending: number;
}
export const EMPTY_WORKSPACE: WorkspaceView = {
  data: null,
  createdProjectId: null,
  cached: false,
  error: null,
  pending: 0,
};

/** How one operation ended, for the caller that started it only. */
export type WorkspaceOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** The waits before reading the workspace again after a failed read; the last repeats. */
export const WORKSPACE_RETRY_MS = [500, 1000, 2000, 4000, 8000] as const;

export class WorkspaceStore {
  readonly api: WorkspaceApi;
  #state: WorkspaceView = EMPTY_WORKSPACE;
  #listeners = new Set<() => void>();
  #revision = 0;
  #pendingProjectId: string | null = null;
  /** Failed reads in a row, and the read waiting to try again. */
  #failures = 0;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #pending = 0;
  /** The newest read, which a superseded one waits for. */
  #latest: Promise<void> = Promise.resolve();
  readonly #waits: readonly number[];
  constructor(api: WorkspaceApi, waits: readonly number[] = WORKSPACE_RETRY_MS) {
    this.api = api;
    this.#waits = waits;
  }
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  getSnapshot = () => this.#state;
  #publish(state: WorkspaceView) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
  /**
   * Shows the workspace this profile last showed, before anything was read. The first read
   * replaces it; a workspace already read is never replaced by it.
   */
  hydrate(data: WorkspaceSnapshot): void {
    if (this.#state.data !== null) return;
    this.#publish({ ...this.#state, data, cached: true });
  }

  /** Called inside perform, including when New chat turns a picked folder into a project. */
  async createProject(request: ProjectCreate) {
    const project = await this.api.createProject(request);
    this.reveal(project.id);
    return project;
  }

  /** Called inside perform: the next read shows this project as one just made. */
  reveal(projectId: string): void {
    this.#pendingProjectId = projectId;
  }

  /** Reads the workspace. A read started later answers for this one, so it never lands stale. */
  refresh(): Promise<void> {
    const revision = ++this.#revision;
    if (this.#retry !== null) {
      clearTimeout(this.#retry);
      this.#retry = null;
    }
    const read = this.#read(revision);
    this.#latest = read;
    return read;
  }

  async #read(revision: number): Promise<void> {
    try {
      const data = await this.api.snapshot();
      if (revision !== this.#revision) return this.#latest;
      this.#failures = 0;
      let { createdProjectId } = this.#state;
      if (this.#pendingProjectId && data.projects.some((p) => p.id === this.#pendingProjectId)) {
        createdProjectId = this.#pendingProjectId;
        this.#pendingProjectId = null;
      }
      this.#publish({ ...this.#state, data, createdProjectId, cached: false, error: null });
    } catch (error) {
      if (revision !== this.#revision) return this.#latest;
      this.#publish({ ...this.#state, error: errorMessage(error) });
      // Read again until it answers: the database may still be opening after a restart.
      const wait = this.#waits[Math.min(this.#failures, this.#waits.length - 1)] ?? 8000;
      this.#failures += 1;
      this.#retry = setTimeout(() => {
        this.#retry = null;
        if (revision === this.#revision) void this.refresh();
      }, wait);
    }
  }

  /** Stops a waiting retry (the profile closed). */
  dispose(): void {
    if (this.#retry !== null) clearTimeout(this.#retry);
    this.#retry = null;
    this.#revision += 1;
    this.#latest = Promise.resolve();
  }
  /**
   * Runs `operation` at once, beside any other: nothing is dropped or made to wait here, because
   * Rust orders the changes that must not overlap. The caller gets its own value or error. The
   * workspace is read again either way, so a change made before a failure still shows.
   */
  async perform<T>(operation: () => Promise<T>): Promise<WorkspaceOutcome<T>> {
    this.#pending += 1;
    this.#publish({ ...this.#state, pending: this.#pending });
    try {
      const value = await operation();
      await this.refresh();
      return { ok: true, value };
    } catch (error) {
      void this.refresh();
      return { ok: false, error: errorMessage(error) };
    } finally {
      this.#pending -= 1;
      this.#publish({ ...this.#state, pending: this.#pending });
    }
  }
}
