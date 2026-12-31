// What the remote page's notifications say, and how a browser, its push service and the computer
// are kept in line with what a person chose. The browser and the computer are stood in for.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, test } from "node:test";
import { encode, randomBytes } from "../app/remote/channel.ts";
import type { PushAddress, PushOffer, State } from "../app/remote/client.ts";
import type { HomeState } from "../app/remote/home.ts";
import { EVERYTHING, keep, kept, type Prefs, pressed, take } from "../app/remote/kept.ts";
import { type News, newsOf, tagFor, tagOf, wordsOf } from "../app/remote/news.ts";
import { Push, type PushClient } from "../app/remote/push.ts";

/* ----------------------------------------------------------------------------- the words */

const sent = (patch: object) =>
  JSON.stringify({ v: 1, id: "n1", at: 1_000, host: "Studio", computer: "h1", ...patch });
const news = (patch: object): News => {
  const read = newsOf(sent(patch));
  assert.ok(read);
  return read;
};
const chat = {
  kind: "asking",
  chat: "c1",
  title: "Fix the login form",
  project: "orbit",
  agent: "Codex",
};

test("a notification says the chat, what happened and whose it is", () => {
  const asked = news({ ...chat, line: "Run `pnpm test`?" });
  assert.deepEqual(wordsOf(asked, false), {
    title: "Fix the login form",
    // What is asked stays as the computer wrote it: a mark may belong to a command.
    body: "Run `pnpm test`?\norbit · Codex",
    quiet: false,
  });
  assert.equal(wordsOf(asked, true).body, "Run `pnpm test`?\norbit · Codex · Studio");
  const done = news({ ...chat, kind: "finished", line: "**All** `six` tests pass." });
  assert.equal(wordsOf(done, false).body, "All six tests pass.\norbit · Codex");
  const over = wordsOf(news({ ...chat, kind: "resolved" }), false);
  assert.deepEqual([over.body, over.quiet], ["Answered on the computer.\norbit · Codex", true]);
  const long = wordsOf(
    news({ ...chat, kind: "failed", title: "a".repeat(200), line: "😀".repeat(500) }),
    false,
  );
  assert.equal(long.title, `${"a".repeat(119)}…`);
  assert.equal(long.body, `${"😀".repeat(399)}…\norbit · Codex`);
});

