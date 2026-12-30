/**
 * Bringing older chats in (docs/chat-import.md): the commands, where it stands as a store for
 * React, what is chosen of what was found, and the words for it. The core looks, reads and saves;
 * the window asks and shows.
 */
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type ChatImportFolder,
  type ChatImportFound,
  type ChatImportPage,
  type ChatImportPick,
  type ChatImportReason,
  type ChatImportRemoved,
  type ChatImportResult,
  type ChatImportStatus,
  type ChatImportStep,
  commands,
} from "../bindings";
import { shortAgo } from "./chat/present";
import { settle } from "./ipc";

export const CHAT_IMPORT_CHANGED = "ghost-chat-import-changed";

/** Everything the window asks for. The fixture implements it without an agent's files. */
export interface ChatImportApi {
  status(): Promise<ChatImportStatus>;
  /** Looks for older chats in the agents' own folders. */
  look(): Promise<ChatImportStatus>;
  found(): Promise<ChatImportFound>;
  /** Some chats of one folder, from the `offset`th on. */
  chats(folder: string, offset: number): Promise<ChatImportPage>;
  /** Asks an agent for its chats with its own command. */
  ask(agent: string): Promise<ChatImportStatus>;
  bring(picks: ChatImportPick[]): Promise<ChatImportStatus>;
  /** Ends what goes on, or forgets what was found. */
  stop(): Promise<ChatImportStatus>;
  /** Takes a visit's chats away again; answers once they are gone. */
  remove(visit: string): Promise<ChatImportRemoved>;
  listen(listener: (status: ChatImportStatus) => void): () => void;
}

