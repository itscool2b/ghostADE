// The remote page in the window of a Ghost on another computer: what it tells the window, what it
// never does, and what the window may ask of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transcript } from "../../desktop/src/lib/chat/transcript.ts";
import {
  type GhostWindow,
  ghostWindow,
  type Joined,
  joinWindow,
  waitsFor,
  windowLook,
} from "../app/remote/bridge.ts";
import type { State } from "../app/remote/client.ts";

type Said = Record<string, unknown>;

function ghost() {
  const said: Said[] = [];
  const listeners = new Set<(message: unknown) => void>();
  const window: GhostWindow = {
    look: "dark",
    say: (message) => said.push(message as Said),
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    window,
    said,
    states: () => said.filter((message) => message.type === "state"),
    hear: (message: unknown) => {
      for (const listener of listeners) listener(message);
    },
    listening: () => listeners.size,
  };
}

const chat = (id: string, needs: boolean, at = 1, archived = false) => ({
  chat: {
    id,
    title: `the secret title of ${id}`,
    agent_id: "codex",
    agent_name: "Codex",
    status: "running",
    needs_attention: needs,
    updated_at: at,
  },
  project_id: "p",
  archived,
});

const asks = (kind: string | null, resolved = false) =>
  ({
    segments: [],
    tasks: new Map(),
    items: new Map([
      [
        "a",
        {
          kind: "permission",
          key: "a",
          request: { request_id: "a", title: "rm the secret command", kind },
          resolution: resolved ? { option_id: "yes", by: "user" } : null,
        },
      ],
    ]),
  }) as unknown as Transcript;

const questions = (type: string) =>
  ({
    segments: [],
    tasks: new Map(),
    items: new Map([
      [
        "q",
        {
          kind: "question",
          key: "q",
          request: { request_id: "q", prompt: { type, message: "a secret question" } },
          resolution: null,
        },
      ],
    ]),
  }) as unknown as Transcript;

function client(overview: ReturnType<typeof chat>[] | null, phase: State["phase"]) {
  let state = {
    phase,
    hosts: [],
    host: { id: "computer", name: "studio" },
    overview: overview && { host_name: "studio", projects: [], chats: overview, agents: [] },
    opening: null,
    chat: null,
    features: [],
    look: null,
  } as unknown as State;
  const listeners = new Set<() => void>();
  const calls: unknown[][] = [];
  const reads: { id: string; answer: (transcript: Transcript) => void; fail: () => void }[] = [];
  const note =
    (name: string, result?: unknown) =>
    (...given: unknown[]) => {
      calls.push([name, ...given]);
      return Promise.resolve(result);
    };
  const joined = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    newest: (id: string) =>
      new Promise<Transcript>((answer, fail) => {
        reads.push({ id, answer, fail: () => fail(new Error("closed")) });
      }),
    pair: note("pair"),
    follow: note("follow"),
    forget: note("forget", true),
    use: note("use"),
    wake: note("wake"),
    close: note("close"),
  } as unknown as Joined;
  return {
    joined,
    calls,
    reads,
    set: (patch: object) => {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
    listening: () => listeners.size,
  };
}

const READY = { name: "ready" } as const;
const settled = () => new Promise((done) => setImmediate(done));
const chats = (list: ReturnType<typeof chat>[]) => ({
  overview: { host_name: "studio", projects: [], chats: list, agents: [] },
});

test("a page is in Ghost's window only with the mark and the object", () => {
  const { window } = ghost();
  const at = (search: string, ghostWindow?: unknown) => ({ location: { search }, ghostWindow });
  assert.equal(ghostWindow(at("?in=ghost", window)), window);
  for (const page of [
    undefined,
    at("?in=ghost"),
    at("", window),
    at("?in=browser", window),
    at("?in=ghost", {}),
    at("?in=ghost", { say: () => {} }),
    at("?in=ghost", { say: "no", listen: () => {} }),
  ])
    assert.equal(ghostWindow(page), null);
  // And here, where there is no window at all.
  assert.equal(ghostWindow(), null);
  assert.equal(windowLook(), null);
});

