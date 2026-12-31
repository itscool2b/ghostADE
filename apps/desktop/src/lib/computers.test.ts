import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerState, ComputersEvent, ComputerTarget, OtherComputer } from "../bindings";
import {
  advice,
  type ComputersApi,
  ComputersStore,
  halted,
  isLost,
  needsYou,
  showsPage,
  standing,
  waitsThere,
} from "./computers";

const look = vi.hoisted(() => ({ dark: false, changed: new Set<() => void>() }));
vi.mock("./appearance", () => ({
  getResolvedAppearance: () => (look.dark ? "dark" : "light"),
  subscribeAppearance: (listener: () => void) => {
    look.changed.add(listener);
    return () => look.changed.delete(listener);
  },
}));

const STATES: readonly ComputerState[] = [
  "asleep",
  "opening",
  "connecting",
  "ready",
  "away",
  "signed_out",
  "paused",
  "elsewhere",
  "removed",
  "version",
  "unpaired",
  "unreached",
  "stopped",
  "quiet",
];

const studio = (change: Partial<OtherComputer> = {}): OtherComputer => ({
  id: "studio",
  name: "studio",
  state: "ready",
  seen_at: 1_000,
  open: true,
  chat: null,
  waiting: [],
  ...change,
});

/** Rust, as far as the window sees it. */
function shell(computers: OtherComputer[] = []) {
  const held = {
    computers,
    target: null as ComputerTarget | null,
    hear: (_event: ComputersEvent) => {},
    asked: [] as string[],
  };
  const note = <T>(what: string, answer: T): Promise<T> => {
    held.asked.push(what);
    return Promise.resolve(answer);
  };
  const api: ComputersApi = {
    list: () => note("list", { unavailable: null, computers: held.computers }),
    add: (link) => {
      held.computers = [...held.computers, studio()];
      return note(`add ${link}`, studio());
    },
    cancelAdd: () => note("cancel", undefined),
    show: () => note("show", undefined),
    place: () => note("place", undefined),
    picture: () => note("picture", null),
    focus: () => note("focus", undefined),
    takeKeyboard: () => note("keyboard", undefined),
    look: (dark) => note(dark ? "dark" : "light", undefined),
    remove: (id) => {
      held.computers = held.computers.filter((one) => one.id !== id);
      return note(`remove ${id}`, { told: true });
    },
    takeNavigation: () => {
      const { target } = held;
      held.target = null;
      return note("navigation", target);
    },
    listen: (hear) => {
      held.hear = hear;
      return note("listen", undefined);
    },
  };
  return { held, api };
}

const settled = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  look.dark = false;
  look.changed.clear();
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

describe("the other computers", () => {
  it("cost one question while there is none", async () => {
    const { held, api } = shell();
    const store = new ComputersStore(api);
    expect(store.getSnapshot().computers).toBeNull();
    await Promise.all([store.read(), store.read()]);
    await store.read();
    expect(store.getSnapshot().computers).toEqual([]);
    expect(held.asked).toEqual(["list"]);
    expect(look.changed.size).toBe(0);
  });

  it("are followed from the first one on, in this window's look", async () => {
    look.dark = true;
    const { held, api } = shell([studio()]);
    const store = new ComputersStore(api);
    const drawn = vi.fn();
    store.subscribe(drawn);
    await store.read();
    expect(held.asked).toEqual(["list", "dark", "listen", "list", "navigation"]);
    drawn.mockClear();
    held.hear({ type: "changed", computers: [studio({ state: "away" })] });
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().computers?.[0]?.state).toBe("away");
    look.dark = false;
    for (const changed of look.changed) changed();
    expect(held.asked.at(-1)).toBe("light");
  });

  it("are listened to before one is added, and read again once it is", async () => {
    const { held, api } = shell();
    const store = new ComputersStore(api);
    await store.read();
    held.asked.length = 0;
    expect((await store.add("a link")).name).toBe("studio");
    expect(held.asked).toEqual(["light", "listen", "list", "navigation", "add a link", "list"]);
    expect(store.getSnapshot().computers).toHaveLength(1);
    expect(await store.remove("studio")).toBe(true);
    expect(store.getSnapshot().computers).toEqual([]);
  });

  it("say why their list could not be read, and count as none", async () => {
    const { api } = shell();
    const store = new ComputersStore({ ...api, list: () => Promise.reject(new Error("Busy.")) });
    await store.read();
    expect(store.getSnapshot()).toEqual({ computers: [], unavailable: null, failed: "Busy." });
  });

  it("lead to a chat there once, as its notification is pressed or the window comes back", async () => {
    const { held, api } = shell([studio()]);
    const store = new ComputersStore(api);
    const opened = vi.fn();
    const stop = store.onOpen(opened);
    held.target = { computer: "studio", chat: "a" };
    await store.read();
    expect(opened.mock.calls).toEqual([[{ computer: "studio", chat: "a" }]]);
    held.target = { computer: "studio", chat: "b" };
    held.hear({ type: "open" });
    held.hear({ type: "open" });
    await settled();
    expect(opened).toHaveBeenCalledTimes(2);
    held.target = { computer: "studio", chat: "c" };
    window.dispatchEvent(new Event("focus"));
    await settled();
    expect(opened).toHaveBeenLastCalledWith({ computer: "studio", chat: "c" });
    stop();
    held.target = { computer: "studio", chat: "d" };
    held.hear({ type: "open" });
    await settled();
    expect(opened).toHaveBeenCalledTimes(3);
  });

  it("hand back the shortcuts that are Ghost's own", async () => {
    const pressed: KeyboardEventInit[] = [];
    vi.stubGlobal(
      "KeyboardEvent",
      class {
        constructor(
          readonly type: string,
          readonly init: KeyboardEventInit,
        ) {}
      },
    );
    const body = { dispatchEvent: ({ init }: { init: KeyboardEventInit }) => pressed.push(init) };
    const root = { dataset: { os: "windows" } };
    vi.stubGlobal("document", { body, documentElement: root });
    const { held, api } = shell([studio()]);
    await new ComputersStore(api).read();
    held.hear({ type: "key", key: "k" });
    root.dataset.os = "macos";
    held.hear({ type: "key", key: "1" });
    expect(pressed.map(({ key, ctrlKey, metaKey }) => ({ key, ctrlKey, metaKey }))).toEqual([
      { key: "k", ctrlKey: true, metaKey: false },
      { key: "1", ctrlKey: false, metaKey: true },
    ]);
  });
});

