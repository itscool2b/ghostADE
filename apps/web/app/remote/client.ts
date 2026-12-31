/**
 * A browser's remote session with one computer (docs/remote-sessions.md): the socket to the
 * relay, the sealed channel through it, and the state the page draws.
 *
 * The chat itself is folded by the desktop app's own reducer, from the same events its window
 * gets, so a turn reads the same here as there.
 *
 * Staying live on a phone:
 * - A phone that slept can hold a socket that still says it is open and carries nothing. When the
 *   page comes back to the front (`wake`), it asks the relay for a quick answer and starts a new
 *   session at once when none comes, rather than waiting out the keep-alive.
 * - A request with no answer in time means the same: the session is checked, and replaced if dead.
 * - A chat tapped while the session is starting opens as soon as it is up.
 * - Without a network, or when the relay says nothing, the page says that the computer cannot be
 *   reached and goes on trying (`unreachable`).
 * - Live events are folded as they arrive, and drawn at most once a frame.
 */

import type {
  ChatAttach,
  ChatImageContext,
  ChatSnapshot,
  ChatStatusUpdate,
  EventBatch,
  HistoryPage,
  ProjectSummary,
  PromptAck,
  UiAnswer,
  WorkspaceChat,
} from "../../../desktop/src/bindings";
import {
  applyEntries,
  compactToolUpdates,
  type Entry,
  type EventEntry,
  emptyTranscript,
  keepLive,
  type Transcript,
  withTasks,
} from "../../../desktop/src/lib/chat/transcript";
import { Channel, decode, encode, importSecret, randomBytes } from "./channel";
import { type Prefs, pressed } from "./kept";
import { keepLook } from "./lastLook";
import {
  type DraftValue,
  type MessageAttachments,
  type Preview,
  type PreviewSource,
  updateQueue,
  withPhotos,
} from "./messages";
import {
  deleteHost,
  type Look,
  loadHosts,
  onHostsChanged,
  type SavedHost,
  saveHost,
} from "./storage";

export type { Look } from "./storage";

export interface RemoteAgent {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
}

/** One thing a chat lets a person choose, as the app names it. */
export interface Choice {
  readonly value: string;
  readonly name: string;
}

/** A chat's models and thinking levels, and what it is set to. */
export interface Choices {
  readonly models: readonly Choice[];
  readonly model: string | null;
  readonly thinking: readonly Choice[];
  readonly thinking_level: string | null;
  readonly speed?: {
    readonly choices: readonly Choice[];
    readonly current: string;
    readonly note: string | null;
    readonly unavailable: string | null;
    readonly faster: readonly string[];
  };
}

export interface Accounts {
  readonly accounts: readonly Choice[];
  readonly current: string;
}

interface Created {
  readonly chat: WorkspaceChat;
  readonly unsent?: string;
}

export interface Overview {
  readonly host_name: string;
  readonly projects: readonly ProjectSummary[];
  readonly chats: readonly WorkspaceChat[];
  readonly agents: readonly RemoteAgent[];
  readonly default_agent: string | null;
}

/** Why a pairing is over, in a word: for Ghost's window, which says it in its own (bridge.ts). */
export type Why =
  | "incomplete"
  | "spent"
  | "version"
  | "elsewhere"
  | "removed"
  | "refused"
  | "other";

export type Phase =
  /** Nothing is paired and no pairing link was opened. */
  | { readonly name: "empty" }
  | { readonly name: "connecting" }
  /** The relay answers; the computer is off, asleep or has Ghost closed. */
  | { readonly name: "away" }
  | { readonly name: "ready" }
  /**
   * This pairing is over: the link was spent, or the computer no longer accepts this browser
   * (`refused` names it, so the page can offer to try again or to forget it). `back` names the
   * computer this page was with before a pairing link that did not work, to go back to.
   */
  | {
      readonly name: "ended";
      readonly reason: string;
      readonly why: Why;
      readonly refused?: string;
      readonly back?: string;
    };

export interface OpenChat {
  readonly id: string;
  readonly snapshot: ChatSnapshot;
  readonly transcript: Transcript;
  /** Older history exists and can be loaded. */
  readonly hasMore: boolean;
  readonly loadingEarlier: boolean;
}

export interface State {
  readonly phase: Phase;
  readonly hosts: readonly SavedHost[];
  /** The computer this session is with. */
  readonly host: { readonly id: string; readonly name: string } | null;
  readonly deviceId?: string;
  readonly overview: Overview | null;
  /** The chat being opened, before its history has arrived. */
  readonly opening: string | null;
  readonly chat: OpenChat | null;
  /**
   * What this computer's Ghost offers beyond the first version's requests, as it said when
   * the session opened. A control is shown only when its feature is named here: a request an
   * older Ghost does not know ends the session.
   */
  readonly features: readonly string[];
  /** How the computer looks, light or dark: as it said, or as it last said. */
  readonly look: Look | null;
  /**
   * Why the chat that was open closed by itself, in words for the list: the computer gave its
   * place to another device, or could not send the chat again. Gone at the next open.
   */
  readonly closed?: string | null;
  /**
   * Why the relay ended this browser's socket, when it said (`n` before `x`): the computer is
   * not signed in to its Ghost account, or it holds no place in the account's plan. Never about
   * this device, which does not count. Gone once the computer answers again.
   */
  readonly held?: "signed_out" | "paused" | null;
  /** This device has no network, or nothing answers at the relay's address. The page goes on trying. */
  readonly unreachable?: boolean;
  /** What this computer offers a browser for its notifications (push.ts), as it last said. */
  readonly push?: PushOffer | null;
}

export interface PushOffer {
  /** The relay's public key, which the browser's push service is told to listen to. */
  readonly key: string;
  /** Whether the computer has an address of this browser now. */
  readonly on: boolean;
}