test("it says hello first, then how it stands, and the same thing only once", () => {
  const { window, said, listening } = ghost();
  const page = client(null, { name: "connecting" });
  const leave = joinWindow(page.joined, window);
  assert.deepEqual(said, [
    { type: "hello", features: ["look", "show", "pair", "forget"] },
    {
      type: "state",
      link: "connecting",
      host: { id: "computer", name: "studio" },
      chat: null,
      waiting: [],
    },
  ]);
  page.set({ look: { appearance: "dark" } });
  page.set({});
  assert.equal(said.length, 2);
  page.set({ opening: "c1" });
  assert.equal(said.at(-1)?.chat, "c1");
  page.set({ opening: null, chat: { id: "c2", transcript: {} } });
  assert.equal(said.at(-1)?.chat, "c2");
  leave();
  assert.equal(listening(), 0);
  assert.equal(page.listening(), 0);
});

test("every way a connection stands has a word", () => {
  const { window, said } = ghost();
  const page = client(null, { name: "connecting" });
  joinWindow(page.joined, window);
  const link = (patch: object) => {
    page.set(patch);
    const { link, why } = said.at(-1) ?? {};
    return why === undefined ? link : `${link} ${why}`;
  };
  assert.equal(link({ phase: { name: "away" } }), "away");
  assert.equal(link({ phase: { name: "away" }, held: "signed_out" }), "signed_out");
  assert.equal(link({ phase: { name: "away" }, held: "paused" }), "paused");
  assert.equal(link({ phase: READY, held: null, ...chats([]) }), "ready");
  for (const why of ["incomplete", "spent", "version", "elsewhere", "removed", "refused"])
    assert.equal(
      link({ phase: { name: "ended", reason: "words", why }, host: null }),
      `ended ${why}`,
    );
  assert.equal(said.at(-1)?.host, null);
  assert.equal(link({ phase: { name: "empty" } }), "empty");
});

test("a chat that waits is told with what it waits for, and no word of it", async () => {
  const { window, said, states } = ghost();
  const page = client([chat("a", true), chat("b", false), chat("c", true, 1, true)], READY);
  joinWindow(page.joined, window);
  // It counts at once, and the window rings when the page knows what for.
  assert.deepEqual(states().at(-1)?.waiting, [{ chat: "a", agent: "Codex", kind: "reading" }]);
  assert.deepEqual(
    page.reads.map((read) => read.id),
    ["a"],
  );
  page.reads[0]?.answer(asks("execute"));
  await settled();
  assert.deepEqual(states().at(-1)?.waiting, [{ chat: "a", agent: "Codex", kind: "command" }]);
  assert.equal(page.reads.length, 1);

  // A second one, and the first one's next request.
  page.set(chats([chat("a", true, 2), chat("b", true)]));
  assert.deepEqual(states().at(-1)?.waiting, [
    { chat: "a", agent: "Codex", kind: "command" },
    { chat: "b", agent: "Codex", kind: "reading" },
  ]);
  page.reads[1]?.answer(questions("select"));
  await settled();
  page.reads[2]?.answer(asks("edit"));
  await settled();
  assert.deepEqual(states().at(-1)?.waiting, [
    { chat: "a", agent: "Codex", kind: "question" },
    { chat: "b", agent: "Codex", kind: "edit" },
  ]);

  // Answered: it is gone at once, and read again when it waits again.
  page.set(chats([chat("a", false, 3), chat("b", true)]));
  assert.deepEqual(states().at(-1)?.waiting, [{ chat: "b", agent: "Codex", kind: "edit" }]);
  page.set(chats([chat("a", true, 4), chat("b", true)]));
  assert.equal(page.reads.length, 4);

  const words = JSON.stringify(said);
  assert.ok(!words.includes("secret"), words);
});

test("a computer is up once its chats are read, so its first list has all that waits", async () => {
  const { window, said, states } = ghost();
  const page = client(null, READY);
  joinWindow(page.joined, window);
  assert.equal(said.at(-1)?.link, "connecting");
  page.set(chats([chat("a", true), chat("b", true)]));
  const first = states().find((message) => message.link === "ready");
  assert.deepEqual(first?.waiting, [
    { chat: "a", agent: "Codex", kind: "reading" },
    { chat: "b", agent: "Codex", kind: "reading" },
  ]);
});