test("it says what the iPhone app says, and a kind it does not know is a plain line", async () => {
  const swift = await readFile(
    new URL("../../ios/GhostKit/Sources/GhostPush/NotificationWords.swift", import.meta.url),
    "utf8",
  );
  const kinds = {
    asking: "Waiting on you.",
    finished: "Done.",
    failed: "It stopped with an error.",
    reviewed: "The review is in.",
    pull_request: "The pull request changed.",
    queued_failed: "Work queued for tonight could not start.",
    resolved: "Answered on the computer.",
    test: "Notifications from Studio arrive here.",
    question_of_a_bot: "Something changed on your computer.",
  };
  for (const [kind, line] of Object.entries(kinds)) {
    assert.deepEqual(wordsOf(news({ kind }), false), {
      title: "Studio",
      body: line,
      quiet: kind === "resolved",
    });
    assert.ok(swift.includes(`"${line.replace("Studio", "\\(opened.hostName)")}"`), line);
    // Whatever the kind, what the computer wrote about it is said.
    assert.match(wordsOf(news({ kind, line: "Its own words" }), false).body, /Its own words$/);
  }
  assert.match(swift, /"Could not start: /);
  const late = news({ kind: "queued_failed", line: "the folder is gone" });
  assert.equal(wordsOf(late, false).body, "Could not start: the folder is gone");
});

test("what is no news is told apart, and nothing in it is trusted to be a text", () => {
  for (const bad of [
    "",
    "{",
    "null",
    "[]",
    "7",
    '"asking"',
    "{}",
    '{"id":"n1"}',
    '{"kind":"asking"}',
  ])
    assert.equal(newsOf(bad), null, bad);
  const odd = news({ kind: "asking", title: 7, line: {}, project: " ", chat: ["c1"], at: "now" });
  assert.deepEqual(
    [odd.title, odd.line, odd.project, odd.chat, odd.at],
    [undefined, undefined, undefined, undefined, 0],
  );
  assert.deepEqual(wordsOf(odd, false), {
    title: "Studio",
    body: "Waiting on you.",
    quiet: false,
  });
  assert.equal(wordsOf(news({ kind: "test", host: undefined }), false).title, "Ghost");
});

test("a chat has one notification, whatever happens in it, and another computer's stays apart", () => {
  const tags = ["asking", "finished", "resolved"].map((kind) => tagOf(news({ ...chat, kind })));
  assert.deepEqual(tags, Array(3).fill(tagFor("h1", "c1")));
  assert.notEqual(tagOf(news({ ...chat, computer: "h2" })), tags[0]);
  // A test replaces the last one; news without a chat stands by itself.
  assert.equal(tagOf(news({ kind: "test" })), tagOf(news({ kind: "test", id: "n2" })));
  assert.notEqual(tagOf(news({ kind: "failed" })), tagOf(news({ kind: "failed", id: "n2" })));
});

/* ------------------------------------------------------------------------------- the press */

test("what was pressed is told once, and not to a page that opens long after", async () => {
  await keep("next", { computer: "h1", chat: "c1", at: Date.now() });
  const next = await pressed();
  assert.deepEqual([next?.computer, next?.chat], ["h1", "c1"]);
  assert.equal(await pressed(), null, "once");
  for (const at of [Date.now() - 3 * 60_000, Date.now() + 3 * 60_000]) {
    await keep("next", { computer: "h1", chat: "c1", at });
    assert.equal(await pressed(), null);
    assert.equal(await take("next"), undefined, "it is gone all the same");
  }
});

/* ------------------------------------------------------------------- the browser stood in for */

/** The relay's public key as the page is told it: 65 bytes. */
const relayKey = () => encode(new Uint8Array([4, ...randomBytes(64)]));
const KEY = relayKey();

interface Shown {
  readonly tag: string;
  readonly data: unknown;
  close(): void;
}

/** A browser's part of it: its permission, its one address, and the notifications that stand. */
class Browser {
  permission: NotificationPermission = "default";
  answer: NotificationPermission = "granted";
  /** Calls to the browser's own question. */
  questions = 0;
  subscription: { endpoint: string; key: string } | null = null;
  given = 0;
  refuses: Error | null = null;
  shown: Shown[] = [];

  shows(computer: string, id: string) {
    const one: Shown = {
      tag: tagFor(computer, id),
      data: news({ ...chat, computer, chat: id }),
      close: () => {
        this.shown = this.shown.filter((other) => other !== one);
      },
    };
    this.shown.push(one);
  }

  /** As a push service gives a browser another address by itself. */
  moves() {
    if (this.subscription) this.subscription.endpoint = `https://push.test/${++this.given}`;
  }

  #given(): PushSubscription | null {
    const held = this.subscription;
    if (!held) return null;
    const bytes = Buffer.from(held.key, "base64url");
    return {
      endpoint: held.endpoint,
      options: { applicationServerKey: new Uint8Array(bytes).buffer, userVisibleOnly: true },
      toJSON: () => ({ endpoint: held.endpoint, keys: { p256dh: "its key", auth: "its secret" } }),
      unsubscribe: async () => {
        this.subscription = null;
        return true;
      },
    } as unknown as PushSubscription;
  }

  readonly worker = {
    getNotifications: async (filter?: { tag?: string }) =>
      this.shown.filter(({ tag }) => !filter?.tag || tag === filter.tag),
    pushManager: {
      getSubscription: async () => this.#given(),
      subscribe: async (options: {
        userVisibleOnly: boolean;
        applicationServerKey: Uint8Array;
      }) => {
        assert.equal(options.userVisibleOnly, true);
        assert.equal(this.permission, "granted", "a browser refuses without the permission");
        if (this.refuses) throw this.refuses;
        this.subscription = {
          endpoint: `https://push.test/${++this.given}`,
          key: encode(options.applicationServerKey),
        };
        return this.#given();
      },
    },
  } as unknown as ServiceWorkerRegistration;
}

type Call = readonly [what: string, ...rest: unknown[]];

/** The page's session: with which computer, in which chat, and what the computer was asked. */
class Session implements PushClient {
  state: State;
  calls: Call[] = [];
  /** What the computer answers instead of doing it. */
  refuses: Error | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #forgotten = new Set<(hostId: string, told: boolean) => void>();

