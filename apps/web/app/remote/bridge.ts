/**
 * This page in the window of a Ghost on another computer (docs/remote-sessions.md, "From another
 * computer"). There the page is what it is in any browser: it pairs by itself, keeps its own key
 * and speaks to its computer sealed. Only the frame around it is Ghost's, so the page tells the
 * window what the window draws beside it, and does what the window's own buttons ask.
 *
 * The page believes it is there only with both the mark in its address and the object Ghost puts
 * into it before any script runs (apps/desktop/src-tauri/src/computers/bridge.js). In a browser
 * there is no such object, and nothing here does anything.
 *
 * What it says is short and closed: how the connection stands, the computer's name, the open
 * chat's id, and which chats wait for the person, by agent and kind of request. No chat's title and
 * no word of a message is ever in it. The window reads it by its shape (computers/bridge.rs) and
 * passes over what it does not know, so either side may be the newer one.
 */
import type { PermissionRequest, UiPrompt } from "../../../desktop/src/bindings";
import type { Transcript } from "../../../desktop/src/lib/chat/transcript";
import type { RemoteClient, State } from "./client";

/** What Ghost's window puts into the page. */
export interface GhostWindow {
  /** How the window looked when the page was opened. */
  readonly look?: unknown;
  say(message: object): void;
  listen(listener: (message: unknown) => void): () => void;
}

export type WindowLook = "light" | "dark";

/** What this page can do when it is told, so that the window asks an older one for nothing more. */
const FEATURES = ["look", "show", "pair", "forget"] as const;

/** How long a chat that newly waits is `reading` at most, until the page knows what for. */
const READ_MS = 3_000;

/** Ghost's window around this page, or `null` in a browser. */
export function ghostWindow(page: unknown = globalThis.window): GhostWindow | null {
  const { ghostWindow: ghost, location } = (page ?? {}) as {
    ghostWindow?: Partial<GhostWindow>;
    location?: Pick<Location, "search">;
  };
  if (!ghost || new URLSearchParams(location?.search).get("in") !== "ghost") return null;
  return typeof ghost.say === "function" && typeof ghost.listen === "function"
    ? (ghost as GhostWindow)
    : null;
}

/** Whether this page is in Ghost's window: what is a browser's to offer is not offered there. */
export const inGhost = (): boolean => ghostWindow() !== null;

const isLook = (look: unknown): look is WindowLook => look === "light" || look === "dark";

let look: WindowLook | null | undefined;
const lookListeners = new Set<() => void>();

/** How Ghost's window looks, which the page wears instead of its computer's look; or `null`. */
export function windowLook(): WindowLook | null {
  if (look === undefined) {
    const first = ghostWindow()?.look;
    look = isLook(first) ? first : null;
  }
  return look;
}

export function onWindowLook(listener: () => void): () => void {
  lookListeners.add(listener);
  return () => lookListeners.delete(listener);
}

type Kind = "command" | "edit" | "read" | "fetch" | "plan" | "permission" | "question";

const TOOL_KINDS: Partial<Record<NonNullable<PermissionRequest["kind"]>, Kind>> = {
  execute: "command",
  edit: "edit",
  delete: "edit",
  move: "edit",
  read: "read",
  search: "read",
  fetch: "fetch",
  switch_mode: "plan",
};

const isQuestion = (prompt: UiPrompt): boolean => prompt.type !== "notify";

/** What kind of request a chat waits on: the oldest without an answer. No word of the request. */
export function waitsFor(transcript: Transcript): Kind | null {
  for (const item of transcript.items.values()) {
    if (item.kind === "permission" && !item.resolution)
      return (item.request.kind && TOOL_KINDS[item.request.kind]) || "permission";
    if (item.kind === "question" && !item.resolution && isQuestion(item.request.prompt))
      return "question";
  }
  return null;
}

/** The parts of the page's client the window has to do with, so tests can stand in for it. */
export type Joined = Pick<
  RemoteClient,
  "getState" | "subscribe" | "newest" | "pair" | "use" | "wake" | "follow" | "close" | "forget"
>;

type Chat = NonNullable<State["overview"]>["chats"][number]["chat"];

/** The chats that wait for the person, while the computer is there to be answered. */
function waitingChats(state: State): readonly Chat[] {
  if (state.phase.name !== "ready" || !state.overview) return [];
  return state.overview.chats
    .filter((entry) => entry.chat.needs_attention && !entry.archived)
    .map((entry) => entry.chat);
}