test("a connection that comes back asks for nothing it knows", async () => {
  const { window, states } = ghost();
  const page = client([chat("a", true)], READY);
  joinWindow(page.joined, window);
  page.reads[0]?.answer(asks("fetch"));
  await settled();
  page.set({ phase: { name: "away" } });
  assert.deepEqual(states().at(-1)?.waiting, []);
  page.set({ phase: READY });
  assert.deepEqual(states().at(-1)?.waiting, [{ chat: "a", agent: "Codex", kind: "fetch" }]);
  assert.equal(page.reads.length, 1);

  // One that goes in the middle of a reading is read once it is back.
  page.set(chats([chat("a", true), chat("b", true)]));
  assert.equal(page.reads.length, 2);
  page.set({ phase: { name: "connecting" } });
  page.reads[1]?.fail();
  await settled();
  page.set({ phase: READY });
  assert.deepEqual(
    page.reads.map((read) => read.id),
    ["a", "b", "b"],
  );
});

test("a chat whose requests cannot be read in time is told all the same", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { window, states } = ghost();
  const page = client([chat("a", true), chat("b", true)], READY);
  joinWindow(page.joined, window);
  t.mock.timers.tick(3_000);
  await settled();
  assert.deepEqual(states().at(-1)?.waiting, [
    { chat: "a", agent: "Codex" },
    { chat: "b", agent: "Codex", kind: "reading" },
  ]);
  page.reads[1]?.fail();
  await settled();
  assert.deepEqual(states().at(-1)?.waiting, [
    { chat: "a", agent: "Codex" },
    { chat: "b", agent: "Codex" },
  ]);
});

test("the kinds of request", () => {
  const kinds: [string | null, string][] = [
    ["execute", "command"],
    ["edit", "edit"],
    ["delete", "edit"],
    ["move", "edit"],
    ["read", "read"],
    ["search", "read"],
    ["fetch", "fetch"],
    ["switch_mode", "plan"],
    ["think", "permission"],
    ["other", "permission"],
    [null, "permission"],
  ];
  for (const [tool, kind] of kinds) assert.equal(waitsFor(asks(tool)), kind);
  for (const prompt of ["confirm", "select", "input", "questions", "form", "link"])
    assert.equal(waitsFor(questions(prompt)), "question");
  assert.equal(waitsFor(questions("notify")), null);
  assert.equal(waitsFor(asks("execute", true)), null);
});

test("it does what the window asks, and passes over what it does not know", async () => {
  const { window, said, hear } = ghost();
  const page = client([], READY);
  joinWindow(page.joined, window);
  for (const odd of [null, 1, "show", {}, { type: "run" }, { type: "pair" }, { type: "look" }])
    hear(odd);
  assert.deepEqual(page.calls, []);

  hear({ type: "look", look: "light" });
  assert.equal(windowLook(), "light");
  hear({ type: "look", look: "aurora" });
  assert.equal(windowLook(), "light");
  hear({ type: "show", chat: "c1" });
  hear({ type: "show", chat: null });
  hear({ type: "pair", link: "a.b.c", name: "laptop" });
  hear({ type: "wake" });
  hear({ type: "forget" });
  await settled();
  assert.deepEqual(page.calls, [
    ["follow", "c1"],
    ["close"],
    ["pair", "a.b.c", "laptop"],
    ["wake"],
    ["forget"],
  ]);
  assert.deepEqual(said.at(-1), { type: "forgotten", told: true });

  // A pairing that is over is tried again with the computer it was with.
  page.calls.length = 0;
  page.set({ phase: { name: "ended", reason: "words", why: "elsewhere", refused: "computer" } });
  hear({ type: "wake" });
  page.set({
    phase: { name: "ended", reason: "words", why: "version" },
    hosts: [{ hostId: "computer" }],
  });
  hear({ type: "wake" });
  assert.deepEqual(page.calls, [
    ["use", "computer"],
    ["use", "computer"],
  ]);
});
