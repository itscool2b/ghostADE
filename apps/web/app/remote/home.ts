/**
 * The page as an app: whether it was opened as one, how it can be put on the home screen or the
 * dock, and the worker that keeps its files and shows its notifications (worker.ts).
 */

import { keep, kept } from "./kept.ts";

/** Chromium's own question, which it hands over to be asked when the page likes. */
interface InstallEvent extends Event {
  prompt(): Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

/** It can come before the page is up. Kept back, so the browser shows no banner of its own. */
let early: InstallEvent | null = null;
const caught = (event: Event) => {
  event.preventDefault();
  early = event as InstallEvent;
};
if (typeof window !== "undefined") window.addEventListener("beforeinstallprompt", caught);

/**
 * An iPhone's or iPad's browser. There a page is told things only once it is on the home screen, and
 * no browser has a question to ask for that. An iPad says it is a Mac; a Mac has no touch screen.
 */
export function onApple({ userAgent, maxTouchPoints }: Navigator): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** Opened as an app, with no browser round it: Back and every other way on are the page's own. */
const APP = "(display-mode: standalone), (display-mode: minimal-ui)";

const standing = (): boolean =>
  matchMedia(APP).matches || (navigator as { standalone?: boolean }).standalone === true;

/**
 * Where the page still answers for browsers paired before a move (apps/web-worker/src/lib.rs). It
 * goes there one day, and a worker would go on opening it.
 */
export const FORMER_HOSTS: readonly string[] = ["o7.codes", "auracode.si"];

const moved = (): boolean => FORMER_HOSTS.includes(location.hostname);

/** How often a page that stays open asks for a newer version of itself, at most. */
const NEWER_MS = 60 * 60_000;

export interface HomeState {
  readonly installed: boolean;
  /**
   * How it gets onto the home screen: the browser asks (`prompt`), or a person does it in the
   * browser's own menu (`steps`, on an iPhone). Null: there is no way here that is known.
   */
  readonly way: "prompt" | "steps" | null;
  /** The offer was closed or taken: it does not come again. Null until that is known. */
  readonly settled: boolean | null;
  /** What it runs on: a computer has no home screen, and an iPhone or iPad ways of its own. */
  readonly device: "apple" | "android" | "computer";
}

export class Home {
  #state: HomeState;
  readonly #listeners = new Set<() => void>();
  readonly #over = new AbortController();
  readonly #worker: Promise<ServiceWorkerRegistration | null>;
  #asked = Date.now();

  constructor() {
    const device = onApple(navigator)
      ? "apple"
      : /Android/.test(navigator.userAgent)
        ? "android"
        : "computer";
    const installed = standing();
    this.#state = {
      installed,
      way: installed || moved() ? null : early ? "prompt" : device === "apple" ? "steps" : null,
      settled: null,
      device,
    };
    void kept("settled").then((settled) => this.#set({ settled: settled ?? false }));
    const signal = this.#over.signal;
    window.addEventListener(
      "beforeinstallprompt",
      () => this.#set({ way: this.#state.installed || moved() ? null : "prompt" }),
      { signal },
    );
    window.addEventListener("appinstalled", () => void this.settle(), { signal });
    matchMedia(APP).addEventListener("change", () => this.#set({ installed: standing() }), {
      signal,
    });
    this.#worker = registered();
  }

  readonly getState = (): HomeState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<HomeState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** The page's worker once it runs; null where there is none. */
  worker(): Promise<ServiceWorkerRegistration | null> {
    return this.#worker;
  }

  /** Lets the browser ask its question, in the press. Whatever the answer, it was the offer. */
  async install(): Promise<void> {
    const question = early;
    early = null;
    this.#set({ way: null });
    try {
      await question?.prompt();
    } finally {
      await this.settle();
    }
  }

  /** The offer to put the page on the home screen is over, for good. */
  async settle(): Promise<void> {
    this.#set({ settled: true });
    await keep("settled", true);
  }

  /** The page is in front again: a newer version of it is fetched for its next start. */
  wake() {
    if (Date.now() - this.#asked < NEWER_MS) return;
    this.#asked = Date.now();
    void this.#worker.then((worker) => worker?.update()).catch(() => {});
  }

  stop() {
    this.#over.abort();
    this.#listeners.clear();
  }
}

/**
 * Registers the worker of a built site; while the site is worked on there is none. A browser that
 * has none, or will not keep it, has the page as it always was.
 */
async function registered(): Promise<ServiceWorkerRegistration | null> {
  if (import.meta.env.DEV || moved() || !("serviceWorker" in navigator)) return null;
  try {
    const worker = await navigator.serviceWorker.register("/remote-sw.js", {
      scope: "/remote",
      updateViaCache: "none",
    });
    return (await runs(worker)) ? worker : null;
  } catch {
    return null;
  }
}

/** Waits until a worker runs. A first one that could not fetch the whole page never does. */
async function runs(registration: ServiceWorkerRegistration): Promise<boolean> {
  const coming = registration.installing ?? registration.waiting;
  if (!registration.active && coming)
    await new Promise<void>((done) => {
      const look = () => {
        if (coming.state !== "installing" && coming.state !== "installed") done();
      };
      coming.addEventListener("statechange", look);
      look();
    });
  return registration.active !== null;
}