/** Where a browser takes notifications, and what they are sealed for. */
export interface PushAddress {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

/** A request the computer refused, in its own words. */
export class RemoteError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type Credential =
  | { readonly kind: "pair"; readonly hostId: string; readonly id: string; readonly key: CryptoKey }
  | { readonly kind: "device"; readonly host: SavedHost };

interface Pending {
  readonly resolve: (data: unknown) => void;
  readonly reject: (error: Error) => void;
}

const VERSION = 1;
/** Before this comes a chat's newest history. */
const NEWEST = 4_294_967_295;
const PING_MS = 25_000;
const PONG_MS = 10_000;
/** After the page was away: how long the relay has to answer before the session is replaced. */
const PROBE_MS = 3_000;
/** Most requests; starting a chat or handing it over waits on an agent and gets longer. */
const REQUEST_MS = 15_000;
/**
 * A message, a stop or an answer acts on the computer: giving up early invites sending it twice,
 * so these wait as long as they always did.
 */
const ACT_MS = 30_000;
const SLOW_REQUEST_MS = 45_000;
/** How long the relay may say nothing before the page says that it cannot reach the computer. */
const SILENCE_MS = 8_000;

/**
 * A look as the computer sent it: light, dark, or as the system is. A theme beside it is one of an
 * older Ghost's, and is passed over: there are only the two looks since 0.31.
 */
export function lookOf(value: unknown): Look | null {
  if (value === null || typeof value !== "object") return null;
  const { appearance } = value as { appearance?: unknown };
  if (appearance !== "system" && appearance !== "light" && appearance !== "dark") return null;
  return { appearance };
}

/** What the computer said about notifications. An older one says nothing, and offers none. */
function offerOf(value: unknown): PushOffer | null {
  if (value === null || typeof value !== "object") return null;
  const { key, on } = value as { key?: unknown; on?: unknown };
  // An uncompressed point of the curve P-256, as a browser takes it.
  if (typeof key !== "string" || !decode(key, 65)) return null;
  return { key, on: on === true };
}

/** This browser in a few words, as the computer's Settings will list it. */
export function deviceName(agent: string): string {
  const platform = /iPhone/.test(agent)
    ? "iPhone"
    : /iPad/.test(agent)
      ? "iPad"
      : /Android/.test(agent)
        ? "Android"
        : /Mac OS X|Macintosh/.test(agent)
          ? "Mac"
          : /Windows/.test(agent)
            ? "Windows PC"
            : /Linux/.test(agent)
              ? "Linux"
              : "Browser";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox|FxiOS/.test(agent)
      ? "Firefox"
      : /Chrome|CriOS/.test(agent)
        ? "Chrome"
        : /Safari/.test(agent)
          ? "Safari"
          : null;
  return browser ? `${platform} (${browser})` : platform;
}

/** A pairing link's fragment: the computer's id, the link's id and its key. */
export function parsePairing(
  fragment: string,
): { hostId: string; id: string; key: Uint8Array<ArrayBuffer> } | null {
  const [hostId, id, key, ...rest] = fragment.replace(/^#/, "").split(".");
  if (!hostId || !id || !key || rest.length > 0) return null;
  const bytes = decode(key, 32);
  if (!decode(hostId, 16) || !decode(id, 8) || !bytes) return null;
  return { hostId, id, key: bytes };
}

/** Draws on the next frame while the page is shown, and soon after while it is hidden. */
function nextPaint(work: () => void): () => void {
  if (typeof document !== "undefined" && document.visibilityState === "visible") {
    const frame = requestAnimationFrame(work);
    return () => cancelAnimationFrame(frame);
  }
  const timer = setTimeout(work, 120);
  return () => clearTimeout(timer);
}

export class RemoteClient {
  #state: State = {
    phase: { name: "connecting" },
    hosts: [],
    host: null,
    overview: null,
    opening: null,
    chat: null,
    features: [],
    look: null,
  };
  readonly #listeners = new Set<() => void>();
  readonly #origin: string;
  #credential: Credential | null = null;
  #socket: WebSocket | null = null;
  #channel: Channel | null = null;
  #nonce: Uint8Array<ArrayBuffer> | null = null;
  #ready = false;
  #selection = 0;
  #navigation = 0;
  #refreshing = 0;
  #handshake: ReturnType<typeof setTimeout> | null = null;
  /** Incoming messages are opened one after another, in the order they arrived. */
  #inbox: Promise<void> = Promise.resolve();
  /** Outgoing messages are sealed one after another, so their numbers match their order. */
  #outbox: Promise<void> = Promise.resolve();
  readonly #pending = new Map<number, Pending>();
  #nextId = 1;
  #retries = 0;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #pong: ReturnType<typeof setTimeout> | null = null;
  #silence: ReturnType<typeof setTimeout> | null = null;
  /** How many connections in a row ended without a word from the relay. */
  #unheard = 0;
  #stopped = false;
  /** The open chat's every entry, oldest first: an earlier page rebuilds the transcript. */
  #entries: Entry[] = [];
  /** Where in `#entries` a tool at work says what it has so far (`keepLive`). */
  readonly #running = new Map<string, number>();
  #cut: string | null = null;
  #before: number | null = null;
  #expected = 0;
  /** Live frames that arrived while the chat's history was still on its way. */
  #early: EventBatch[] = [];
  #refetch: ReturnType<typeof setTimeout> | null = null;
  /** The open being asked for, so a second tap waits on the same one. */
  #opening: { readonly chatId: string; readonly done: Promise<void> } | null = null;
  /** Live entries folded into `#entries` and not drawn yet, and the session state they bring. */
  #fresh: { readonly chatId: string; entries: Entry[]; snapshot: ChatSnapshot } | null = null;
  #paint: (() => void) | null = null;
  /** The computer this page was with when a pairing link took over, to go back to if it fails. */
  #back: string | null = null;
  /** What a computer lists this device as, when somebody chose a name; else the browser's. */
  #name: string | null = null;
  #unwatch: (() => void) | null = null;
  readonly #onForgotten = new Set<(hostId: string, told: boolean) => void>();

  /** `origin` is the relay's WebSocket origin, the page's own unless a test says otherwise. */
  constructor(origin: string) {
    this.#origin = origin;
  }

  readonly getState = (): State => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<State>) {
    this.#state = { ...this.#state, ...patch };
    // The next opening begins with the first of them, and in its look.
    if (patch.hosts) keepLook(lookOf(patch.hosts[0]?.look));
    for (const listener of this.#listeners) listener();
  }

  /**
   * Loads what is paired and connects: with the pairing link in `fragment` when there is one, else
   * to the computer whose notification was pressed and to its chat, else to the one paired most
   * recently.
   */
  async start(
    fragment: string,
    shortcut?: { computer: string; chat: string } | null,
  ): Promise<void> {
    this.#watch();
    if (fragment.replace(/^#/, "") !== "") return this.pair(fragment);
    const selection = ++this.#selection;
    const [hosts, notified] = await Promise.all([loadHosts(), pressed()]);
    const next =
      shortcut && hosts.some((entry) => entry.hostId === shortcut.computer) ? shortcut : notified;
    if (selection !== this.#selection || this.#stopped) return;
    const first = hosts.find((entry) => entry.hostId === next?.computer) ?? hosts[0];
    this.#set({ hosts, look: lookOf(first?.look) });
    if (!first) {
      this.#set({ phase: { name: "empty" } });
      return;
    }
    this.use(first.hostId);
    if (next) this.show(next.computer, next.chat);
  }

  /** Shows what a pressed notification was about: its computer, and its chat when it had one. */
  show(hostId: string, chatId?: string) {
    if (this.#state.host?.id !== hostId) this.use(hostId);
    // One that is not paired any more has nothing to show.
    if (!chatId || this.#state.host?.id !== hostId) return;
    if (this.#state.chat?.id !== chatId && this.#state.opening !== chatId)
      void this.#reopen(chatId);
  }

  /**
   * Pairs with the computer a link names, whatever this page is doing: a session with another
   * computer ends, and every computer paired before stays paired. If the link does not work, the
   * page offers the way back to the computer it was with. `name` is what the computer is to list
   * this device as.
   */
  async pair(fragment: string, name?: string): Promise<void> {
    this.#watch();
    this.#name = name ?? null;
    const current = this.#credential;
    const back =
      current?.kind === "device"
        ? current.host.hostId
        : this.#state.phase.name === "ended"
          ? (this.#state.phase.back ?? null)
          : this.#back;
    const selection = ++this.#selection;
    this.#close();
    const hosts = await loadHosts();
    if (selection !== this.#selection) return;
    const pairing = parsePairing(fragment);
    this.#forgetChat();
    this.#set({
      hosts,
      host: null,
      deviceId: undefined,
      held: null,
      closed: null,
      phase: { name: "connecting" },
      overview: null,
      chat: null,
      opening: null,
      features: [],
      push: null,
      unreachable: false,
      look: lookOf(hosts.find((entry) => entry.hostId === pairing?.hostId)?.look),
    });
    this.#back = back;
    // The session with the computer this page was with ends here, whatever the link turns out to be.
    this.#credential = null;
    if (!pairing) {
      this.#end("incomplete", "This pairing link is not complete.");
      return;
    }
    const key = await importSecret(pairing.key);
    pairing.key.fill(0);
    if (selection !== this.#selection) return;
    this.#credential = {
      kind: "pair",
      hostId: pairing.hostId,
      id: pairing.id,
      key,
    };
    this.#stopped = false;
    this.#retries = 0;
    this.#connect();
  }

  /** Switches to another paired computer. */
  use(hostId: string) {
    const host = this.#state.hosts.find((entry) => entry.hostId === hostId);
    if (!host) return;
    this.#selection++;
    this.#close();
    this.#retries = 0;
    this.#watch();
    this.#back = null;
    this.#credential = { kind: "device", host };
    this.#forgetChat();
    this.#set({
      host: { id: host.hostId, name: host.hostName },
      deviceId: host.deviceId,
      overview: null,
      chat: null,
      opening: null,
      look: lookOf(host.look),
      features: [],
      push: null,
      unreachable: false,
      closed: null,
      held: null,
      phase: { name: "connecting" },
    });
    this.#connect();
  }

  stop() {
    this.#selection++;
    this.#stopped = true;
    this.#unwatch?.();
    this.#unwatch = null;
    this.#close();
  }

  /** Follows pairings saved or deleted by this browser's other remote pages. */
  #watch() {
    this.#unwatch ??= onHostsChanged(() => void this.#hostsChanged());
  }

  /**
   * Another page of this browser paired or forgot a computer. The list follows, and a session whose
   * computer was paired again there moves to the new key: the old one is about to stop working.
   */
  async #hostsChanged() {
    const selection = this.#selection;
    const hosts = await loadHosts();
    if (selection !== this.#selection || this.#stopped) return;
    this.#set({ hosts });
    const credential = this.#credential;
    if (credential?.kind !== "device") return;
    const saved = hosts.find((entry) => entry.hostId === credential.host.hostId);
    if (!saved) this.#afterRemoval(hosts);
    else if (saved.deviceId !== credential.host.deviceId) this.use(saved.hostId);
  }

  /**
   * The page came back to the front, or the network came back: a socket that says it is open
   * may be dead, so the relay is asked for a quick answer, and a new session starts at once when
   * it gives none.
   */
  wake() {
    if (this.#stopped || !this.#credential) return;
    const socket = this.#socket;
    if (!socket || socket.readyState > WebSocket.OPEN) {
      this.#retries = 0;
      this.#connect();
      return;
    }
    this.#probe(socket);
  }

  /** Asks the relay to answer within a moment; a new session starts when it does not. */
  #probe(socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (this.#pong !== null) clearTimeout(this.#pong);
    this.#pong = setTimeout(() => {
      if (socket !== this.#socket) return;
      this.#retries = 0;
      this.#connect();
    }, PROBE_MS);
    try {
      socket.send("ping");
    } catch {
      this.#retries = 0;
      this.#connect();
    }
  }

  #close() {
    if (this.#retry !== null) clearTimeout(this.#retry);
    if (this.#ping !== null) clearInterval(this.#ping);
    if (this.#pong !== null) clearTimeout(this.#pong);
    if (this.#silence !== null) clearTimeout(this.#silence);
    this.#retry = this.#ping = this.#pong = this.#silence = null;
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close();
      } catch {
        // Already closing.
      }
    }
    this.#sessionOver("The connection closed.");
  }

  /** The sealed session is gone; whatever waited on it fails. */
  #sessionOver(reason: string) {
    if (this.#handshake !== null) clearTimeout(this.#handshake);
    this.#handshake = null;
    if (this.#refetch !== null) clearTimeout(this.#refetch);
    this.#refetch = null;
    this.#refreshing++;
    this.#opening = null;
    this.#early = [];
    this.#channel = null;
    this.#nonce = null;
    this.#ready = false;
    for (const pending of this.#pending.values()) pending.reject(new Error(reason));
    this.#pending.clear();
  }

  #expectHello(socket: WebSocket) {
    if (this.#handshake !== null) clearTimeout(this.#handshake);
    this.#handshake = setTimeout(() => {
      if (this.#socket === socket && !this.#ready) socket.close();
    }, REQUEST_MS);
  }

  #connect() {
    const credential = this.#credential;
    if (!credential || this.#stopped) return;
    this.#close();
    if (this.#state.phase.name !== "away") this.#set({ phase: { name: "connecting" } });
    const hostId = credential.kind === "pair" ? credential.hostId : credential.host.hostId;
    if (navigator.onLine === false) this.#set({ unreachable: true });
    const socket = new WebSocket(`${this.#origin}/api/remote/v1/client/${hostId}`);
    this.#socket = socket;
    this.#expectHello(socket);
    this.#silence = setTimeout(() => this.#set({ unreachable: true }), SILENCE_MS);
    let heard = false;
    socket.onmessage = (event) => {
      if (typeof event.data !== "string" || socket !== this.#socket) return;
      heard = true;
      this.#heard();
      const text = event.data;
      this.#inbox = this.#inbox.then(() => this.#received(socket, text)).catch(() => {});
    };
    socket.onclose = () => {
      if (socket !== this.#socket) return;
      this.#socket = null;
      this.#sessionOver("The connection closed.");
      if (this.#state.phase.name === "ended" || this.#stopped) return;
      if (this.#state.phase.name === "ready") this.#set({ phase: { name: "connecting" } });
      // Once can be a network that changed under it; twice in a row nobody is there.
      if (!heard && ++this.#unheard > 1) this.#set({ unreachable: true });
      // At once, then 1, 2, 4, 8, then every 15 seconds.
      const wait =
        this.#retries === 0 ? 0 : Math.min(15_000, 1000 * 2 ** Math.min(this.#retries - 1, 4));
      this.#retries += 1;
      this.#retry = setTimeout(() => this.#connect(), wait);
    };
    this.#ping = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send("ping");
      this.#pong ??= setTimeout(() => socket.close(), PONG_MS);
    }, PING_MS);
  }

  /** The relay said something: it is there, whatever it said. */
  #heard() {
    this.#unheard = 0;
    if (this.#silence !== null) clearTimeout(this.#silence);
    this.#silence = null;
    if (this.#state.unreachable) this.#set({ unreachable: false });
  }

  async #received(socket: WebSocket, text: string) {
    if (socket !== this.#socket) return;
    if (text === "pong") {
      if (this.#pong !== null) clearTimeout(this.#pong);
      this.#pong = null;
      return;
    }
    if (text === "h0") {
      this.#sessionOver("The computer went away.");
      this.#set({ phase: { name: "away" } });
      return;
    }
    if (text === "h1") return this.#hello(socket);
    // Why the relay is about to end this socket, when it says.
    if (text === "nsigned_out" || text === "npaused") {
      this.#set({
        held: text === "nsigned_out" ? "signed_out" : "paused",
        phase: { name: "away" },
      });
      return;
    }
    // The relay ended this socket; the close that follows connects again.
    if (text === "x") return;
    if (!text.startsWith("m")) return;
    const kind = text[1];
    const body = text.slice(2);
    try {
      if (kind === "R") return this.#refused(body);
      if (kind === "W") return await this.#welcome(socket, body);
      if (kind === "E" && this.#channel) {
        const channel = this.#channel;
        const plain = await channel.open(body);
        if (channel === this.#channel && socket === this.#socket) await this.#opened(plain);
      }
    } catch {
      // A message this session cannot open ends it; a new one starts on reconnect.
      socket.close();
    }
  }

  #hello(socket: WebSocket) {
    const credential = this.#credential;
    if (!credential) return;
    this.#sessionOver("The session started again.");
    this.#expectHello(socket);
    this.#nonce = randomBytes(16);
    const id = credential.kind === "pair" ? credential.id : credential.host.deviceId;
    socket.send(
      `mH${JSON.stringify({ v: VERSION, kind: credential.kind, id, nonce: encode(this.#nonce) })}`,
    );
    this.#set({ phase: { name: "connecting" }, features: [] });
  }

  /**
   * The computer's answer to this side's hello. Exactly one is accepted per hello: a second one,
   * replayed by whoever carries the messages, would derive the same keys again and start their
   * message numbers over, which must never happen. So the nonce is spent the moment it is used,
   * and a welcome with no hello waiting for it ends the session.
   */
  async #welcome(socket: WebSocket, body: string) {
    const credential = this.#credential;
    const nonce = this.#nonce;
    this.#nonce = null;
    const welcome = JSON.parse(body) as { v?: unknown; nonce?: unknown };
    const hostNonce = typeof welcome.nonce === "string" ? decode(welcome.nonce, 16) : null;
    if (!credential || !nonce || this.#channel || welcome.v !== VERSION || !hostNonce)
      throw new Error("unexpected welcome");
    const [key, id] =
      credential.kind === "pair"
        ? [credential.key, credential.id]
        : [credential.host.key, credential.host.deviceId];
    const channel = await Channel.create(
      "client",
      key,
      nonce,
      hostNonce,
      `${credential.kind}|${id}`,
    );
    if (socket === this.#socket && credential === this.#credential) this.#channel = channel;
  }

  #refused(body: string) {
    const reason = (JSON.parse(body) as { reason?: unknown }).reason;
    const credential = this.#credential;
    if (reason === "busy") return;
    if (reason === "version") {
      this.#end("version", "This page and the Ghost on that computer do not match. Update Ghost.");
      return;
    }
    if (credential?.kind === "device" && reason === "elsewhere") {
      // A pairing reaches the workspace it was made in. The key is still good there.
      const host = credential.host;
      this.#end(
        "elsewhere",
        `${host.hostName} has another workspace open. This browser is paired with a different one: open that workspace in Ghost, or pair this browser again from the one that is open.`,
        host.hostId,
      );
      return;
    }
    if (credential?.kind === "device") {
      // Nothing proves who sent a refusal, so it deletes nothing: the key stays until the person
      // decides. If the device was removed on the computer, forgetting it here tidies up.
      void this.#refusedDevice(credential.host);
    } else {
      this.#end(
        "spent",
        "This pairing link was already used or has expired. Create a new one in Ghost: Settings, Remote access, Pair a device.",
      );
    }
  }

  /**
   * The computer turned this browser's key away. When another page of this browser paired the
   * computer again meanwhile, the new key is in storage: the session moves to it. Otherwise the
   * person decides what happens to the key.
   */
  async #refusedDevice(host: SavedHost) {
    const selection = this.#selection;
    const hosts = await loadHosts();
    if (selection !== this.#selection) return;
    const saved = hosts.find((entry) => entry.hostId === host.hostId);
    if (saved && saved.deviceId !== host.deviceId) {
      this.#set({ hosts });
      this.use(saved.hostId);
      return;
    }
    this.#end(
      "removed",
      `${host.hostName} no longer accepts this browser. If you removed it in Ghost's Settings, pair again from there.`,
      host.hostId,
    );
  }

  /**
   * Ends this pairing with `reason`, and `why` in a word. After a pairing link that did not work, the page offers the
   * computer it was with before, when there was one.
   */
  #end(why: Why, reason: string, refused?: string) {
    this.#selection++;
    const back =
      this.#credential?.kind !== "device" && this.#back && this.#back !== refused
        ? this.#back
        : null;
    this.#credential = null;
    this.#back = null;
    this.#forgetChat();
    this.#set({
      phase: {
        name: "ended",
        reason,
        why,
        ...(refused ? { refused } : {}),
        ...(back ? { back } : {}),
      },
      host: null,
      overview: null,
      chat: null,
      opening: null,
    });
    this.#close();
  }

  /** One opened message: a reply to a request, or something the computer says by itself. */
  async #opened(text: string) {
    const message = JSON.parse(text) as Record<string, unknown>;
    // A session's first sealed message is the computer's "ready", once; nothing else comes first.
    if ((message.ev === "ready") === this.#ready) throw new Error("out of place");
    if (typeof message.re === "number") {
      const pending = this.#pending.get(message.re);
      this.#pending.delete(message.re);
      if (!pending) return;
      if (message.ok === true) pending.resolve(message.data);
      else {
        const error = (message.error ?? {}) as { code?: unknown; message?: unknown };
        pending.reject(
          new RemoteError(
            typeof error.code === "string" ? error.code : "failed",
            typeof error.message === "string" ? error.message : "The computer refused.",
          ),
        );
      }
      return;
    }
    switch (message.ev) {
      case "ready": {
        // Opening this proved the computer holds the key. Now this side proves the same.
        this.#ready = true;
        if (this.#handshake !== null) clearTimeout(this.#handshake);
        this.#handshake = null;
        const channel = this.#channel;
        const look = lookOf(message.look);
        const features = Array.isArray(message.features)
          ? message.features.filter((name): name is string => typeof name === "string")
          : [];
        this.#set({
          features,
          push: features.includes("web_push_v1") ? offerOf(message.web_push) : null,
          ...(look ? { look } : {}),
        });
        void this.#begin(String(message.host_name ?? ""), look).catch((error: unknown) => {
          if (this.#channel !== channel) return;
          // The computer refused to pair, in its own words (its devices are full, the link
          // closed): that is the end of this link, and reconnecting would only spend it again.
          if (error instanceof RemoteError && this.#credential?.kind === "pair") {
            const { code } = error;
            const why = code === "expired" ? "spent" : code === "refused" ? "refused" : "other";
            this.#end(why, error.message);
            return;
          }
          this.#socket?.close();
        });
        break;
      }
      case "chat":
        this.#status(message.update as ChatStatusUpdate);
        break;
      case "frame":
        this.#frame(message.batch as EventBatch);
        break;
      case "lost": {
        const open = this.#state.chat;
        if (open && open.id === message.chat_id) void this.#reopen(open.id);
        break;
      }
      case "looking":
        // Whoever sees the chat needs no notification of it: the computer asks before it sends one.
        if (
          document.visibilityState === "visible" &&
          this.#state.chat?.id === message.chat_id &&
          typeof message.ask === "number"
        )
          void this.#request({ op: "looking", chat_id: message.chat_id, ask: message.ask }).catch(
            () => {},
          );
        break;
      case "reset":
        this.#forgetChat();
        this.#set({ chat: null, opening: null });
        void this.refresh().catch(() => {});
        break;
    }
  }

