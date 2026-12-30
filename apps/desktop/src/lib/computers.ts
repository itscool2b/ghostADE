import { listen } from "@tauri-apps/api/event";
import { useEffect, useSyncExternalStore } from "react";
import {
  type BrowserRect,
  type ComputerState,
  type ComputersEvent,
  type ComputerTarget,
  commands,
  type OtherComputer,
  type OtherComputers,
  type RemovedComputer,
} from "../bindings";
import { getResolvedAppearance, subscribeAppearance } from "./appearance";
import { settle } from "./ipc";
import { ago } from "./remote";

/**
 * The Ghost on the person's other computers, used from this window (docs/remote-sessions.md, "From
 * another computer"). Rust holds a page for each, the remote page itself, and lays it over the place
 * of a chat. The window draws what is around it: the rows in Settings and the sidebar, the bar over
 * the page, and in the bell what waits there. It is told how a computer stands and which chats wait,
 * never a chat's title or a word of one.
 *
 * Whoever has no other computer pays nothing for this: the list is asked for once, and before the
 * first computer nothing listens, follows or asks again.
 */

export const COMPUTERS_EVENT = "ghost-computers";

/** Everything the window asks for. Fixtures answer it without a page (dev/computersFixture.ts). */
export interface ComputersApi {
  list(): Promise<OtherComputers>;
  /** Adds the computer a pairing link is of; answers once it has answered, some seconds at most. */
  add(link: string): Promise<OtherComputer>;
  cancelAdd(): Promise<void>;
  /** Brings a computer's page up, on a chat when one is named. `again` asks one that is away now. */
  show(id: string, chat: string | null, again: boolean): Promise<void>;
  /** Lays a computer's page over `rect` (CSS pixels of the window), or hides it. */
  place(id: string, rect: BrowserRect | null, visible: boolean): Promise<void>;
  /** The page as it shows, as a data URL; `null` where the engine cannot take one. */
  picture(id: string): Promise<string | null>;
  /** Gives the page the keyboard, and takes it back for what Ghost opened in front of it. */
  focus(id: string): Promise<void>;
  takeKeyboard(): Promise<void>;
  /** Whether this window is dark, for the pages in it. */
  look(dark: boolean): Promise<void>;
  remove(id: string): Promise<RemovedComputer>;
  /** Where a pressed notification leads, once. */
  takeNavigation(): Promise<ComputerTarget | null>;
  listen(listener: (event: ComputersEvent) => void): Promise<unknown>;
}

export const tauriComputersApi: ComputersApi = {
  list: () => settle(commands.computersList()),
  add: (link) => settle(commands.computersAdd(link)),
  cancelAdd: async () => {
    await settle(commands.computersAddCancel());
  },
  show: async (id, chat, again) => {
    await settle(commands.computersShow(id, chat, again));
  },
  place: async (id, rect, visible) => {
    await settle(commands.computersPlace(id, rect, visible));
  },
  picture: (id) => settle(commands.computersPicture(id)),
  focus: async (id) => {
    await settle(commands.computersFocus(id));
  },
  takeKeyboard: async () => {
    await settle(commands.computersTakeKeyboard());
  },
  look: async (dark) => {
    await settle(commands.computersLook(dark));
  },
  remove: (id) => settle(commands.computersRemove(id)),
  takeNavigation: () => settle(commands.computersTakeNavigation()),
  listen: (listener) => listen<ComputersEvent>(COMPUTERS_EVENT, (event) => listener(event.payload)),
};

export interface ComputersView {
  /** The computers, in the sidebar's order; `null` until they were read. */
  readonly computers: readonly OtherComputer[] | null;
  /** Why this system cannot show one, when it cannot. */
  readonly unavailable: string | null;
  /** Why the list could not be read. */
  readonly failed: string | null;
}

const UNREAD: ComputersView = { computers: null, unavailable: null, failed: null };

/** The computers and how they stand, as Rust says it, for every part of the window that draws them. */
export class ComputersStore {
  readonly api: ComputersApi;
  #view = UNREAD;
  #reading: Promise<void> | null = null;
  #attending: Promise<void> | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #openers = new Set<(target: ComputerTarget) => void>();

  constructor(api: ComputersApi) {
    this.api = api;
  }

  readonly getSnapshot = (): ComputersView => this.#view;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Calls `open` with where a notification of another computer leads, as it is pressed. */
  readonly onOpen = (open: (target: ComputerTarget) => void): (() => void) => {
    this.#openers.add(open);
    return () => {
      this.#openers.delete(open);
    };
  };

