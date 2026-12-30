import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteBot, RemoteBotAsk, RemoteBotCard, RemoteStatus } from "../bindings";
import { type Refusal, Refusals } from "./botRefusal";

const NOW = new Date(2026, 11, 30, 14, 22).getTime();
const CLIENT = { name: "Grok Bot", site: "", proven: false };
const OVER = "That question is over. Ask your bot to sign in again.";
const AWAY = "The relay did not answer.";

const askNo = (id: string, client = CLIENT): RemoteBotAsk => ({
  id,
  number: "48",
  client,
  by_code: false,
  asked_at: NOW,
});

const link = (id: string, more: Partial<RemoteBot> = {}): RemoteBot =>
  ({
    id,
    name: "Grok Bot",
    kind: "grok",
    created_at: NOW - 1000,
    client: null,
    ...more,
  }) as RemoteBot;

type Call = "status" | "yes" | "no" | "close" | "remove";

/**
 * The computer as the card finds it: one card, one question on it, and what it answers. A question
 * is answered once; a refused one leaves its address alive; closing the card ends that, and leaves
 * a link that was approved.
 */
function computer({
  code = "k7m2-9qd4",
  bots = [link("bot-old")],
}: {
  readonly code?: string;
  readonly bots?: readonly RemoteBot[];
} = {}) {
  const ask = askNo("ask-1");
  const calls: string[] = [];
  /** What fails, and why. */
  const fails = new Map<Call, string>();
  /** What does not come back before it is let go. */
  const held = new Map<Call, Promise<void>>();
  let made = 1;
  let status = {
    enabled: true,
    bots: [...bots],
    card: {
      kind: "grok",
      code,
      address: `https://onghost.dev/mcp/${code}`,
      expires_at: NOW + 600_000,
      state: { state: "asked", ask },
    },
  } as unknown as RemoteStatus;
  const now = () => structuredClone(status);
  const set = (more: Partial<RemoteStatus>) => {
    status = { ...status, ...more };
    return now();
  };
  const move = (state: RemoteBotCard["state"]) =>
    set({ card: status.card ? { ...status.card, state } : null });
  const does = async (call: Call, name: string, action: () => RemoteStatus) => {
    calls.push(name);
    await held.get(call);
    const why = fails.get(call);
    if (why !== undefined) throw new Error(why);
    return action();
  };
  const asked = (id: string) => {
    const state = status.card?.state;
    if (state?.state !== "asked" || state.ask.id !== id) throw new Error(OVER);
    return state.ask;
  };
  /** Somebody says yes: here, or on the phone. */
  const yes = (replaces: string | null = null, renews: string | null = null) => {
    const { client } = asked("ask-1");
    made += 1;
    const id = renews ?? `bot-${made}`;
    set({
      bots: [
        ...status.bots.filter((bot) => bot.id !== replaces && bot.id !== renews),
        link(id, { client, created_at: renews ? NOW - 1000 : NOW + 500 }),
      ],
    });
    return move({ state: "approved", bot: id });
  };
  return {
    calls,
    fails,
    held,
    now,
    set,
    move,
    yes,
    ids: () => status.bots.map((bot) => bot.id),
    api: {
      status: () => does("status", "status", now),
      answerBotAsk: (id: string, approve: boolean, _rights: unknown, replaces: string | null) =>
        does(approve ? "yes" : "no", `${approve ? "yes" : "no"}:${id}`, () => {
          asked(id);
          return approve ? yes(replaces) : move({ state: "refused" });
        }),
      closeBotCard: () => does("close", "close", () => set({ card: null })),
      removeBot: (id: string) =>
        does("remove", `remove:${id}`, () =>
          set({ bots: status.bots.filter((bot) => bot.id !== id) }),
        ),
    },
  };
}

/** A promise that is let go by hand. */
function gate() {
  let open = () => {};
  const shut = new Promise<void>((done) => {
    open = done;
  });
  return { shut, open };
}