export const tauriChatImportApi: ChatImportApi = {
  status: () => settle(commands.chatImportStatus()),
  look: () => settle(commands.chatImportLook()),
  found: () => settle(commands.chatImportFound()),
  chats: (folder, offset) => settle(commands.chatImportChats(folder, offset)),
  ask: (agent) => settle(commands.chatImportAsk(agent)),
  bring: (picks) => settle(commands.chatImportBring(picks)),
  stop: () => settle(commands.chatImportStop()),
  remove: (visit) => settle(commands.chatImportRemove(visit)),
  listen: (listener) => {
    let stop: (() => void) | null = null;
    let stopped = false;
    void listen<ChatImportStatus>(CHAT_IMPORT_CHANGED, (event) => listener(event.payload)).then(
      (unlisten) => {
        if (stopped) unlisten();
        else stop = unlisten;
      },
      () => {
        // Outside the app (a fixture): no events.
      },
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
};

/** Where it stands, as the core said it last. */
export class ChatImportStore {
  readonly api: ChatImportApi;
  readonly #listeners = new Set<() => void>();
  #status: ChatImportStatus | null = null;
  #listening = false;

  constructor(api: ChatImportApi) {
    this.api = api;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    if (!this.#listening) {
      this.#listening = true;
      this.api.listen((status) => this.#take(status));
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): ChatImportStatus | null => this.#status;

  /** An answer and an event may come in either order: the older one is not shown. */
  #take(status: ChatImportStatus): void {
    if (this.#status !== null && status.revision < this.#status.revision) return;
    this.#status = status;
    for (const listener of this.#listeners) listener();
  }

  /** Reads where it stands. What can still be taken back changes without anybody saying so. */
  async read(): Promise<void> {
    this.#take(await this.api.status());
  }

  /** Goes on to a step, and shows where that led. A refusal goes to whoever asked for it. */
  async go(step: (api: ChatImportApi) => Promise<ChatImportStatus>): Promise<void> {
    this.#take(await step(this.api));
  }

  /**
   * The person is done with it: a look ends, and what was found is forgotten. Chats on their way go
   * on coming.
   */
  async leave(): Promise<void> {
    const waits = () => ["looking", "ready", "done"].includes(this.#status?.step.type ?? "");
    // A question to an agent is taken back first, and leaves what was found before it.
    for (let tries = 0; tries < 2 && waits(); tries += 1) await this.go((api) => api.stop());
  }

  /** Takes a visit's chats away again. */
  async remove(visit: string): Promise<ChatImportRemoved> {
    try {
      return await this.api.remove(visit);
    } finally {
      await this.read().catch(() => {});
    }
  }
}

export const chatImports = new ChatImportStore(tauriChatImportApi);

/** Where it stands, asked for as the part that shows it comes. */
export function useChatImport(store: ChatImportStore): {
  readonly status: ChatImportStatus | null;
  /** It was asked for, whatever came of it. */
  readonly asked: boolean;
} {
  const status = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    let live = true;
    const answered = () => {
      if (live) setAsked(true);
    };
    store.read().then(answered, answered);
    return () => {
      live = false;
    };
  }, [store]);
  return { status, asked };
}

/** While chats come in or go, the window's lists are read again no more often than this. */
export const LISTS_EVERY_MS = 1500;

/**
 * Reads the window's lists again while chats come in or go, and once more when that ends: nobody is
 * notified of a chat that was brought in, so the lists do not hear of it by themselves.
 */
export function followChatImport(store: ChatImportStore, readLists: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let moving = false;
  const read = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    readLists();
  };
  const stop = store.subscribe(() => {
    const step = store.getSnapshot()?.step.type;
    const moves = step === "bringing" || step === "removing";
    if (moves) timer ??= setTimeout(read, LISTS_EVERY_MS);
    else if (moving) read();
    moving = moves;
  });
  return () => {
    stop();
    if (timer !== null) clearTimeout(timer);
  };
}

/** What is taken of a folder: every chat but some, or only some. */
export interface Choice {
  readonly all: boolean;
  /** By `ChatImportChat.key`: the ones left out, or the only ones taken. */
  readonly but: ReadonlySet<string>;
}

/** By `ChatImportFolder.key`. A folder nobody touched is not among them. */
export type Choices = ReadonlyMap<string, Choice>;

const NONE: ReadonlySet<string> = new Set();

/** A folder that is there is taken whole until somebody says otherwise. */
export function choiceOf(choices: Choices, folder: ChatImportFolder): Choice {
  return choices.get(folder.key) ?? { all: folder.place === "here", but: NONE };
}

/** How many of the folder's chats are taken. */
export function takenOf(choices: Choices, folder: ChatImportFolder): number {
  const { all, but } = choiceOf(choices, folder);
  return all ? Math.max(0, folder.chats - but.size) : Math.min(folder.chats, but.size);
}

export function takenIn(choices: Choices, folders: readonly ChatImportFolder[]): number {
  return folders.reduce((sum, folder) => sum + takenOf(choices, folder), 0);
}

export function chatsIn(folders: readonly ChatImportFolder[]): number {
  return folders.reduce((sum, folder) => sum + folder.chats, 0);
}

export function takes(choice: Choice, chat: string): boolean {
  return choice.but.has(chat) !== choice.all;
}

/** These folders whole, or nothing of them. */
export function withFolders(
  choices: Choices,
  folders: readonly ChatImportFolder[],
  all: boolean,
): Choices {
  const next = new Map(choices);
  for (const folder of folders) next.set(folder.key, { all, but: NONE });
  return next;
}

/** One chat of a folder in or out. */
export function withChat(choices: Choices, folder: ChatImportFolder, chat: string): Choices {
  const { all, but } = choiceOf(choices, folder);
  const next = new Set(but);
  if (!next.delete(chat)) next.add(chat);
  return new Map(choices).set(folder.key, { all, but: next });
}

/** What the core is asked to bring in. */
export function picksOf(choices: Choices, folders: readonly ChatImportFolder[]): ChatImportPick[] {
  return folders
    .filter((folder) => takenOf(choices, folder) > 0)
    .map((folder) => {
      const { all, but } = choiceOf(choices, folder);
      return { folder: folder.key, all, chats: [...but] };
    });
}

const NUMBER = new Intl.NumberFormat("en-US");

/** "1 chat", "1,204 chats". */
export function chatCount(chats: number): string {
  return `${NUMBER.format(chats)} ${chats === 1 ? "chat" : "chats"}`;
}

/** "40 of 214 chats". */
export function chatsOf(some: number, all: number): string {
  return `${NUMBER.format(some)} of ${chatCount(all)}`;
}

/** "1,204 sessions looked at, 214 chats so far". */
export function lookedAt(sessions: number, chats: number): string {
  return `${NUMBER.format(sessions)} ${sessions === 1 ? "session" : "sessions"} looked at, ${chatCount(chats)} so far`;
}

/** Before this an agent's clock was wrong. */
const known = (at: number) => at >= Date.UTC(2020, 0, 1);

const yearOf = (at: number) => new Date(at).getFullYear();

function day(at: number, year: boolean): string {
  return new Date(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: year ? "numeric" : undefined,
  });
}

/** From when to when: "Mar 2 to Dec 28", with the years where one of them is not this one. */
export function span(first: number, last: number, now: number): string {
  if (!known(last)) return "";
  const begun = known(first) && first < last;
  const years = yearOf(last) !== yearOf(now) || (begun && yearOf(first) !== yearOf(now));
  const [start, end] = [day(begun ? first : last, years), day(last, years)];
  return start === end ? end : `${start} to ${end}`;
}

/** How long ago, as the sidebar says it, and the day with its year for one of another year. */
export function age(at: number, now: number): string {
  const ago = shortAgo(at, now);
  return ago.includes(" ") && yearOf(at) !== yearOf(now) ? day(at, true) : ago;
}

/** The day a visit was, as a sentence says it. */
export function visitDay(at: number, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? "today"
    : `on ${day(at, yearOf(at) !== yearOf(now))}`;
}

/** The folder a folder is in, which tells two of the same name apart. */
export function parentOf(path: string): string {
  const end = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  // Of a drive or a root there is nothing above.
  return end < 0 || end === path.length - 1 ? path : path.slice(0, end) || path.slice(0, 1);
}

const LEFT: Readonly<Record<ChatImportReason, (one: boolean) => string>> = {
  gone: (one) => `${one ? "was" : "were"} no longer there.`,
  unreadable: (one) =>
    `could not be read. ${one ? "Its file is" : "Their files are"} damaged, or of a kind Ghost does not know.`,
  empty: () => "had nothing in it that a person said.",
  no_answer: (one) => `stayed behind: ${one ? "its" : "their"} agent gave no answer.`,
  not_saved: () => "could not be saved. Make room on the disk, then bring in the rest.",
};

/** Why chats did not come, or not whole, a sentence each. */
export function shortfalls({ left, stopped, partly }: ChatImportResult): string[] {
  const said = left.map(({ reason, chats }) => `${chatCount(chats)} ${LEFT[reason](chats === 1)}`);
  if (stopped > 0)
    said.push(
      stopped === 1
        ? "1 chat was not reached. The next look finds it."
        : `${chatCount(stopped)} were not reached. The next look finds them.`,
    );
  if (partly > 0)
    said.push(`${chatCount(partly)} came without parts that were damaged or too long to keep.`);
  return said;
}

/** "214 chats came in." */
export function cameIn(chats: number): string {
  return chats === 0 ? "No chats came in." : `${chatCount(chats)} came in.`;
}

/** What taking a visit's chats away did. */
export function wentAway({ removed, kept }: ChatImportRemoved): string {
  const went = removed === 0 ? "No chats were removed." : `${chatCount(removed)} removed.`;
  if (kept === 0) return went;
  return kept === 1
    ? `${went} 1 stayed, because it is in use or you went on with it.`
    : `${went} ${NUMBER.format(kept)} stayed, because they are in use or you went on with them.`;
}

/** One line for a row that leads here: what this is, or how far it is. */
export function standing(step: ChatImportStep | null): string {
  switch (step?.type) {
    case "looking":
      return "Looking through your agents' folders.";
    case "ready":
      return step.chats === 0 ? "Nothing new was found." : `${chatCount(step.chats)} found.`;
    case "bringing":
      return `${chatsOf(step.done, step.total)} so far.`;
    case "done":
      return cameIn(step.result.brought);
    case "removing":
      return `Removing ${chatsOf(step.done, step.total)}.`;
    default:
      return "Find what you did in Claude Code, Codex and your other agents, and go on with it here.";
  }
}