  /** Reads the list, once. From the first computer on it is followed. */
  read(): Promise<void> {
    this.#reading ??= this.#list().then(() =>
      this.#view.computers?.length ? this.#attend() : undefined,
    );
    return this.#reading;
  }

  async add(link: string): Promise<OtherComputer> {
    // From before its page opens: that wears this window's look, and says how it goes.
    await this.#attend();
    const added = await this.api.add(link);
    await this.#list();
    return added;
  }

  /** Takes a computer off the list; answers whether it was told to forget this one. */
  async remove(id: string): Promise<boolean> {
    const { told } = await this.api.remove(id);
    await this.#list();
    return told;
  }

  #show(view: Partial<ComputersView>): void {
    this.#view = { ...this.#view, ...view };
    for (const listener of [...this.#listeners]) listener();
  }

  async #list(): Promise<void> {
    try {
      const { computers, unavailable } = await this.api.list();
      this.#show({ computers, unavailable, failed: null });
    } catch (error) {
      const failed = error instanceof Error ? error.message : String(error);
      this.#show({ computers: this.#view.computers ?? [], failed });
    }
  }

  /** Follows the computers, from now until the window goes. */
  #attend(): Promise<void> {
    this.#attending ??= this.#begin();
    return this.#attending;
  }

  async #begin(): Promise<void> {
    const look = () => this.api.look(getResolvedAppearance() === "dark").catch(() => {});
    subscribeAppearance(look);
    // Rust keeps where a pressed notification leads, for a window that was asleep or still loading.
    window.addEventListener("focus", () => void this.#navigate());
    await Promise.all([look(), this.api.listen((event) => this.#hear(event)).catch(() => {})]);
    // What changed before anybody listened.
    await this.#list();
    await this.#navigate();
  }

  #hear(event: ComputersEvent): void {
    if (event.type === "changed") this.#show({ computers: event.computers });
    else if (event.type === "key") press(event.key);
    else void this.#navigate();
  }

  async #navigate(): Promise<void> {
    const target = await this.api.takeNavigation().catch(() => null);
    if (target) for (const open of [...this.#openers]) open(target);
  }
}

/** A shortcut of Ghost's own, pressed while a computer's page had the keyboard: it acts here. */
function press(key: string): void {
  const mac = document.documentElement.dataset.os === "macos";
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      ctrlKey: !mac,
      metaKey: mac,
      bubbles: true,
      cancelable: true,
    }),
  );
}

export const computersStore = new ComputersStore(tauriComputersApi);

