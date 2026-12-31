/**
 * Notifications in this browser: what a person chose for each computer, and how the browser, its
 * push service and the computer are kept in line with it (docs/remote-sessions.md, "Notifications
 * in a browser").
 *
 * A computer seals each one for this browser's own key and sends it to the address the browser's
 * push service gave it. The relay's public key is part of that address, so a browser has one address
 * for all the computers it is paired with.
 *
 * - A person is asked once, after they first write to an agent from here, and never again after a
 *   no. The menu has it at any time.
 * - The computer hears the address again when it is another one, or when it has none.
 * - An address the computer had and dropped was refused by its push service: the browser is asked
 *   for a new one.
 */

import { decode, encode } from "./channel.ts";
import type { PushAddress, PushOffer, RemoteClient } from "./client";
import type { Home } from "./home";
import { type Choice, EVERYTHING, keep, kept, type Prefs, pressed, take } from "./kept.ts";
import { countAsking, newsFrom, notifications, type Told, tagFor } from "./news.ts";
import { keepsPairings } from "./storage.ts";

export interface PushState {
  /**
   * `here`: this browser and the computer can do it. `home`: only the page on the home screen can
   * (an iPhone's browsers). Null: nothing is offered.
   */
  readonly offer: "here" | "home" | null;
  /** The browser refuses, since somebody told it to: only its own settings change that. */
  readonly blocked: boolean;
  readonly on: boolean;
  readonly prefs: Prefs;
  /** Something is being asked of the browser or the computer. */
  readonly busy: boolean;
  /** The browser's own question has stood for a while: some browsers hide it behind an icon. */
  readonly waiting: boolean;
  /** Why the last thing did not work. */
  readonly error: string;
  /** The question after the first message stands, or what came of it. */
  readonly asking: boolean;
}

const NOTHING: PushState = {
  offer: null,
  blocked: false,
  on: false,
  prefs: EVERYTHING,
  busy: false,
  waiting: false,
  error: "",
  asking: false,
};

/** How long the browser's question stands before the page says where to look for it. */
const UNSEEN_MS = 3_000;

/** What the browser says about this page's notifications; null where it has none. */
const permission = (): NotificationPermission | null =>
  "Notification" in globalThis && "PushManager" in globalThis ? Notification.permission : null;

/** What the client is asked for, so a test can stand in for it. */
export type PushClient = Pick<
  RemoteClient,
  | "getState"
  | "subscribe"
  | "registerPush"
  | "unregisterPush"
  | "testPush"
  | "looked"
  | "show"
  | "onForgotten"
>;

export class Push {
  #state: PushState = NOTHING;
  readonly #listeners = new Set<() => void>();
  readonly #client: PushClient;
  readonly #home: Pick<Home, "getState" | "worker">;
  readonly #ends: (() => void)[] = [];
  /** One thing after another. */
  #queue: Promise<void> = Promise.resolve();
  /** Counts how often they were turned on or off: the last press decides. */
  #turn = 0;
  /** The computer and the chat this last looked at, and what the computer last said. */
  #host: string | null = null;
  #chat: string | null = null;
  #offer: PushOffer | null = null;

  constructor(client: PushClient, home: Pick<Home, "getState" | "worker">) {
    this.#client = client;
    this.#home = home;
    this.#ends.push(
      client.subscribe(() => this.#changed()),
      client.onForgotten((hostId, told) => this.#do(() => this.#forgot(hostId, told))),
    );
    this.#follow();
  }

  readonly getState = (): PushState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<PushState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  #do(work: () => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(work).catch(() => {});
    return this.#queue;
  }

  /** What the worker says, and a permission that was changed in the browser's own settings. */
  #follow() {
    const over = new AbortController();
    this.#ends.push(() => over.abort());
    const { signal } = over;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.addEventListener(
      "message",
      ({ data }: MessageEvent<Partial<Told> | null>) => {
        if (data?.ghost === "next") void this.#next();
        else if (data?.ghost === "news") void this.#seen();
      },
      { signal },
    );
    void navigator.permissions
      ?.query({ name: "notifications" })
      .then((status) => {
        status.addEventListener("change", () => this.#do(() => this.#agree()), { signal });
      })
      .catch(() => {});
  }

  /** The page came to the front: a notification may have been pressed, or one stands for its chat. */
  wake() {
    void this.#next();
    void this.#seen();
  }