  constructor(hosts: readonly string[], push: PushOffer | null) {
    const [first = ""] = hosts;
    this.state = {
      phase: { name: "ready" },
      host: { id: first, name: "Studio" },
      deviceId: `device of ${first}`,
      hosts: hosts.map((hostId) => ({ hostId, hostName: hostId }) as State["hosts"][number]),
      overview: null,
      opening: null,
      chat: null,
      features: [],
      look: null,
      push,
    };
  }

  /** The page is with this computer now, and it said what it offers. */
  with(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** The next session with the same computer. */
  again(on: boolean, key = KEY) {
    this.with({ push: { key, on } });
  }

  forget(hostId: string, told: boolean) {
    this.with({ hosts: this.state.hosts.filter((host) => host.hostId !== hostId) });
    for (const listener of this.#forgotten) listener(hostId, told);
  }

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  onForgotten = (listener: (hostId: string, told: boolean) => void) => {
    this.#forgotten.add(listener);
    return () => this.#forgotten.delete(listener);
  };
  async #asks(...call: Call) {
    if (this.refuses) throw this.refuses;
    this.calls.push(call);
  }
  registerPush = (to: PushAddress, prefs: Prefs) => this.#asks("register", to.endpoint, prefs);
  unregisterPush = () => this.#asks("unregister");
  testPush = () => this.#asks("test");
  looked = (id: string) => void this.calls.push(["looked", id]);
  show = (hostId: string, id?: string) => void this.calls.push(["show", hostId, id]);
}

const CHROME: HomeState = { installed: false, way: null, settled: true, device: "computer" };

/** Until everything that was begun is through: all of it is promises that are kept at once. */
const through = () => new Promise((done) => setTimeout(done, 5));

let browser: Browser;
const everyHost = ["h1", "h2", "h3"];

beforeEach(async () => {
  browser = new Browser();
  Object.assign(globalThis, {
    PushManager: class {},
    Notification: {
      get permission() {
        return browser.permission;
      },
      requestPermission: async () => {
        browser.questions++;
        browser.permission = browser.answer;
        return browser.permission;
      },
    },
    document: { visibilityState: "visible" },
  });
  for (const host of everyHost) await take(`choice:${host}`);
  await take("declined");
});

afterEach(() => {
  for (const name of ["PushManager", "Notification", "document"])
    Reflect.deleteProperty(globalThis, name);
});

async function opened(
  hosts: readonly string[] = ["h1"],
  push: PushOffer | null = { key: KEY, on: false },
  home: { state?: HomeState; worker?: ServiceWorkerRegistration | null } = {},
) {
  const session = new Session(hosts, push);
  const page = new Push(session, {
    getState: () => home.state ?? CHROME,
    worker: async () => (home.worker === undefined ? browser.worker : home.worker),
  });
  session.with({});
  await through();
  return { session, page };
}

/* ------------------------------------------------------------------------------ the offer */

test("nothing is offered by a computer, a relay or a browser that cannot do it", async () => {
  // An older computer, or a relay without a key: the page hears of no key.
  assert.equal((await opened(["h1"], null)).page.getState().offer, null);
  // The site's own worker did not start.
  assert.equal((await opened(["h1"], undefined, { worker: null })).page.getState().offer, null);
  assert.equal((await opened()).page.getState().offer, "here");
  // A browser without them: only an iPhone's has a way to them, on its home screen.
  Reflect.deleteProperty(globalThis, "PushManager");
  assert.equal((await opened()).page.getState().offer, null);
  const iphone: HomeState = { installed: false, way: "steps", settled: false, device: "apple" };
  assert.equal((await opened(["h1"], undefined, { state: iphone })).page.getState().offer, "home");
  assert.equal((await opened(["h1"], null, { state: iphone })).page.getState().offer, null);
  assert.equal(browser.questions, 0, "and nobody was asked anything");
});

test("turned on in the press, sealed for the relay's key, and told to the computer once", async () => {
  const { session, page } = await opened();
  const turning = page.turnOn();
  assert.equal(browser.questions, 1, "a browser takes the question only within the press");
  assert.equal(page.getState().busy, true);
  await turning;
  assert.equal(browser.subscription?.key, KEY);
  assert.deepEqual(session.calls, [["register", "https://push.test/1", EVERYTHING]]);
  const { on, busy, blocked, error } = page.getState();
  assert.deepEqual([on, busy, blocked, error], [true, false, false, ""]);

  // The computer has it at the next session: there is nothing to say.
  session.again(true);
  await through();
  assert.equal(session.calls.length, 1);
  assert.equal(page.getState().on, true);
  // The push service moved the browser in between.
  browser.moves();
  session.again(true);
  await through();
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/2", EVERYTHING]);
});

test("an address its push service refused is given up for a new one", async () => {
  const { session, page } = await opened();
  await page.turnOn();
  // The computer dropped it after a 404 or a 410.
  session.again(false);
  await through();
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/2", EVERYTHING]);
  assert.equal(page.getState().on, true);
  // The relay signs with another key: an address for the old one hears nothing more.
  const other = relayKey();
  session.again(true, other);
  await through();
  assert.equal(browser.subscription?.key, other);
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/3", EVERYTHING]);
});

test("paired again, a browser is told things under its new pairing", async () => {
  const { session, page } = await opened();
  await page.turnOn();
  session.with({ deviceId: "another device of h1", push: { key: KEY, on: false } });
  await through();
  // The old pairing's address was not refused: the same one goes to the new.
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/1", EVERYTHING]);
});

test("what a person chose stays while the computer cannot be told, and is told later", async () => {
  const { session, page } = await opened();
  session.refuses = new Error("The computer did not answer.");
  await page.turnOn();
  assert.deepEqual(
    [page.getState().on, page.getState().error],
    [false, "The computer did not answer."],
  );
  assert.equal((await kept("choice:h1"))?.on, true);
  session.refuses = null;
  session.again(false);
  await through();
  assert.deepEqual([page.getState().on, page.getState().error], [true, ""]);
  assert.equal(session.calls.length, 1);
});

test("a browser that will not sign up says what to look at", async () => {
  const { page } = await opened();
  browser.refuses = new DOMException("Registration failed - push service error", "AbortError");
  await page.turnOn();
  assert.equal(page.getState().on, false);
  assert.match(page.getState().error, /^This browser could not sign up for notifications\./);
});

/* --------------------------------------------------------------------------- the question */

test("a person is asked once, after they wrote, and never again after a no", async () => {
  const { session, page } = await opened(["h1", "h2"]);
  assert.equal(page.getState().asking, false, "not before they wrote");
  await page.sent();
  assert.equal(page.getState().asking, true);
  assert.equal(browser.questions, 0, "the browser's own question waits for a yes");
  await page.close();
  assert.equal(page.getState().asking, false);
  await page.sent();
  assert.equal(page.getState().asking, false, "not again");
  // Nor for the browser's other computer.
  session.with({
    host: { id: "h2", name: "MacBook" },
    deviceId: "b",
    push: { key: KEY, on: false },
  });
  await through();
  await page.sent();
  assert.equal(page.getState().asking, false, "nor about another computer");
  // The menu still has it.
  assert.equal(page.getState().offer, "here");
  await page.turnOn();
  assert.equal(page.getState().on, true);
});

test("one that was not answered does not come back at the next visit", async () => {
  await (await opened()).page.sent();
  const { page } = await opened();
  await page.sent();
  assert.equal(page.getState().asking, false);
});

test("nobody is asked where they are on, blocked or not offered", async () => {
  const { page } = await opened();
  await page.turnOn();
  await page.sent();
  assert.equal(page.getState().asking, false, "on");
  browser.permission = "denied";
  const blocked = (await opened(["h2"])).page;
  await blocked.sent();
  assert.equal(blocked.getState().asking, false, "blocked");
  browser.permission = "default";
  const none = (await opened(["h3"], null)).page;
  await none.sent();
  assert.equal(none.getState().asking, false, "not offered");
  assert.equal(await kept("choice:h3"), undefined, "and that was not their one time");
});

test("a yes to the question ends in what was turned on, not in a no", async () => {
  const { page } = await opened();
  await page.sent();
  await page.turnOn();
  assert.deepEqual([page.getState().asking, page.getState().on], [true, true]);
  await page.close();
  assert.equal(await kept("declined"), undefined);
});

test("a no to the browser's question is the last word", async () => {
  browser.answer = "denied";
  const { session, page } = await opened(["h1", "h2"]);
  await page.sent();
  await page.turnOn();
  assert.deepEqual([page.getState().blocked, page.getState().on], [true, false]);
  assert.equal(await kept("declined"), true);
  assert.deepEqual(session.calls, []);
  assert.equal(browser.subscription, null);
});

test("a question the browser closed without an answer can be asked again", async () => {
  browser.answer = "default";
  const { page } = await opened();
  await page.turnOn();
  assert.match(page.getState().error, /^They are still off/);
  assert.equal(page.getState().blocked, false);
  assert.equal(await kept("declined"), undefined);
  browser.answer = "granted";
  await page.turnOn();
  assert.deepEqual([page.getState().on, page.getState().error], [true, ""]);
});

/* -------------------------------------------------------------------------- choosing and off */

test("a choice goes to the computer, and goes back when it was not heard", async () => {
  const { session, page } = await opened();
  await page.turnOn();
  await page.choose({ finished: false });
  await page.choose({ scope: "mine" });
  const chosen = { ...EVERYTHING, finished: false, scope: "mine" };
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/1", chosen]);
  session.refuses = new Error("The computer did not answer.");
  await page.choose({ failed: false });
  assert.deepEqual(page.getState().prefs, chosen);
  assert.equal(page.getState().error, "The computer did not answer.");
  // The next visit opens with what was chosen.
  const { page: next } = await opened(["h1"], { key: KEY, on: true });
  assert.deepEqual(next.getState().prefs, chosen);
});

test("turned off, the computer drops the address and the browser gives it up", async () => {
  const { session, page } = await opened();
  await page.turnOn();
  browser.shows("h1", "c1");
  await page.turnOff();
  assert.deepEqual(session.calls.at(-1), ["unregister"]);
  assert.equal(page.getState().on, false);
  assert.equal(browser.subscription, null);
  assert.deepEqual(browser.shown, [], "what stood of this computer goes with it");
  // It stays off, and the question does not come back for it.
  session.again(false);
  await through();
  await page.sent();
  assert.deepEqual([page.getState().on, page.getState().asking], [false, false]);
});

test("off is only off once the computer knows: else it would go on", async () => {
  const { session, page } = await opened();
  await page.turnOn();
  session.refuses = new Error("The computer did not answer.");
  await page.turnOff();
  assert.deepEqual(
    [page.getState().on, page.getState().error],
    [true, "The computer did not answer."],
  );
  assert.equal((await kept("choice:h1"))?.on, true);
});

test("a switch pressed twice ends as the second press left it", async () => {
  const { session, page } = await opened();
  await Promise.all([page.turnOn(), page.turnOff()]);
  assert.deepEqual(session.calls, [["unregister"]]);
  assert.deepEqual([page.getState().on, browser.subscription], [false, null]);
  await Promise.all([page.turnOff(), page.turnOn()]);
  assert.deepEqual([page.getState().on, session.calls.at(-1)?.[0]], [true, "register"]);
});

test("what was pressed for one computer is not done to the next", async () => {
  const { session, page } = await opened(["h1", "h2"]);
  await page.turnOn();
  const other = {
    host: { id: "h2", name: "MacBook" },
    deviceId: "b",
    push: { key: KEY, on: true },
  };
  const off = page.turnOff();
  session.with(other);
  await off;
  await through();
  assert.deepEqual(
    session.calls.map(([what]) => what),
    ["register", "unregister"],
    "h2 is told that it was never on there, and nothing of what was pressed",
  );
  assert.equal((await kept("choice:h1"))?.on, false, "h1 hears it at its next session");
  // The browser's question can stand for long: its answer is about the computer it was for.
  const on = page.turnOn();
  session.with({
    host: { id: "h1", name: "Studio" },
    deviceId: "a",
    push: { key: KEY, on: false },
  });
  await on;
  await through();
  assert.deepEqual([(await kept("choice:h2"))?.on, page.getState().on], [true, false]);
});

test("a browser that hides its question has the page say where it is", async (t) => {
  const { page } = await opened();
  const answers: ((permission: NotificationPermission) => void)[] = [];
  globalThis.Notification.requestPermission = () => new Promise((done) => answers.push(done));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turning = page.turnOn();
  assert.equal(page.getState().waiting, false, "most answer at once");
  t.mock.timers.tick(3_000);
  assert.deepEqual([page.getState().waiting, page.getState().busy], [true, true]);
  t.mock.timers.reset();
  browser.permission = "granted";
  answers[0]?.("granted");
  await turning;
  const { waiting, busy, on } = page.getState();
  assert.deepEqual([waiting, busy, on], [false, false, true]);
});

test("the browser's address stays while another computer tells it things", async () => {
  const { session, page } = await opened(["h1", "h2"]);
  await page.turnOn();
  const second = {
    host: { id: "h2", name: "MacBook" },
    deviceId: "b",
    push: { key: KEY, on: false },
  };
  session.with(second);
  await through();
  await page.turnOn();
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/1", EVERYTHING]);
  browser.shows("h1", "c1");
  browser.shows("h2", "c2");
  await page.turnOff();
  assert.ok(browser.subscription, "h1 still sends there");
  assert.deepEqual(
    browser.shown.map(({ tag }) => tag),
    [tagFor("h1", "c1")],
  );
});

test("a computer that was forgotten without hearing it loses the way to this browser", async () => {
  const { session, page } = await opened(["h1", "h2"]);
  await page.turnOn();
  await keep("choice:h2", {
    on: true,
    prefs: EVERYTHING,
    device: "b",
    endpoint: "https://push.test/1",
  });
  browser.shows("h2", "c2");
  // One that was told dropped it by itself.
  session.forget("h1", true);
  await through();
  assert.ok(browser.subscription);
  assert.equal(await kept("choice:h1"), undefined);
  await keep("choice:h3", { on: true, prefs: EVERYTHING });
  session.forget("h2", false);
  await through();
  assert.equal(browser.subscription, null, "one that was not could go on sending");
  assert.deepEqual(browser.shown, []);
});

test("blocked later in the browser's settings, the computer is told to stop", async () => {
  await (await opened()).page.turnOn();
  browser.permission = "denied";
  const { session, page } = await opened(["h1"], { key: KEY, on: true });
  assert.deepEqual(session.calls, [["unregister"]]);
  assert.deepEqual([page.getState().blocked, page.getState().on], [true, false]);
  // Allowed again there, the choice still stands, whatever the computer last said it had.
  browser.permission = "granted";
  session.again(true);
  await through();
  assert.deepEqual([page.getState().blocked, page.getState().on], [false, true]);
  assert.deepEqual(session.calls.at(-1), ["register", "https://push.test/1", EVERYTHING]);
});

test("a test says whether it is on its way", async () => {
  const { session, page } = await opened();
  await page.turnOn();
  assert.equal(await page.test(), true);
  session.refuses = new Error("Too many tests. Try again in a minute.");
  assert.equal(await page.test(), false);
  assert.equal(page.getState().error, "Too many tests. Try again in a minute.");
});

/* ------------------------------------------------------------------------- opening a chat */

test("a chat that is seen takes its notification away, here and at the computer", async () => {
  const { session, page } = await opened();
  browser.shows("h1", "c1");
  browser.shows("h1", "c2");
  const inFront = (id: string) => session.with({ chat: { id } as unknown as State["chat"] });
  inFront("c1");
  await through();
  assert.deepEqual(
    browser.shown.map(({ tag }) => tag),
    [tagFor("h1", "c2")],
  );
  assert.deepEqual(session.calls, [["looked", "c1"]]);
  // Nobody looks at a page in the background, until it comes to the front.
  (globalThis.document as { visibilityState: string }).visibilityState = "hidden";
  inFront("c2");
  await through();
  assert.equal(browser.shown.length, 1);
  (globalThis.document as { visibilityState: string }).visibilityState = "visible";
  page.wake();
  await through();
  assert.deepEqual([browser.shown.length, session.calls.at(-1)], [0, ["looked", "c2"]]);
});

test("a press that waits is followed when the page comes to the front", async () => {
  const { session, page } = await opened();
  await keep("next", { computer: "h2", chat: "c9", at: Date.now() });
  page.wake();
  await through();
  assert.deepEqual(session.calls, [["show", "h2", "c9"]]);
});
