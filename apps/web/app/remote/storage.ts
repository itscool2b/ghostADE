/**
 * The computers this browser is paired with. Each record holds the device's key as a `CryptoKey`
 * that cannot be exported: IndexedDB stores the key itself, so this origin's scripts can use it
 * and none can read it. A browser without IndexedDB (some private windows) pairs for the visit
 * only.
 */

import { shelf } from "./shelf.ts";

/**
 * How a computer looks: light, dark, or as its system is. Kept with the pairing, so the page wears it
 * before the computer answers. A pairing from before Ghost 0.31 has a theme beside it, which says
 * nothing any more.
 */
export interface Look {
  readonly appearance: "system" | "light" | "dark";
}

export interface SavedHost {
  readonly hostId: string;
  readonly hostName: string;
  readonly deviceId: string;
  readonly key: CryptoKey;
  readonly pairedAt: number;
  /** As the computer last said; absent until it says. */
  readonly look?: Look;
}

const run = shelf("auracode-remote", "hosts", { keyPath: "hostId" });
const memory = new Map<string, SavedHost>();
let persistent = true;

/**
 * The other remote pages open in this browser hear when a pairing is saved or deleted here, so a
 * computer paired in one tab appears in the others' lists, and a tab still holding a replaced key
 * moves to the new one. A browser without BroadcastChannel only learns on its next load.
 */
const CHANGES = "ghost-remote-hosts";

function announce() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANGES);
  channel.postMessage("changed");
  channel.close();
}

/** Calls `listener` whenever another page of this browser saves or deletes a pairing. */
export function onHostsChanged(listener: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANGES);
  channel.onmessage = () => listener();
  return () => channel.close();
}

/** Whether pairings survive closing the page. */
export function keepsPairings(): boolean {
  return persistent;
}

/** How many computers are paired: the worker names one in its notifications only among several. */
export async function countHosts(): Promise<number> {
  return run("readonly", (store) => store.count()).catch(() => memory.size);
}

export async function loadHosts(): Promise<SavedHost[]> {
  try {
    const hosts = await run<SavedHost[]>("readonly", (store) => store.getAll());
    return hosts.sort((a, b) => b.pairedAt - a.pairedAt);
  } catch {
    persistent = false;
    return [...memory.values()];
  }
}

export async function saveHost(host: SavedHost): Promise<void> {
  memory.set(host.hostId, host);
  try {
    await run("readwrite", (store) => store.put(host));
  } catch {
    persistent = false;
  }
  announce();
}

export async function deleteHost(hostId: string): Promise<void> {
  memory.delete(hostId);
  try {
    await run("readwrite", (store) => store.delete(hostId));
  } catch {
    persistent = false;
  }
  announce();
}