  stop() {
    for (const end of this.#ends) end();
    this.#listeners.clear();
  }

  #changed() {
    const { host, chat, phase, push = null } = this.#client.getState();
    if ((host?.id ?? null) !== this.#host) {
      this.#host = host?.id ?? null;
      this.#offer = null;
      if (this.#state !== NOTHING) this.#set(NOTHING);
    }
    // Once for each session: the computer says anew what it offers and what it has.
    if (phase.name === "ready" && push !== this.#offer) {
      this.#offer = push;
      void this.#do(() => this.#agree());
    }
    if ((chat?.id ?? null) !== this.#chat) {
      this.#chat = chat?.id ?? null;
      void this.#seen();
    }
  }

  /** Whether the page is still in the session `offer` came with. */
  #with(offer: PushOffer): boolean {
    const { push, phase } = this.#client.getState();
    return push === offer && phase.name === "ready";
  }

  /** Brings the browser and the computer in line with what the person chose. */
  async #agree(): Promise<void> {
    const { host, deviceId, push, phase } = this.#client.getState();
    const allowed = permission();
    if (phase.name !== "ready") return;
    // A browser that keeps nothing forgets the pairing too, and would be told things for nobody.
    if (!host || !deviceId || !push || !keepsPairings()) return this.#set({ offer: null });
    if (allowed === null)
      return this.#set({ offer: this.#home.getState().way === "steps" ? "home" : null });
    const worker = await this.#home.worker();
    if (!worker) return this.#set({ offer: null });
    const choice = await kept(`choice:${host.id}`);
    let on = false;
    let error = "";
    try {
      if (choice?.on && allowed === "granted") {
        await this.#tell(worker, push, host.id, deviceId, choice);
        on = true;
      } else if (push.on && this.#with(push)) {
        await this.#client.unregisterPush();
        // Allowed again it is told again, also when the browser has the same address then.
        if (choice) await keep(`choice:${host.id}`, { on: choice.on, prefs: choice.prefs });
      }
    } catch (failure) {
      error = reason(failure);
    }
    if (!this.#with(push)) return;
    const prefs = choice?.prefs ?? EVERYTHING;
    this.#set({ offer: "here", blocked: allowed === "denied", on, prefs, error });
  }

