/**
 * What this browser remembers for a person about the page itself: what each computer may tell it,
 * the offers they closed, and what a notification they pressed is to open. The page and its worker
 * (worker.ts) both read it. A browser that keeps nothing remembers for the visit.
 */

import { shelf } from "./shelf.ts";

/** What a browser wants to hear of, as the computer takes it (`Prefs` in crates/ghost-remote). */
export interface Prefs {
  readonly asking: boolean;
  readonly finished: boolean;
  readonly failed: boolean;
  /** Reviews, pull requests, and queued work that could not start. */
  readonly tasks: boolean;
  /** Every chat, or those started, written to or answered from this browser. */
  readonly scope: "all" | "mine";
}

export const EVERYTHING: Prefs = {
  asking: true,
  finished: true,
  failed: true,
  tasks: true,
  scope: "all",
};

/** What a person chose about one computer's notifications. There is one as soon as they were asked. */
export interface Choice {
  readonly on: boolean;
  readonly prefs: Prefs;
  /** The pairing and the address the computer was last told, to see when either is another. */
  readonly device?: string;
  readonly endpoint?: string;
}

/** The computer, and the chat on it, of a notification that was pressed at a time. */
export interface Next {
  readonly computer: string;
  readonly chat?: string;
  readonly at: number;
}

interface Kept {
  readonly [computer: `choice:${string}`]: Choice;
  /** They answered the question about notifications with a no: no computer brings it again. */
  readonly declined: boolean;
  /** They closed the offer to put the page on the home screen, or took it. */
  readonly settled: boolean;
  readonly next: Next;
}

const run = shelf("ghost-remote-settings", "kept");
const memory = new Map<string, unknown>();

export async function kept<K extends keyof Kept>(key: K): Promise<Kept[K] | undefined> {
  try {
    return await run<Kept[K] | undefined>("readonly", (store) => store.get(key));
  } catch {
    return memory.get(key) as Kept[K] | undefined;
  }
}

export async function keep<K extends keyof Kept>(key: K, value: Kept[K]): Promise<void> {
  memory.set(key, value);
  await run("readwrite", (store) => store.put(value, key)).catch(() => {});
}

/** Reads and removes it at once, so of two pages one gets it. */
export async function take<K extends keyof Kept>(key: K): Promise<Kept[K] | undefined> {
  const held = memory.get(key) as Kept[K] | undefined;
  memory.delete(key);
  try {
    return await run<Kept[K] | undefined>("readwrite", (store) => {
      const found = store.get(key);
      store.delete(key);
      return found;
    });
  } catch {
    return held;
  }
}

/** How long a press waits for a page to open: one that never came up is not a wish of tomorrow. */
const PRESS_MS = 2 * 60_000;

/** What a notification was pressed for, once. */
export async function pressed(): Promise<Next | null> {
  const next = await take("next");
  return next && Math.abs(Date.now() - next.at) < PRESS_MS ? next : null;
}
