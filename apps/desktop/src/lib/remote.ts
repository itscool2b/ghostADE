import { listen } from "@tauri-apps/api/event";
import {
  commands,
  type LoginStart,
  type RemoteBotHere,
  type RemoteBotKey,
  type RemoteBotLink,
  type RemoteBotLog,
  type RemoteBotRights,
  type RemotePairing,
  type RemoteStatus,
} from "../bindings";
import { inTauri, settle } from "./ipc";
import { listedProjects } from "./workspace";

/**
 * Remote access (docs/remote-sessions.md): this computer's chats from a paired browser, Ghost for
 * iPhone or a linked bot, through Ghost's relay. Settings is where it is managed; while it is on, a
 * light at the sidebar's foot says who is connected (components/chat/RemoteLight.tsx).
 */
export interface RemoteApi {
  readonly status: () => Promise<RemoteStatus>;
  readonly setEnabled: (enabled: boolean) => Promise<RemoteStatus>;
  /** The computer does not sleep on its own while something can reach it. */
  readonly setKeepAwake: (on: boolean) => Promise<RemoteStatus>;
  /** Whether this copy of Ghost opens, in the background, when the person signs in. */
  readonly loginStart: () => Promise<LoginStart>;
  readonly setLoginStart: (on: boolean) => Promise<LoginStart>;
  /** Opens a pairing link, good once and for ten minutes. It replaces the one before it. */
  readonly pair: () => Promise<RemotePairing>;
  /** This program's path: an assistant on this computer starts it with `--ghost-bot-helper`. */
  readonly localProgram: () => Promise<string>;
  /**
   * Keeps a bot link's address in a file only this account can read, and returns the file's
   * path: Hermes on this computer starts Ghost's helper with `--link-file`, so the address never
   * sits in Hermes' own settings.
   */
  readonly linkFile: (id: string, url: string) => Promise<string>;
  /** The open workspace's projects, for an automation to start its tasks in. */
  readonly projects: () => Promise<readonly RemoteProject[]>;
  /**
   * A new automation: its address takes what a service sends (a webhook) and starts a task in
   * `project` with `instruction`, what was sent handed over as data. Returned only here.
   */
  readonly createAutomation: (
    name: string,
    project: string,
    instruction: string,
  ) => Promise<RemoteBotLink>;
  readonly cancelPairing: () => Promise<RemoteStatus>;
  readonly removeDevice: (id: string) => Promise<RemoteStatus>;
  readonly accountSwitching: (id: string, enabled: boolean) => Promise<RemoteStatus>;
  /**
   * Opens the card that links a bot (`kind`; empty for any that Ghost does not name): the relay
   * names this computer under a short address for ten minutes. Opening another replaces it. Where it
   * stands is `RemoteStatus.card`, and comes through `subscribe` as it changes.
   */
  readonly openBotCard: (kind: string) => Promise<RemoteStatus>;
  /** Closes the card: its address names nothing any more. A link that was approved stays. */
  readonly closeBotCard: () => Promise<RemoteStatus>;
  /**
   * The person's answer to the program that asks, by the question's id, with what its link may do.
   * `replaces` is an older link the new one takes the place of.
   */
  readonly answerBotAsk: (
    ask: string,
    approve: boolean,
    rights: RemoteBotRights,
    replaces: string | null,
  ) => Promise<RemoteStatus>;
  /**
   * A link for a bot on this computer, which reaches Ghost through its helper. What comes back is
   * the helper's program and the path of the file that holds the link's key, never the key.
   */
  readonly linkBotHere: (
    kind: string,
    rights: RemoteBotRights,
    replaces: string | null,
  ) => Promise<RemoteBotHere>;
  /** A link for a bot that cannot sign in. Its key comes back once and is kept nowhere. */
  readonly makeBotKey: (
    kind: string,
    rights: RemoteBotRights,
    replaces: string | null,
  ) => Promise<RemoteBotKey>;
  /**
   * Opens a bot, with `message` already in its box where it takes one: whether it went along. Where
   * a bot is opened is Ghost's own table; a page never names an address here.
   */
  readonly openBot: (kind: string, message: string) => Promise<boolean>;
  /** The bots Ghost finds on this computer, by kind: the ones that are agents of its own list too. */
  readonly botsHere: () => Promise<readonly string[]>;
  /** A new address for a link, shown once; the old one stops working. */
  readonly renewBot: (id: string) => Promise<RemoteBotLink>;
  readonly setBotRights: (id: string, rights: RemoteBotRights) => Promise<RemoteStatus>;
  readonly pauseBots: (id: string | null, paused: boolean) => Promise<RemoteStatus>;
  readonly botsWorking: () => Promise<number>;
  readonly botLog: (id: string, before: string | null) => Promise<RemoteBotLog>;
  readonly removeBot: (id: string) => Promise<RemoteStatus>;
  /**
   * Where a bot link is told that a chat it acted on finished or asks for an answer. The key is
   * kept in this computer's secure storage and never comes back; `null` keeps the one kept.
   */
  readonly setBotCallback: (id: string, callback: BotCallbackInput) => Promise<RemoteStatus>;
  readonly clearBotCallback: (id: string) => Promise<RemoteStatus>;
  /** Sends the address a test message now; the status says how it went. */
  readonly testBotCallback: (id: string) => Promise<RemoteStatus>;
  /**
   * Sends a device (Ghost for iPhone, or a browser) a test notification now, through the relay and
   * its push service: at most one every ten seconds. The status says when that last took one for it.
   */
  readonly testNotification: (id: string) => Promise<RemoteStatus>;
  /** Calls back whenever the status changed (a device paired, connected or left). */
  readonly subscribe: (changed: (status: RemoteStatus) => void) => () => void;
}

