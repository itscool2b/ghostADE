import { useSyncExternalStore } from "react";

/** An agent's mark as a picture: its maker's own file, by an address the app gives. */
export interface AgentPicture {
  readonly address: string;
  /** It has no colours of its own, so its shape takes the ink of the look. */
  readonly plain: boolean;
}

/** An agent the app learns of while it runs, because a person added it. */
export interface LearnedAgent {
  readonly id: string;
  readonly name: string;
  readonly mark: AgentPicture | null;
}

/** What a mark draws for a learned agent: its name, and its picture once that has loaded. */
export interface LearnedMark {
  readonly name: string;
  readonly picture: AgentPicture | null;
}

/** A picture held in its own address. Nothing else is drawn: a mark never asks a server. */
const HELD = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$/;

const learned = new Map<string, LearnedMark>();
const wanted = new Map<string, AgentPicture>();
const loaded = new Map<string, "trying" | "drawn" | "failed">();
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Teaches the marks of agents that have no logo here (agentLogos.ts). A mark that is somebody
 * else's file is drawn as a picture only, never as part of the page, and once it is known to load:
 * until then, and where it does not, the agent keeps its letters.
 */
export function learnAgentMarks(agents: readonly LearnedAgent[]): void {
  let changed = false;
  for (const { id, name, mark } of agents) {
    const picture = mark && HELD.test(mark.address) ? mark : null;
    if (picture) wanted.set(id, picture);
    else wanted.delete(id);
    if (picture && !loaded.has(picture.address)) load(picture.address);
    changed = settle(id, name) || changed;
  }
  if (changed) tell();
}

/** What `id` draws now. True when that is something else than before. */
function settle(id: string, name: string): boolean {
  const mark = wanted.get(id);
  const picture = mark && loaded.get(mark.address) === "drawn" ? mark : null;
  const before = learned.get(id);
  if (
    before?.name === name &&
    before.picture?.address === picture?.address &&
    before.picture?.plain === picture?.plain
  )
    return false;
  learned.set(id, { name, picture });
  return true;
}

function load(address: string): void {
  // Drawn into a page by a server, or tested without a browser: letters.
  if (typeof Image === "undefined") return;
  loaded.set(address, "trying");
  const image = new Image();
  const end = (how: "drawn" | "failed") => () => {
    loaded.set(address, how);
    let changed = false;
    for (const [id, picture] of wanted)
      if (picture.address === address) changed = settle(id, learned.get(id)?.name ?? id) || changed;
    if (changed) tell();
  };
  image.onload = end("drawn");
  image.onerror = end("failed");
  image.src = address;
}

/** What was learned of an agent; null for one of Ghost's own, and for one nobody taught. */
export function learnedMark(agent: string): LearnedMark | null {
  return learned.get(agent) ?? null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const none = () => null;

/** What was learned of an agent, kept current. */
export function useLearnedMark(agent: string): LearnedMark | null {
  return useSyncExternalStore(subscribe, () => learnedMark(agent), none);
}