/** Joins the page to Ghost's window; the answer leaves it. */
export function joinWindow(client: Joined, ghost: GhostWindow): () => void {
  let over = false;
  let said = "";
  let reading = false;
  let chats: { readonly of: unknown; readonly list: readonly Chat[] } = { of: null, list: [] };
  /** What each waiting chat waits for, as last read, and of which moment of the chat that is. */
  const known = new Map<string, { readonly at: number; readonly kind: Kind | null }>();

  const waiting = (): readonly Chat[] => {
    const state = client.getState();
    // The page draws many times a second while an agent writes; the list changes seldom.
    const of = state.phase.name === "ready" ? state.overview : null;
    if (chats.of !== of) chats = { of, list: waitingChats(state) };
    return chats.list;
  };

  const tell = () => {
    const state = client.getState();
    const { phase } = state;
    // Up only once its chats are read: what waited there before is on the first list it says.
    const reads = phase.name === "ready" && !state.overview;
    const message = {
      type: "state",
      link: reads ? "connecting" : phase.name === "away" ? (state.held ?? "away") : phase.name,
      ...(phase.name === "ended" ? { why: phase.why } : {}),
      host: state.host ? { id: state.host.id, name: state.host.name } : null,
      chat: state.opening ?? state.chat?.id ?? null,
      waiting: waiting().map(({ id, agent_name: agent }) => {
        // One not read yet counts already. The window rings once it can say what it waits for.
        const kind = known.has(id) ? known.get(id)?.kind : "reading";
        return { chat: id, agent, ...(kind ? { kind } : {}) };
      }),
    };
    const words = JSON.stringify(message);
    if (words === said) return;
    said = words;
    ghost.say(message);
  };

  /** Reads what the waiting chats wait for, one after another. */
  const read = async () => {
    if (reading) return;
    reading = true;
    for (;;) {
      const next = waiting().find((chat) => known.get(chat.id)?.at !== chat.updated_at);
      if (!next || over) break;
      let late: ReturnType<typeof setTimeout> | undefined;
      const kind = await Promise.race([
        client.newest(next.id).then(waitsFor),
        new Promise<null>((done) => {
          late = setTimeout(done, READ_MS, null);
        }),
      ]).catch(() => null);
      clearTimeout(late);
      // The connection went meanwhile: it is read once the computer is back.
      if (over || client.getState().phase.name !== "ready") break;
      known.set(next.id, { at: next.updated_at, kind });
      tell();
    }
    reading = false;
  };

  const changed = () => {
    const list = waiting();
    // A computer that is away keeps what it waited on; one that answers says what still does.
    if (client.getState().phase.name === "ready" && known.size > 0) {
      const still = new Set(list.map((chat) => chat.id));
      for (const id of known.keys()) if (!still.has(id)) known.delete(id);
    }
    tell();
    if (list.length > 0) void read();
  };

  const hear = (message: unknown) => {
    if (message === null || typeof message !== "object") return;
    const told = message as Record<string, unknown>;
    switch (told.type) {
      case "look":
        if (!isLook(told.look) || told.look === look) return;
        look = told.look;
        for (const listener of lookListeners) listener();
        return;
      case "show":
        // A chat that does not open says why in the list, as one of the list's own does.
        if (typeof told.chat === "string") void client.follow(told.chat);
        else client.close();
        return;
      case "pair":
        // The person pasted this link into Ghost's own window and pressed Add there.
        if (typeof told.link === "string")
          void client.pair(told.link, typeof told.name === "string" ? told.name : undefined);
        return;
      case "forget":
        void client.forget().then((done) => {
          if (!over) ghost.say({ type: "forgotten", told: done });
        });
        return;
      case "wake": {
        const { phase, hosts } = client.getState();
        const ended = phase.name === "ended" ? (phase.refused ?? hosts[0]?.hostId) : undefined;
        if (ended) client.use(ended);
        else client.wake();
        return;
      }
    }
  };

  const leave = ghost.listen(hear);
  const quiet = client.subscribe(changed);
  ghost.say({ type: "hello", features: FEATURES });
  changed();
  return () => {
    over = true;
    quiet();
    leave();
  };
}