/** Every step that can be made without anybody else's doing. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const only = (store: Refusals): Refusal => {
  expect(store.all()).toHaveLength(1);
  return store.all()[0] as Refusal;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a no to a program that asks to be linked", () => {
  it("refuses the question, and leaves its address to the card", async () => {
    const { api, calls, now } = computer();
    const store = new Refusals();
    store.refuse({ api, status: now(), strange: false });
    expect(only(store)).toMatchObject({ stage: "ending", kind: "grok", code: "k7m2-9qd4" });
    expect(store.has("ask-1")).toBe(true);
    expect(store.has("ask-2")).toBe(false);
    await settle();
    expect(calls).toEqual(["no:ask-1"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: false, link: null, why: null });
  });

  it("ends the address too where the number was another one", async () => {
    const { api, calls, now } = computer();
    const store = new Refusals();
    store.refuse({ api, status: now(), strange: true });
    await settle();
    // A question that was refused can be followed by another at the same address.
    expect(calls).toEqual(["no:ask-1", "close"]);
    expect(now().card).toBeNull();
    expect(only(store).stage).toBe("ended");
  });

  it("claims nothing before the last of it came back", async () => {
    const { api, held, now } = computer();
    const store = new Refusals();
    const stages: string[] = [];
    store.subscribe(() => stages.push(only(store).stage));
    const no = gate();
    const close = gate();
    held.set("no", no.shut);
    held.set("close", close.shut);
    store.refuse({ api, status: now(), strange: true });
    await vi.advanceTimersByTimeAsync(60_000);
    no.open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(new Set(stages)).toEqual(new Set(["ending"]));
    close.open();
    await settle();
    expect(only(store).stage).toBe("ended");
  });

  it("refuses nothing where nothing is asked", async () => {
    const { api, calls, now, move } = computer();
    const store = new Refusals();
    move({ state: "waiting" });
    store.refuse({ api, status: now(), strange: true });
    await settle();
    expect(calls).toEqual([]);
    expect(store.all()).toEqual([]);
  });
});

describe("a no after a yes", () => {
  it("waits for the yes under way, and takes back the link it made", async () => {
    const it = computer();
    const store = new Refusals();
    const yes = gate();
    it.held.set("yes", yes.shut);
    const status = it.now();
    const after = it.api.answerBotAsk("ask-1", true, null, null);
    store.refuse({ api: it.api, status, strange: true, after });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(it.calls).toEqual(["yes:ask-1"]);
    expect(only(store).stage).toBe("ending");
    yes.open();
    await settle();
    expect(it.calls).toEqual(["yes:ask-1", "no:ask-1", "status", "close", "remove:bot-2"]);
    expect(it.ids()).toEqual(["bot-old"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: true, lost: false, link: null });
  });

  it("takes it back also where the number was right and only the answer changed", async () => {
    const it = computer();
    const store = new Refusals();
    const after = it.api.answerBotAsk("ask-1", true, null, null);
    store.refuse({ api: it.api, status: it.now(), strange: false, after });
    await settle();
    expect(it.ids()).toEqual(["bot-old"]);
    // A card that came to a link which is gone is of no use to anybody.
    expect(it.now().card).toBeNull();
    expect(only(store)).toMatchObject({ stage: "ended", undone: true });
  });

  it("finds the link of a yes that failed on its way back", async () => {
    const it = computer();
    const store = new Refusals();
    const status = it.now();
    const after = it.api.answerBotAsk("ask-1", true, null, null).then(() => {
      throw new Error(AWAY);
    });
    store.refuse({ api: it.api, status, strange: true, after });
    await settle();
    expect(it.ids()).toEqual(["bot-old"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: true });
  });

  it("takes back what was approved on the phone meanwhile", async () => {
    const it = computer();
    const store = new Refusals();
    const status = it.now();
    it.yes();
    store.refuse({ api: it.api, status, strange: true });
    await settle();
    expect(it.calls).toEqual(["no:ask-1", "status", "close", "remove:bot-2"]);
    expect(it.ids()).toEqual(["bot-old"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: true });
  });

  it("finds a yes that slipped in just before the address ended", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("no", AWAY);
    const status = it.now();
    const close = gate();
    it.held.set("close", close.shut);
    store.refuse({ api: it.api, status, strange: true });
    await settle();
    expect(it.calls).toEqual(["no:ask-1", "status", "close"]);
    it.yes();
    close.open();
    await settle();
    expect(it.ids()).toEqual(["bot-old"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: true });
  });

  it("says that the link it took the place of is gone with it", async () => {
    const it = computer({ bots: [link("bot-old"), link("bot-other")] });
    const store = new Refusals();
    const after = it.api.answerBotAsk("ask-1", true, null, "bot-old");
    store.refuse({ api: it.api, status: it.now(), strange: true, after });
    await settle();
    expect(it.ids()).toEqual(["bot-other"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: true, lost: true });
  });

  it("takes back a link that was made new for the one who asked", async () => {
    // Who signs in again at a linked bot's address gets that bot's own link.
    const it = computer({ bots: [link("bot-old", { client: CLIENT }), link("bot-other")] });
    const store = new Refusals();
    const status = it.now();
    it.yes(null, "bot-old");
    store.refuse({ api: it.api, status, strange: true });
    await settle();
    expect(it.ids()).toEqual(["bot-other"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: true, lost: true });
  });

  it("leaves every link alone that nobody made for this question", async () => {
    const it = computer({
      bots: [
        // The same program, linked by the time this one was answered.
        link("bot-before", { client: CLIENT, created_at: NOW + 1 }),
        link("bot-old"),
      ],
    });
    const store = new Refusals();
    const status = it.now();
    // Its time ran out. Meanwhile something else was linked, and a link from before it was heard of.
    it.move({ state: "waiting" });
    it.set({
      bots: [
        ...it.now().bots,
        link("bot-new", { created_at: NOW + 1, client: { ...CLIENT, name: "Muse" } }),
        link("bot-late", { created_at: NOW - 1, client: CLIENT }),
      ],
    });
    store.refuse({ api: it.api, status, strange: true });
    await settle();
    expect(it.calls).toEqual(["no:ask-1", "status", "close"]);
    expect(it.ids()).toEqual(["bot-before", "bot-old", "bot-new", "bot-late"]);
    expect(only(store)).toMatchObject({ stage: "ended", undone: false, lost: false });
  });

  it("keeps a bot whose card stood at its link before the question, once that is refused", async () => {
    const it = computer({ bots: [link("bot-old")] });
    const store = new Refusals();
    // The card goes back to where it was.
    const api = {
      ...it.api,
      answerBotAsk: async (id: string) => {
        it.calls.push(`no:${id}`);
        return it.move({ state: "linked", bot: "bot-old" });
      },
    };
    store.refuse({ api, status: it.now(), strange: false });
    await settle();
    expect(it.calls).toEqual(["no:ask-1"]);
    expect(it.ids()).toEqual(["bot-old"]);
    expect(only(store).stage).toBe("ended");
  });
});

describe("a no that does not work", () => {
  it("says what is so, and is tried again until it is", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("no", AWAY).set("close", AWAY);
    store.refuse({ api: it.api, status: it.now(), strange: true });
    await settle();
    expect(it.calls).toEqual(["no:ask-1", "status", "close"]);
    expect(only(store)).toMatchObject({
      stage: "failed",
      until: NOW + 600_000,
      link: null,
      why: AWAY,
    });
    // By itself, and later each time.
    await vi.advanceTimersByTimeAsync(1999);
    expect(it.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(it.calls).toHaveLength(6);
    expect(only(store).stage).toBe("failed");
    await vi.advanceTimersByTimeAsync(4999);
    expect(it.calls).toHaveLength(6);
    it.fails.clear();
    await vi.advanceTimersByTimeAsync(1);
    expect(only(store)).toMatchObject({ stage: "ended", why: null });
    expect(it.now().card).toBeNull();
    const calls = it.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(it.calls).toHaveLength(calls);
  });

  it("is not said to be so while the question still stands", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("no", AWAY);
    store.refuse({ api: it.api, status: it.now(), strange: false });
    await settle();
    // Only the question was refused, so nothing else is touched for it.
    expect(it.calls).toEqual(["no:ask-1", "status"]);
    expect(only(store)).toMatchObject({ stage: "failed", link: null, why: AWAY });
    it.fails.clear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(only(store)).toMatchObject({ stage: "ended", why: null });
    expect(it.now().card?.state.state).toBe("refused");
  });

  it("does not take a refused question for the end of its address", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("close", AWAY);
    store.refuse({ api: it.api, status: it.now(), strange: true });
    await settle();
    // The question is refused, and yet whoever has the address can ask again.
    expect(it.now().card?.state.state).toBe("refused");
    expect(only(store)).toMatchObject({ stage: "failed", why: AWAY });
    // Once its time is over nobody can, whether it was closed or not.
    vi.setSystemTime(NOW + 600_001);
    store.again("ask-1");
    await settle();
    expect(only(store).stage).toBe("ended");
  });

  it("is tried at once when its person asks for it", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("no", AWAY).set("close", AWAY);
    store.refuse({ api: it.api, status: it.now(), strange: true });
    await settle();
    const close = gate();
    it.fails.clear();
    it.held.set("close", close.shut);
    store.again("ask-1");
    // The card goes on saying what is so while it is tried.
    expect(only(store)).toMatchObject({ stage: "failed", again: true });
    await settle();
    expect(only(store)).toMatchObject({ stage: "failed", again: true });
    close.open();
    await settle();
    expect(only(store)).toMatchObject({ stage: "ended", again: false });
    // There is nothing left to try.
    const calls = it.calls.length;
    store.again("ask-1");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(it.calls).toHaveLength(calls);
  });

  it("names a link that is still there, and never says that nothing was linked", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("remove", AWAY);
    const after = it.api.answerBotAsk("ask-1", true, null, null);
    store.refuse({ api: it.api, status: it.now(), strange: true, after });
    await settle();
    expect(it.ids()).toEqual(["bot-old", "bot-2"]);
    expect(only(store)).toMatchObject({ stage: "failed", link: "bot-2", undone: false, why: AWAY });
    // The address is over by now. The link is not, and is what is tried again.
    it.calls.length = 0;
    it.fails.clear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(it.calls).toEqual(["status", "remove:bot-2"]);
    expect(only(store)).toMatchObject({ stage: "ended", link: null, undone: true });
  });

  it("takes the link back also where the address cannot be ended", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("close", AWAY);
    const after = it.api.answerBotAsk("ask-1", true, null, null);
    store.refuse({ api: it.api, status: it.now(), strange: true, after });
    await settle();
    expect(it.ids()).toEqual(["bot-old"]);
    expect(only(store)).toMatchObject({ stage: "failed", link: null, why: AWAY });
  });

  it("does not guess where the computer says nothing at all", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("no", AWAY).set("status", "Ghost is starting.");
    store.refuse({ api: it.api, status: it.now(), strange: true });
    await settle();
    expect(only(store)).toMatchObject({ stage: "failed", why: AWAY });
  });
});

describe("a no beside other things", () => {
  it("ends the address too when that is said while the question is being refused", async () => {
    const it = computer();
    const store = new Refusals();
    const no = gate();
    it.held.set("no", no.shut);
    store.refuse({ api: it.api, status: it.now(), strange: false });
    await settle();
    expect(it.calls).toEqual(["no:ask-1"]);
    store.refuse({ api: it.api, status: it.now(), strange: true });
    // Said again it is the same no.
    store.refuse({ api: it.api, status: it.now(), strange: false });
    no.open();
    await settle();
    expect(only(store)).toMatchObject({ stage: "ended", strange: true });
    expect(it.calls.filter((call) => call === "no:ask-1")).toHaveLength(1);
    expect(it.now().card).toBeNull();
  });

  it("never touches a card that took the place of its own", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("no", AWAY).set("close", AWAY);
    store.refuse({ api: it.api, status: it.now(), strange: true });
    await settle();
    it.fails.clear();
    const next = {
      ...it.now().card,
      kind: "muse",
      code: "x4f8-t2hv",
      state: { state: "waiting" },
    } as RemoteBotCard;
    it.set({ card: next });
    it.calls.length = 0;
    await vi.advanceTimersByTimeAsync(2000);
    // A new card ended the address of the one before.
    expect(it.calls).toEqual(["no:ask-1", "status"]);
    expect(it.now().card?.code).toBe("x4f8-t2hv");
    expect(only(store).stage).toBe("ended");
  });

  it("asks for no end of the address that everybody has", async () => {
    const it = computer({ code: "" });
    const store = new Refusals();
    store.refuse({ api: it.api, status: it.now(), strange: true });
    await settle();
    expect(it.calls).toEqual(["no:ask-1"]);
    expect(only(store).stage).toBe("ended");
  });

  it("goes on without anybody who looks, and tells whoever waits for it", async () => {
    const it = computer();
    const store = new Refusals();
    it.fails.set("close", AWAY);
    const heard: (string | undefined)[] = [];
    const stop = store.subscribe(() => {});
    store.refuse({
      api: it.api,
      status: it.now(),
      strange: true,
      heard: (status) => heard.push(status.card?.state.state),
    });
    stop();
    const ended = vi.fn();
    void store.ended("ask-1").then(ended);
    await settle();
    expect(ended).not.toHaveBeenCalled();
    it.fails.clear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(ended).toHaveBeenCalledOnce();
    expect(heard).toEqual(["refused", "refused", undefined]);
    // Of a question nobody refused there is nothing to wait for.
    await store.ended("ask-9");
  });
});