  /** Has the browser's address at the computer, unless it is there already. */
  async #tell(
    worker: ServiceWorkerRegistration,
    offer: PushOffer,
    hostId: string,
    device: string,
    { prefs, device: before, endpoint }: Choice,
  ): Promise<void> {
    const same = before === device;
    const refused = same && !offer.on ? endpoint : undefined;
    const to = await address(worker.pushManager, offer.key, refused);
    if (same && offer.on && endpoint === to.endpoint) return;
    await this.#client.registerPush(to, prefs);
    await keep(`choice:${hostId}`, { on: true, prefs, device, endpoint: to.endpoint });
  }

  /**
   * Turns them on, in the press: a browser asks its question only then. What the person chose stays
   * when the computer cannot be told right now, and it hears of it as soon as it answers.
   */
  async turnOn(): Promise<void> {
    const asked = Notification.requestPermission();
    const turn = ++this.#turn;
    const [host, prefs] = [this.#host, this.#state.prefs];
    this.#set({ busy: true, error: "" });
    const unseen = setTimeout(() => this.#set({ waiting: true }), UNSEEN_MS);
    const allowed = await asked;
    clearTimeout(unseen);
    await this.#do(async () => {
      if (turn !== this.#turn) return;
      if (allowed === "denied") {
        this.#set({ blocked: true });
        await keep("declined", true);
      } else if (allowed === "default")
        this.#set({
          error: "They are still off: your browser asked and got no answer. Try again.",
        });
      else if (host) {
        await keep(`choice:${host}`, { on: true, prefs });
        await this.#agree();
      }
    });
    this.#set({ busy: false, waiting: false });
  }

  async turnOff(): Promise<void> {
    this.#turn++;
    const [host, prefs] = [this.#host, this.#state.prefs];
    if (!host) return;
    this.#set({ busy: true, error: "" });
    await this.#do(async () => {
      // The page may be with another computer by now: this one hears of it at its next session.
      if (host === this.#host) {
        try {
          await this.#client.unregisterPush();
        } catch (failure) {
          this.#set({ error: reason(failure) });
          return;
        }
        this.#set({ on: false });
      }
      await keep(`choice:${host}`, { on: false, prefs });
      await this.#leave(host);
    });
    this.#set({ busy: false });
  }

  /** Changes what the computer tells this browser. The switch goes back when it was not heard. */
  async choose(patch: Partial<Prefs>): Promise<void> {
    const [chosenFor, before] = [this.#host, this.#state.prefs];
    const prefs = { ...before, ...patch };
    this.#set({ prefs, error: "" });
    await this.#do(async () => {
      const { host, deviceId, push } = this.#client.getState();
      const worker = await this.#home.worker();
      if (!host || host.id !== chosenFor || !deviceId || !push || !worker) return;
      try {
        const to = await address(worker.pushManager, push.key);
        await this.#client.registerPush(to, prefs);
        await keep(`choice:${host.id}`, {
          on: true,
          prefs,
          device: deviceId,
          endpoint: to.endpoint,
        });
      } catch (failure) {
        this.#set({ prefs: before, error: reason(failure) });
      }
    });
  }

  /** Asks the computer for a notification. Whether it is on its way. */
  async test(): Promise<boolean> {
    this.#set({ busy: true, error: "" });
    let sent = false;
    await this.#do(async () => {
      try {
        await this.#client.testPush();
        sent = true;
      } catch (failure) {
        this.#set({ error: reason(failure) });
      }
    });
    this.#set({ busy: false });
    return sent;
  }

  /** The person wrote to an agent from here: that is when they are asked, once. */
  async sent(): Promise<void> {
    const { offer, on, blocked, asking } = this.#state;
    const host = this.#host;
    if (offer !== "here" || on || blocked || asking || !host) return;
    if ((await kept("declined")) || (await kept(`choice:${host}`))) return;
    await keep(`choice:${host}`, { on: false, prefs: EVERYTHING });
    if (this.#host === host) this.#set({ asking: true, error: "" });
  }

  /** The question was answered with a no, or what came of it was read. */
  async close(): Promise<void> {
    const { on } = this.#state;
    this.#set({ asking: false, error: "" });
    if (!on) await keep("declined", true);
  }

  /** Opens what a pressed notification was about. */
  async #next(): Promise<void> {
    const next = await pressed();
    if (next) this.#client.show(next.computer, next.chat);
  }

  /** The chat in front has been seen: its notification goes, and the computer need not say so. */
  async #seen(): Promise<void> {
    const { host, chat } = this.#client.getState();
    if (!host || !chat || document.visibilityState !== "visible") return;
    const worker = await this.#home.worker();
    if (!worker) return;
    const standing = await notifications(worker, tagFor(host.id, chat.id));
    if (standing.length === 0) return;
    for (const shown of standing) shown.close();
    this.#client.looked(chat.id);
    await countAsking(worker);
  }

  /**
   * A computer was forgotten here. One that could not be told still has this browser's address, so
   * the address goes: the browser's other computers get the next one at their next session.
   */
  async #forgot(hostId: string, told: boolean): Promise<void> {
    const choice = await take(`choice:${hostId}`);
    if (choice?.on) await this.#leave(hostId, !told);
  }

  /** Takes what stands of a computer away, and the browser's address when nobody else uses it. */
  async #leave(hostId: string, always = false): Promise<void> {
    const worker = await this.#home.worker();
    if (!worker) return;
    for (const shown of await notifications(worker))
      if (newsFrom(shown.data)?.computer === hostId) shown.close();
    await countAsking(worker);
    const others = this.#client.getState().hosts.filter((host) => host.hostId !== hostId);
    const choices = await Promise.all(others.map((host) => kept(`choice:${host.hostId}`)));
    if (!always && choices.some((choice) => choice?.on)) return;
    await (await worker.pushManager?.getSubscription())?.unsubscribe();
  }
}

/**
 * This browser's address for what the relay sends with `key`. One for another key, and one a push
 * service refused, is given up for a new one.
 */
async function address(manager: PushManager, key: string, refused?: string): Promise<PushAddress> {
  let found = await manager.getSubscription();
  const theirs = found?.options?.applicationServerKey;
  const another = theirs && encode(new Uint8Array(theirs)) !== key;
  if (found && (another || found.endpoint === refused)) {
    await found.unsubscribe();
    found = null;
  }
  found ??= await manager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decode(key, 65),
  });
  const { p256dh, auth } = found.toJSON().keys ?? {};
  if (!p256dh || !auth) throw new Error("This browser gave no keys for its notifications.");
  return { endpoint: found.endpoint, p256dh, auth };
}

/** What went wrong, in words a person can use. */
function reason(failure: unknown): string {
  if (failure instanceof DOMException)
    return "This browser could not sign up for notifications. Check that it is online and that push messages are on in its settings.";
  return failure instanceof Error && failure.message ? failure.message : "Something went wrong.";
}