describe("how a computer stands", () => {
  it("is said for every state: by its page, or here with what to do", () => {
    for (const state of STATES) {
      const computer = studio({ state });
      expect(standing(computer, 2_000).words, state).not.toBe("");
      const halt = halted(computer);
      const comes = state === "asleep" || state === "opening";
      expect([showsPage(computer), halt !== null, comes].filter(Boolean), state).toHaveLength(1);
      if (halt) {
        expect(halt.title, state).not.toMatch(/\.$/);
        expect(halt.help, state).toMatch(/\.$/);
        expect(halt.remedies.length, state).toBeGreaterThan(0);
      }
    }
  });

  it("comes with what to do in Settings, unless it will come by itself", () => {
    const quiet: readonly ComputerState[] = ["asleep", "opening", "connecting", "ready", "quiet"];
    for (const state of STATES) {
      const help = advice(studio({ state }));
      if (quiet.includes(state)) expect(help, state).toBeNull();
      else expect(help, state).toMatch(/\.$/);
    }
  });

  it("is lost only where a person has to do something about it here", () => {
    expect(STATES.filter((state) => isLost({ state }))).toEqual([
      "removed",
      "version",
      "unpaired",
      "stopped",
    ]);
  });

  it("never shows a page that has not come yet", () => {
    expect(showsPage(studio({ open: false }))).toBe(false);
  });

  it("says when it was last there only while it is not", () => {
    const now = 1_000 + 3 * 60_000;
    expect(standing(studio({ state: "away" }), now).words).toBe(
      "Not reachable · Last seen 3 min ago",
    );
    expect(standing(studio({ state: "asleep", seen_at: null }), now).words).toBe(
      "Connects when you open it",
    );
    expect(standing(studio(), now)).toEqual({ tone: "green", words: "Connected now" });
  });
});

describe("what waits there", () => {
  const waiting = (count: number, since = 7) =>
    Array.from({ length: count }, (_, at) => ({
      chat: `chat-${at}`,
      text: "Codex wants to run a command",
      since,
    }));

  it("names the computer, and what the agent wants", () => {
    const [row] = waitsThere([studio({ waiting: waiting(1) })]);
    expect(row).toEqual({
      key: "computer:studio:chat-0:7",
      title: "On studio: Codex wants to run a command",
      target: { computer: "studio", chat: "chat-0" },
    });
    expect(needsYou(studio({ waiting: waiting(1) }))).toBe("1 chat needs you");
    expect(needsYou(studio({ waiting: waiting(2) }))).toBe("2 chats need you");
    expect(needsYou(studio())).toBeNull();
  });

  it("is news again when a chat that was answered asks again", () => {
    const [first] = waitsThere([studio({ waiting: waiting(1, 7) })]);
    const [same] = waitsThere([studio({ waiting: waiting(1, 7) })]);
    const [next] = waitsThere([studio({ waiting: waiting(1, 9) })]);
    expect(same?.key).toBe(first?.key);
    expect(next?.key).not.toBe(first?.key);
  });

  it("is a few rows for each computer, never one row that stands for one", () => {
    expect(waitsThere([studio({ waiting: waiting(4) })])).toHaveLength(4);
    const many = waitsThere([studio({ waiting: waiting(30) }), studio({ id: "attic" })]);
    expect(many).toHaveLength(4);
    expect(many.at(-1)).toEqual({
      key: "computer:studio",
      title: "On studio: 27 more chats need you",
      target: { computer: "studio", chat: null },
    });
  });
});