/** The other computers. They are read once `when` holds: the chats come first. */
export function useComputers(store: ComputersStore, when = true): ComputersView {
  useEffect(() => {
    if (when) void store.read();
  }, [store, when]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** The states in which the computer's own page is there and speaks for itself. */
const SPEAKS: ReadonlySet<ComputerState> = new Set([
  "connecting",
  "ready",
  "away",
  "signed_out",
  "paused",
  "quiet",
]);

/** Whether a computer's page is what the place of a chat shows. */
export const showsPage = (computer: OtherComputer): boolean =>
  computer.open && SPEAKS.has(computer.state);

/** The states only a person can end, by pairing again, updating or opening its page anew. */
const LOST: ReadonlySet<ComputerState> = new Set(["removed", "unpaired", "version", "stopped"]);

/** Whether a computer is out of reach until somebody does something about it here. */
export const isLost = (computer: Pick<OtherComputer, "state">): boolean => LOST.has(computer.state);

const chats = (count: number): string => `${count} ${count === 1 ? "chat" : "chats"}`;

/** "2 chats need you", for as many as do. */
export const needsYou = (computer: Pick<OtherComputer, "waiting">): string | null => {
  const count = computer.waiting.length;
  return count === 0 ? null : `${chats(count)} ${count === 1 ? "needs" : "need"} you`;
};

/** How a computer stands, for its row in Settings: a dot's colour and a few words. */
export function standing(
  computer: OtherComputer,
  now: number,
): { readonly tone?: "green" | "amber" | "red" | "off" | "volt"; readonly words: string } {
  const seen = computer.seen_at === null ? "" : ` · Last seen ${ago(computer.seen_at, now)}`;
  switch (computer.state) {
    case "asleep":
      return { tone: "off", words: `Connects when you open it${seen}` };
    case "opening":
    case "connecting":
      return { tone: "amber", words: "Connecting…" };
    case "ready": {
      const waits = needsYou(computer);
      return waits
        ? { tone: "volt", words: `Connected now · ${waits}` }
        : { tone: "green", words: "Connected now" };
    }
    case "away":
      return { tone: "off", words: `Not reachable${seen}` };
    case "signed_out":
      return { tone: "amber", words: "Not signed in to its Ghost account" };
    case "paused":
      return { tone: "amber", words: "Its plan has no room for this computer" };
    case "elsewhere":
      return { tone: "amber", words: "Another workspace is open there" };
    case "removed":
      return { tone: "red", words: "It does not know this computer any more" };
    case "version":
      return { tone: "red", words: "Its Ghost does not match this one" };
    case "unpaired":
      return { tone: "red", words: "Not paired any more" };
    case "unreached":
      return { tone: "amber", words: "Ghost's website could not be reached" };
    case "stopped":
      return { tone: "red", words: "Its page stopped" };
    case "quiet":
      return { words: "Open it to see how it stands" };
  }
}

/** What helps: a new pairing, another try, or taking it off the list. */
export type Remedy = "pair" | "again" | "remove";

/** Why a computer's page is not there, and what to do. `null` while it is, or is on its way. */
export function halted(computer: OtherComputer): {
  readonly title: string;
  readonly help: string;
  readonly remedies: readonly { readonly label: string; readonly does: Remedy }[];
} | null {
  const { name } = computer;
  const remove = { label: "Remove", does: "remove" } as const;
  switch (computer.state) {
    case "removed":
      return {
        title: `${name} does not know this computer any more`,
        help: "It was removed there. Pair again to go on.",
        remedies: [{ label: "Pair again", does: "pair" }, remove],
      };
    case "unpaired":
      return {
        title: `${name} is not paired any more`,
        help: "What this computer kept to reach it is gone. Pair again to go on.",
        remedies: [{ label: "Pair again", does: "pair" }, remove],
      };
    case "elsewhere":
      return {
        title: `Another workspace is open on ${name}`,
        help: "This computer is paired with a different one. Open that one there, or pair again with the one that is open.",
        remedies: [
          { label: "Try again", does: "again" },
          { label: "Pair again", does: "pair" },
        ],
      };
    case "version":
      return {
        title: `The Ghost on ${name} does not match this one`,
        help: "Update Ghost on both computers, then try again.",
        remedies: [{ label: "Try again", does: "again" }],
      };
    case "unreached":
      return {
        title: "Ghost's website could not be reached",
        help: `${name} opens through it. Check the internet connection. Ghost tries again by itself.`,
        remedies: [{ label: "Try now", does: "again" }],
      };
    case "stopped":
      return {
        title: `The page of ${name} stopped`,
        help: "Your chats there go on. Open it again to see them.",
        remedies: [{ label: "Open again", does: "again" }],
      };
    default:
      return null;
  }
}

/** What to do about a computer that is not ready, for its row in Settings. */
export function advice(computer: OtherComputer): string | null {
  switch (computer.state) {
    case "away":
      return "Turn it on and open Ghost there. Its Remote access has to be on.";
    case "signed_out":
      return "Sign in there, in Settings, Remote access.";
    case "paused":
      return "Make room there, in Settings, Remote access.";
    default:
      return halted(computer)?.help ?? null;
  }
}

/** The most rows one computer has in the bell. */
const BELL_ROWS = 3;

/** What waits for the person on another computer, as a row of the bell. */
export interface WaitsThere {
  readonly key: string;
  readonly title: string;
  readonly target: { readonly computer: string; readonly chat: string | null };
}

/** The bell's rows for what waits on other computers: a few of each, then how many more. */
export function waitsThere(computers: readonly OtherComputer[]): WaitsThere[] {
  return computers.flatMap(({ id, name, waiting }) => {
    const rows = waiting.length > BELL_ROWS + 1 ? waiting.slice(0, BELL_ROWS) : waiting;
    const more = waiting.length - rows.length;
    return [
      ...rows.map(({ chat, text, since }) => ({
        // A chat that was answered and asks again is news again.
        key: `computer:${id}:${chat}:${since}`,
        title: `On ${name}: ${text}`,
        target: { computer: id, chat },
      })),
      ...(more > 0
        ? [
            {
              key: `computer:${id}`,
              title: `On ${name}: ${more} more chats need you`,
              target: { computer: id, chat: null },
            },
          ]
        : []),
    ];
  });
}