  /** The session is up: pair if this was a pairing link, then show the computer's chats. */
  async #begin(hostName: string, look: Look | null) {
    const credential = this.#credential;
    const channel = this.#channel;
    const selection = this.#selection;
    if (!credential) return;
    this.#retries = 0;
    let host: SavedHost;
    if (credential.kind === "pair") {
      const paired = (await this.#request({
        op: "pair",
        name: this.#name ?? deviceName(navigator.userAgent),
      })) as { device_id: string; device_key: string };
      const raw = decode(paired.device_key, 32);
      if (!raw) throw new Error("unexpected device key");
      host = {
        hostId: credential.hostId,
        hostName,
        deviceId: paired.device_id,
        key: await importSecret(raw),
        pairedAt: Date.now(),
        ...(look ? { look } : {}),
      };
      raw.fill(0);
      // Paired with this computer before: the new device replaces the old one, here and there.
      const replaced = this.#state.hosts.find((entry) => entry.hostId === credential.hostId);
      await saveHost(host);
      if (selection !== this.#selection || this.#stopped) return;
      // The session carries on as the device; the next connection uses its own key.
      this.#credential = { kind: "device", host };
      this.#back = null;
      const added = host;
      this.#set({
        hosts: [added, ...this.#state.hosts.filter((entry) => entry.hostId !== added.hostId)],
      });
      if (replaced && replaced.deviceId !== added.deviceId)
        void forgetDevice(this.#origin, replaced).catch(() => {});
    } else {
      // The computer was renamed, or changed its look: the saved record follows.
      const renamed = hostName && credential.host.hostName !== hostName;
      const restyled = look && credential.host.look?.appearance !== look.appearance;
      host = {
        ...credential.host,
        ...(renamed ? { hostName } : {}),
        ...(restyled ? { look } : {}),
      };
      if (renamed || restyled) {
        this.#credential = { kind: "device", host };
        void saveHost(host);
        const changed = host;
        this.#set({
          hosts: this.#state.hosts.map((entry) =>
            entry.hostId === changed.hostId ? changed : entry,
          ),
        });
      }
    }
    if (channel !== this.#channel) return;
    this.#set({
      phase: { name: "ready" },
      opening: this.#state.opening ?? this.#state.chat?.id ?? null,
      held: null,
      deviceId: host.deviceId,
      host: { id: host.hostId, name: host.hostName },
    });
    const navigation = this.#navigation;
    await this.refresh();
    if (channel !== this.#channel || navigation !== this.#navigation) return;
    // The chat that was open, or tapped while this session started, opens again.
    const following = this.#state.opening ?? this.#state.chat?.id;
    if (following) await this.#reopen(following);
  }

  /**
   * Opens a chat again after the session changed. A failure leaves it for the list, which says
   * why when the computer did: a chat that closes by itself with no word looks like a fault.
   */
  async #reopen(chatId: string) {
    const channel = this.#channel;
    try {
      await this.open(chatId);
    } catch (error) {
      if (channel !== this.#channel) return;
      if (this.#state.opening === chatId || this.#state.chat?.id === chatId) {
        this.#forgetChat();
        this.#set({ chat: null, opening: null });
      }
      if (this.#state.chat === null)
        this.#set({
          closed:
            error instanceof RemoteError && error.code === "busy"
              ? "This chat was opened on another device. Open it again to bring it back here."
              : error instanceof Error
                ? error.message
                : "This chat couldn’t open. Try again.",
        });
    }
  }

  #request(body: Record<string, unknown>, timeout = REQUEST_MS): Promise<unknown> {
    const channel = this.#channel;
    const socket = this.#socket;
    if (!channel || !socket || !this.#ready || socket.readyState !== WebSocket.OPEN)
      return Promise.reject(new Error("The computer is not reachable right now."));
    const id = this.#nextId;
    this.#nextId += 1;
    const json = JSON.stringify({ id, ...body });
    if (new TextEncoder().encode(json).byteLength > 70 * 1024)
      return Promise.reject(new RemoteError("too_large", "Shorten the message and try again."));
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("The computer did not answer in time."));
        // An answer that never came may mean a dead socket: check it, and start over if so.
        if (socket === this.#socket) this.#probe(socket);
      }, timeout);
      this.#pending.set(id, {
        resolve: (data) => {
          clearTimeout(timer);
          resolve(data);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#outbox = this.#outbox
        .then(async () => {
          // A session that changed while this waited its turn cannot carry it.
          if (channel !== this.#channel || !this.#pending.has(id)) return;
          const encrypted = await channel.seal(json);
          if (channel !== this.#channel) return;
          if (!this.#pending.has(id)) {
            // An expired request consumed a sequence number. Start a clean channel.
            socket.close();
            return;
          }
          socket.send(`mE${encrypted}`);
        })
        .catch((error: unknown) => {
          this.#pending.get(id)?.reject(error instanceof Error ? error : new Error("Not sent."));
          this.#pending.delete(id);
        });
    });
  }

  /** Reads the computer's projects, chats and agents again. */
  async refresh(): Promise<void> {
    const generation = ++this.#refreshing;
    const overview = (await this.#request({ op: "overview" })) as Overview;
    if (generation !== this.#refreshing) return;
    this.#set({
      overview,
      host: this.#state.host ? { ...this.#state.host, name: overview.host_name } : null,
    });
  }

  #status(update: ChatStatusUpdate) {
    const overview = this.#state.overview;
    if (!overview) return;
    const known = overview.chats.some((entry) => entry.chat.id === update.chat_id);
    if (!known) {
      // A chat made elsewhere: one read brings it, however many updates announce it.
      this.#refetch ??= setTimeout(() => {
        this.#refetch = null;
        void this.refresh().catch(() => {});
      }, 400);
      return;
    }
    const merge = <T extends { id: string; updated_at: number }>(chat: T): T =>
      chat.id === update.chat_id && chat.updated_at <= update.updated_at
        ? {
            ...chat,
            status: update.status,
            needs_attention: update.needs_attention,
            title: update.title ?? (chat as { title?: string | null }).title ?? null,
            updated_at: update.updated_at,
          }
        : chat;
    const chats = overview.chats
      .map((entry) => ({ ...entry, chat: merge(entry.chat) }))
      .sort((a, b) => b.chat.updated_at - a.chat.updated_at);
    this.#paintNow();
    const open = this.#state.chat;
    this.#set({
      overview: { ...overview, chats },
      chat:
        open && open.id === update.chat_id
          ? { ...open, snapshot: { ...open.snapshot, chat: merge(open.snapshot.chat) } }
          : open,
    });
  }

  /**
   * Follows a chat: its newest history, then its live events. Tapped while the session is still
   * starting, it opens as soon as the session is up. A second tap on the same chat waits on the
   * first; one overtaken by a later tap ends quietly.
   */
  open(chatId: string): Promise<void> {
    if (this.#opening?.chatId === chatId) return this.#opening.done;
    this.#early = [];
    if (this.#state.chat?.id !== chatId) this.#forgetChat();
    const navigation = ++this.#navigation;
    this.#set({
      opening: chatId,
      chat: this.#state.chat?.id === chatId ? this.#state.chat : null,
      closed: null,
    });
    if (!this.#ready) {
      // `#begin` opens it once the computer answers.
      this.#opening = null;
      return Promise.resolve();
    }
    const done = this.#attach(chatId, navigation).finally(() => {
      if (this.#opening?.done === done) this.#opening = null;
    });
    this.#opening = { chatId, done };
    return done;
  }

  async #attach(chatId: string, navigation: number): Promise<void> {
    const channel = this.#channel;
    let attach: ChatAttach;
    try {
      attach = (await this.#request({ op: "open", chat_id: chatId })) as ChatAttach;
    } catch (error) {
      // Overtaken by another chat, or by going back: nothing to say.
      if (
        this.#state.opening !== chatId ||
        navigation !== this.#navigation ||
        channel !== this.#channel
      )
        return;
      if (error instanceof RemoteError && error.code === "superseded") return;
      // The session ended while it waited: it opens again with the next one.
      if (!this.#ready) return;
      this.#set({ opening: null });
      throw error;
    }
    if (
      this.#state.opening !== chatId ||
      navigation !== this.#navigation ||
      channel !== this.#channel
    )
      return;
    this.#entries = compactToolUpdates(entriesOf(attach.history));
    this.#running.clear();
    this.#cut = attach.history.cut_turn_id;
    this.#before = attach.history.has_more ? attach.history.before_seq : null;
    this.#expected = attach.next_seq;
    this.#fresh = null;
    const transcript = withTasks(
      applyEntries(emptyTranscript(this.#cut), this.#entries),
      attach.snapshot.tasks ?? [],
    );
    this.#set({
      opening: null,
      chat: {
        id: chatId,
        snapshot: attach.snapshot,
        transcript,
        hasMore: this.#before !== null,
        loadingEarlier: false,
      },
    });
    const early = this.#early;
    this.#early = [];
    for (const batch of early) this.#frame(batch);
  }

  /** Stops following and returns to the list. */
  close() {
    this.#forgetChat();
    this.#opening = null;
    this.#set({ chat: null, opening: null });
    if (this.#ready) void this.#request({ op: "close" }).catch(() => {});
  }

  /** Drops what was kept of the open chat. */
  #forgetChat() {
    this.#navigation++;
    this.#opening = null;
    this.#paint?.();
    this.#paint = null;
    this.#fresh = null;
    this.#entries = [];
    this.#running.clear();
    this.#early = [];
  }

  #frame(batch: EventBatch) {
    if (this.#state.opening === batch.chat_id) {
      this.#early.push(batch);
      return;
    }
    const chat = this.#state.chat;
    if (!chat || chat.id !== batch.chat_id) return;
    if (batch.seq_start > this.#expected) {
      // Events were missed: the chat is read again from the computer.
      void this.#reopen(chat.id);
      return;
    }
    const fresh: EventEntry[] = [];
    let snapshot = this.#fresh?.snapshot ?? chat.snapshot;
    batch.events.forEach((event, index) => {
      const seq = batch.seq_start + index;
      if (seq < this.#expected) return;
      if (event.type === "session_updated") {
        snapshot = {
          ...snapshot,
          session: event,
          chat: { ...snapshot.chat, status: event.status },
        };
      }
      snapshot = updateQueue(snapshot, event);
      fresh.push({ seq, turnId: null, event });
    });
    this.#expected = Math.max(this.#expected, batch.seq_start + batch.events.length);
    if (fresh.length === 0) return;
    keepLive(this.#entries, this.#running, fresh);
    // Folded now, drawn on the next frame with whatever else arrived before it.
    if (this.#fresh && this.#fresh.chatId === chat.id) {
      this.#fresh.entries.push(...fresh);
      this.#fresh.snapshot = snapshot;
    } else {
      this.#fresh = { chatId: chat.id, entries: fresh, snapshot };
    }
    this.#paint ??= nextPaint(() => {
      this.#paint = null;
      this.#paintNow();
    });
  }

  /** Draws the live entries not drawn yet. */
  #paintNow() {
    const fresh = this.#fresh;
    this.#fresh = null;
    this.#paint?.();
    this.#paint = null;
    const chat = this.#state.chat;
    if (!fresh || !chat || chat.id !== fresh.chatId) return;
    this.#set({
      chat: {
        ...chat,
        snapshot: {
          ...fresh.snapshot,
          // A status update may have arrived since: the chat's summary keeps the newer one.
          chat: { ...chat.snapshot.chat, status: fresh.snapshot.chat.status },
        },
        transcript: applyEntries(chat.transcript, fresh.entries),
      },
    });
  }

  /** A chat's newest history without opening it: for what the chat waits on (bridge.ts). */
  async newest(chatId: string): Promise<Transcript> {
    const page = (await this.#request({
      op: "history",
      chat_id: chatId,
      before_seq: NEWEST,
    })) as HistoryPage;
    return applyEntries(emptyTranscript(page.cut_turn_id), compactToolUpdates(entriesOf(page)));
  }

  /** Reads the page of history before what is shown. */
  async loadEarlier(): Promise<void> {
    const navigation = this.#navigation;
    const chat = this.#state.chat;
    if (!chat || this.#before === null || chat.loadingEarlier) return;
    this.#set({ chat: { ...chat, loadingEarlier: true } });
    try {
      const page = (await this.#request({
        op: "history",
        chat_id: chat.id,
        before_seq: this.#before,
      })) as HistoryPage;
      this.#paintNow();
      const current = this.#state.chat;
      if (navigation !== this.#navigation || !current || current.id !== chat.id) return;
      this.#entries = compactToolUpdates([...entriesOf(page), ...this.#entries]);
      this.#running.clear();
      this.#cut = page.cut_turn_id;
      this.#before = page.has_more ? page.before_seq : null;
      this.#set({
        chat: {
          ...current,
          transcript: withTasks(
            applyEntries(emptyTranscript(this.#cut), this.#entries),
            current.snapshot.tasks ?? [],
          ),
          hasMore: this.#before !== null,
          loadingEarlier: false,
        },
      });
    } catch (error) {
      const current = this.#state.chat;
      if (navigation !== this.#navigation) return;
      if (current?.id === chat.id) this.#set({ chat: { ...current, loadingEarlier: false } });
      throw error;
    }
  }

  async #post<T>(
    body: Record<string, unknown>,
    draft: DraftValue,
    progress: (bytes: number) => void,
  ): Promise<T> {
    const channel = this.#channel;
    const features = this.#state.features;
    if (draft.files.length && !features.includes("chat_images_v1"))
      throw new RemoteError("not_offered", "Update Ghost on the computer to send images.");
    if (new TextEncoder().encode(draft.text).length > 64 * 1024)
      throw new RemoteError("too_large", "Shorten the message to 64 KB or less.");
    const request = async (message: Record<string, unknown>, timeout = ACT_MS) => {
      if (channel !== this.#channel) throw new Error("The connection changed. Try again.");
      return this.#request(message, timeout);
    };
    return withPhotos(
      draft.files,
      request,
      async (ids) => {
        try {
          return (await request(
            {
              ...body,
              text: draft.text,
              ...(ids.length ? { attachments: ids } : {}),
              ...(features.includes("message_ids_v1") ? { message_id: draft.messageId } : {}),
            },
            body.op === "create" ? SLOW_REQUEST_MS : ACT_MS,
          )) as T;
        } catch (error) {
          if (error instanceof RemoteError) throw error;
          throw new Error("Delivery wasn’t confirmed. Check the chat before sending again.");
        }
      },
      progress,
    );
  }

  send(chatId: string, draft: DraftValue, progress: (bytes: number) => void): Promise<PromptAck> {
    return this.#post({ op: "send", chat_id: chatId }, draft, progress);
  }

  async image(chatId: string, source: PreviewSource, full: boolean): Promise<Preview> {
    this.#require("chat_images_v1", chatId);
    if (!["stored", "message", "attachment"].includes(source.type))
      throw new Error("Choose an image saved in this chat.");
    return this.#request({ op: "image", chat_id: chatId, source, full }) as Promise<Preview>;
  }

  async messageImages(chatId: string, context: ChatImageContext): Promise<MessageAttachments> {
    this.#require("chat_images_v1", chatId);
    const info = (await this.#request({
      op: "message_images",
      chat_id: chatId,
      context,
    })) as MessageAttachments;
    if (
      !Number.isInteger(info.count) ||
      info.count < 0 ||
      info.count > 8 ||
      (info.typed_units != null &&
        (!Number.isSafeInteger(info.typed_units) || info.typed_units < 0)) ||
      (info.files != null &&
        (!Array.isArray(info.files) ||
          info.files.length > 8 ||
          info.files.some(
            (file) =>
              typeof file.name !== "string" ||
              file.name.length > 255 ||
              !Number.isSafeInteger(file.bytes) ||
              file.bytes < 0 ||
              !Number.isSafeInteger(file.text_units) ||
              file.text_units < 0,
          )))
    )
      throw new Error("The computer returned invalid attachment details.");
    return info;
  }

  #require(feature: string, chatId: string) {
    if (!this.#ready || !this.#state.features.includes(feature) || this.#state.chat?.id !== chatId)
      throw new Error("Reconnect to this chat and try again.");
  }

  async accounts(chatId: string): Promise<Accounts> {
    this.#require("chat_accounts_v1", chatId);
    return this.#request({ op: "chat_accounts", chat_id: chatId }) as Promise<Accounts>;
  }

  async switchAccount(chatId: string, accountId: string): Promise<void> {
    this.#require("chat_accounts_v1", chatId);
    await this.#request(
      { op: "switch_account", chat_id: chatId, account_id: accountId },
      SLOW_REQUEST_MS,
    );
  }

  async interrupt(chatId: string): Promise<void> {
    await this.#request({ op: "interrupt", chat_id: chatId }, ACT_MS);
  }

  /** Answers a permission request; no option declines it. */
  async permission(chatId: string, requestId: string, optionId: string | null): Promise<void> {
    await this.#request(
      { op: "permission", chat_id: chatId, request_id: requestId, option_id: optionId },
      ACT_MS,
    );
  }

  /** Answers a question; no answer dismisses it. */
  async answer(chatId: string, requestId: string, answer: UiAnswer | null): Promise<void> {
    await this.#request({ op: "answer", chat_id: chatId, request_id: requestId, answer }, ACT_MS);
  }

  create(folderId: string, draft: DraftValue, progress: (bytes: number) => void): Promise<Created> {
    return this.#post(
      { op: "create", folder_id: folderId, agent_id: draft.agent || null },
      draft,
      progress,
    );
  }

  /** A failed open after a successful creation or handoff must never repeat the first action. */
  async follow(chatId: string) {
    void this.refresh().catch(() => {});
    await this.#reopen(chatId);
  }

  /** The models and thinking levels a chat offers, and what it is set to. */
  async options(chatId: string): Promise<Choices> {
    this.#require("pickers", chatId);
    return this.#request({ op: "options", chat_id: chatId }) as Promise<Choices>;
  }

  async setModel(chatId: string, model: string): Promise<void> {
    this.#require("pickers", chatId);
    await this.#request({ op: "set_model", chat_id: chatId, model }, ACT_MS);
  }

  async setSpeed(chatId: string, speed: string): Promise<void> {
    this.#require("speed_v1", chatId);
    await this.#request({ op: "set_speed", chat_id: chatId, speed }, ACT_MS);
  }

  async setThinking(chatId: string, level: string): Promise<void> {
    this.#require("pickers", chatId);
    await this.#request({ op: "set_thinking", chat_id: chatId, level }, ACT_MS);
  }

  /**
   * Hands a chat to another agent, as the app's own handoff does, and opens the chat it
   * continues in.
   */
  async switchAgent(chatId: string, agentId: string): Promise<void> {
    this.#require("pickers", chatId);
    const navigation = this.#navigation;
    const channel = this.#channel;
    const switched = (await this.#request(
      {
        op: "switch_agent",
        chat_id: chatId,
        agent_id: agentId,
      },
      SLOW_REQUEST_MS,
    )) as { chat_id: string };
    if (navigation === this.#navigation && channel === this.#channel)
      await this.follow(switched.chat_id);
  }

  /** Turns notifications to this browser on at the computer, or changes what it hears of. */
  async registerPush(to: PushAddress, prefs: Prefs): Promise<void> {
    this.#offers("web_push_v1");
    await this.#request({ op: "web_push_register", to, prefs }, ACT_MS);
  }

  async unregisterPush(): Promise<void> {
    this.#offers("web_push_v1");
    await this.#request({ op: "web_push_unregister" }, ACT_MS);
  }

  /** Asks for a notification now, to see that they arrive. */
  async testPush(): Promise<void> {
    this.#offers("web_push_v1");
    await this.#request({ op: "web_push_test" }, ACT_MS);
  }

  /** The person has seen the chat a notification was about: the computer need not take it back. */
  looked(chatId: string) {
    if (this.#ready && this.#state.features.includes("web_push_v1"))
      void this.#request({ op: "looking", chat_id: chatId }).catch(() => {});
  }

  #offers(feature: string) {
    if (!this.#ready || !this.#state.features.includes(feature))
      throw new Error("The computer is not reachable right now.");
  }

  /**
   * Calls `listener` when a computer's key was deleted here, and says whether the computer itself
   * was told that this browser is gone.
   */
  onForgotten(listener: (hostId: string, told: boolean) => void): () => void {
    this.#onForgotten.add(listener);
    return () => this.#onForgotten.delete(listener);
  }

  /** Deletes a computer's key from this browser, without asking the computer anything. */
  async discard(hostId: string, told = false): Promise<void> {
    const selection = this.#selection;
    await deleteHost(hostId);
    for (const listener of this.#onForgotten) listener(hostId, told);
    if (selection !== this.#selection) return;
    const hosts = this.#state.hosts.filter((entry) => entry.hostId !== hostId);
    this.#afterRemoval(hosts);
  }

  /**
   * Unpairs this browser: the computer forgets the device and this browser its key. Answers whether
   * the computer was told; one that was not still lists the device.
   */
  async forget(): Promise<boolean> {
    const credential = this.#credential;
    if (credential?.kind !== "device") return false;
    const host = credential.host;
    const selection = this.#selection;
    // Best effort there; here the key goes whatever the computer says.
    const told = await this.#request({ op: "forget" }, PROBE_MS).then(
      () => true,
      () => false,
    );
    if (selection === this.#selection) await this.discard(host.hostId, told);
    return told;
  }

  #afterRemoval(hosts: readonly SavedHost[]) {
    this.#set({ hosts });
    if (hosts[0]) this.use(hosts[0].hostId);
    else {
      this.#credential = null;
      this.#forgetChat();
      this.#close();
      this.#set({
        phase: { name: "empty" },
        features: [],
        push: null,
        look: null,
        deviceId: undefined,
        closed: null,
        held: null,
        host: null,
        overview: null,
        chat: null,
        opening: null,
      });
    }
  }
}