/** A link's level, as its row names it. */
export function levelName(bot: { readonly read_only: boolean; readonly full: boolean }): string {
  return bot.read_only ? "Read only" : bot.full ? "Full control" : "Chats";
}

/** A project an automation can start its tasks in. */
export interface RemoteProject {
  readonly id: string;
  readonly name: string;
}

/** Which assistant's way of being woken an address is. */
export type CallbackKind = "grok" | "hermes" | "openclaw" | "webhook";

export interface BotCallbackInput {
  readonly kind: CallbackKind;
  readonly url: string;
  readonly key: string | null;
  /** OpenClaw only: where its answer goes. Both or neither. */
  readonly channel: string | null;
  readonly to: string | null;
}

export const remoteApi: RemoteApi = {
  status: () => settle(commands.remoteStatus()),
  setEnabled: (enabled) => settle(commands.remoteSetEnabled(enabled)),
  setKeepAwake: (on) => settle(commands.remoteSetKeepAwake(on)),
  loginStart: () => commands.loginStartStatus(),
  setLoginStart: (on) => settle(commands.loginStartSet(on)),
  pair: () => settle(commands.remotePair()),
  localProgram: () => settle(commands.remoteLocalProgram()),
  linkFile: (id, url) => settle(commands.remoteBotLinkFile(id, url)),
  projects: async () =>
    listedProjects(
      await settle(commands.workspaceSnapshot({ include_archived: false, project_id: null })),
    ).map(({ id, name }) => ({ id, name })),
  createAutomation: (name, project, instruction) =>
    settle(commands.remoteCreateAutomation(name, project, instruction)),
  cancelPairing: () => settle(commands.remoteCancelPairing()),
  removeDevice: (id) => settle(commands.remoteRemoveDevice(id)),
  accountSwitching: (id, enabled) => settle(commands.remoteAccountSwitching(id, enabled)),
  openBotCard: (kind) => settle(commands.remoteOpenBotCard(kind)),
  closeBotCard: () => settle(commands.remoteCloseBotCard()),
  answerBotAsk: (ask, approve, rights, replaces) =>
    settle(commands.remoteAnswerBotAsk(ask, approve, rights, replaces)),
  linkBotHere: (kind, rights, replaces) =>
    settle(commands.remoteLinkBotHere(kind, rights, replaces)),
  makeBotKey: (kind, rights, replaces) => settle(commands.remoteMakeBotKey(kind, rights, replaces)),
  openBot: (kind, message) => settle(commands.remoteOpenBot(kind, message)),
  botsHere: async () =>
    (await commands.agentsList())
      .filter((agent) => agent.availability.state === "ready")
      .map((agent) => agent.id),
  renewBot: (id) => settle(commands.remoteRenewBot(id)),
  setBotRights: (id, rights) => settle(commands.remoteSetBotRights(id, rights)),
  pauseBots: (id, paused) => settle(commands.remotePauseBots(id, paused)),
  botsWorking: () => settle(commands.remoteBotsWorking()),
  botLog: (id, before) => settle(commands.remoteBotLog(id, before)),
  removeBot: (id) => settle(commands.remoteRemoveBot(id)),
  setBotCallback: (id, callback) =>
    settle(
      commands.remoteSetBotCallback(
        id,
        callback.kind,
        callback.url,
        callback.key,
        callback.channel,
        callback.to,
      ),
    ),
  clearBotCallback: (id) => settle(commands.remoteClearBotCallback(id)),
  testBotCallback: (id) => settle(commands.remoteTestBotCallback(id)),
  testNotification: (id) => settle(commands.remoteTestNotification(id)),
  subscribe: (changed) => {
    if (!inTauri()) return () => {};
    let stopped = false;
    let stop: (() => void) | null = null;
    void listen<RemoteStatus>("auracode-remote-changed", (event) => changed(event.payload)).then(
      (unlisten) => {
        if (stopped) unlisten();
        else stop = unlisten;
      },
      () => {},
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
};

/**
 * Why nothing outside reaches this computer though it is connected to the relay, in a few words,
 * or nothing while it is served. What can be done about it is `noRoom`'s to say (lib/account.ts).
 */
function turnedAway({ link, plan }: RemoteStatus): string | null {
  if (link.state !== "online" || plan?.settled !== true || !plan.no_room) return null;
  return plan.computers === null
    ? "Ghost could not check your plan"
    : "your plan has no room for this computer";
}

/** The connection in a few words, for the row under the switch. */
export function linkLabel(status: RemoteStatus): string {
  if (!status.enabled) return "Off. Nothing on this computer can be reached from outside.";
  const away = turnedAway(status);
  if (away) return `Not reachable right now: ${away}.`;
  switch (status.link.state) {
    case "online":
      return "On. This computer can be reached by the devices and bots below.";
    case "connecting":
    case "off":
      return "Connecting to Ghost's relay…";
    case "offline":
      return `Not reachable right now; trying again. ${status.link.reason}`;
  }
}

/** The connection as a dot's colour: green when reachable, amber while it tries, off when off. */
export function linkTone(status: RemoteStatus): "green" | "amber" | "off" {
  if (!status.enabled) return "off";
  return status.link.state === "online" && !turnedAway(status) ? "green" : "amber";
}

/**
 * Remote access in a few words, for the light at the foot of the sidebar while it is on: whether
 * this computer can be reached, and which device is connected now.
 */
export function lightWords(status: RemoteStatus): string {
  if (!status.enabled) return "Remote access is off";
  if (status.link.state === "offline") return "Remote access: not reachable, trying again";
  if (status.link.state !== "online") return "Remote access: connecting";
  const away = turnedAway(status);
  if (away) return `Remote access: not reachable, ${away}`;
  const connected = status.devices.filter((device) => device.connected);
  const [only] = connected;
  if (only === undefined) return "Remote access is on";
  return connected.length === 1
    ? `Remote access is on, ${only.name} connected`
    : `Remote access is on, ${connected.length} devices connected`;
}

/** When something last happened, as a short phrase. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? "yesterday" : `${days} days ago`;
  return new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** The minutes and seconds a pairing link still opens for. */
export function remaining(expiresAt: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