/**
 * Asks a computer to forget one of this browser's old devices, over a session of that device's
 * own: after the browser paired with the computer again, so its Settings lists it once. Best
 * effort: a key the computer no longer takes, or a computer that is away, leaves things as they
 * were.
 */
async function forgetDevice(origin: string, host: SavedHost): Promise<void> {
  const socket = new WebSocket(`${origin}/api/remote/v1/client/${host.hostId}`);
  const nonce = randomBytes(16);
  let channel: Channel | null = null;
  let ready = false;
  await new Promise<void>((done) => {
    const finish = () => {
      clearTimeout(timer);
      socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close();
      } catch {
        // Already closing.
      }
      done();
    };
    const timer = setTimeout(finish, REQUEST_MS);
    socket.onclose = finish;
    socket.onerror = finish;
    // The welcome and the sealed "ready" come back to back, and opening one waits on the keys the
    // other derives: messages are handled strictly one after another, as the session's own are.
    let inbox: Promise<void> = Promise.resolve();
    socket.onmessage = (event) => {
      const text = typeof event.data === "string" ? event.data : "";
      inbox = inbox.then(() => handle(text));
    };
    const handle = async (text: string) => {
      try {
        if (text === "h1") {
          const hello = { v: VERSION, kind: "device", id: host.deviceId, nonce: encode(nonce) };
          socket.send(`mH${JSON.stringify(hello)}`);
        } else if (text === "h0" || text.startsWith("mR")) {
          finish();
        } else if (text.startsWith("mW") && !channel) {
          const welcome = JSON.parse(text.slice(2)) as { nonce?: unknown };
          const hostNonce = typeof welcome.nonce === "string" ? decode(welcome.nonce, 16) : null;
          if (!hostNonce) return finish();
          channel = await Channel.create(
            "client",
            host.key,
            nonce,
            hostNonce,
            `device|${host.deviceId}`,
          );
        } else if (text.startsWith("mE") && channel) {
          const message = JSON.parse(await channel.open(text.slice(2))) as { ev?: unknown };
          if (!ready && message.ev === "ready") {
            ready = true;
            socket.send(`mE${await channel.seal(JSON.stringify({ id: 1, op: "forget" }))}`);
          } else if (ready) {
            finish();
          }
        }
      } catch {
        finish();
      }
    };
  });
}

function entriesOf(page: HistoryPage): Entry[] {
  return page.items.map((item) => ({ seq: item.seq, turnId: item.turn_id, event: item.event }));
}
