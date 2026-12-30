import { describe, expect, it } from "vitest";
import type { RemoteBotAsk, RemoteBotCard, RemoteBotCardState, RemoteStatus } from "../bindings";
import { type Drawn, drawnOn, type No, type NoApi, Noes, noStage, notSo } from "./botNo";

const NOW = new Date(2026, 11, 30, 14, 22).getTime();
const AWAY = "The relay did not answer.";

const asks = (id = "ask-1"): RemoteBotAsk => ({
  id,
  number: "48",
  client: { name: "Grok Bot", site: "grok.com", proven: true },
  by_code: false,
  asked_at: NOW,
});

const card = (state: RemoteBotCardState, code = "k7m2-9qd4"): RemoteBotCard => ({
  kind: "grok",
  address: `https://onghost.dev/mcp/${code}`,
  code,
  expires_at: NOW + 600_000,
  state,
});

const has = (up: RemoteBotCard | null) => ({ card: up }) as RemoteStatus;
const REFUSED = has(card({ state: "refused" }));

/** The question as it stands on the screen. */
const drawn = (id = "ask-1"): Drawn => drawnOn(card({ state: "asked", ask: asks(id) })) as Drawn;

/** The computer: what it is asked for, and each answer when the test gives it. */
function computer() {
  const asked: {
    readonly what: string;
    readonly give: (status: RemoteStatus) => void;
    readonly fail: (why: unknown) => void;
  }[] = [];
  const answers = (what: string) =>
    new Promise<RemoteStatus>((give, fail) => {
      asked.push({ what, give, fail });
    });
  const api: NoApi = {
    answerBotAsk: (ask, approve) => answers(`${approve ? "yes" : "no"} to ${ask}`),
    closeBotCard: () => answers("close"),
  };
  /** The call number `at`, once it was made, whose answer is given. */
  const call = async (at: number) => {
    await expect.poll(() => asked.length).toBeGreaterThan(at);
    return asked[at] as (typeof asked)[number];
  };
  /** The computer does all of it: from the call number `at` on. */
  const does = async (at: number) => {
    (await call(at)).give(REFUSED);
    (await call(at + 1)).give(has(null));
  };
  return { api, call, does, calls: () => asked.map((one) => one.what) };
}

const only = (noes: Noes): No => {
  expect(noes.all()).toHaveLength(1);
  return noes.all()[0] as No;
};
const nobody = () => {};

describe("a no to a question", () => {
  it("is about the question that is drawn, with its card", () => {
    expect(drawn()).toEqual({
      ask: asks(),
      kind: "grok",
      code: "k7m2-9qd4",
      until: NOW + 600_000,
    });
    expect(drawnOn(card({ state: "waiting" }))).toBeNull();
    expect(drawnOn(null)).toBeNull();
  });

  it("goes out at once, and once however often it is said", () => {
    const { api, calls } = computer();
    const noes = new Noes();
    expect(noes.has("ask-1")).toBe(false);
    void noes.say(api, drawn(), true, nobody);
    // Nothing is waited for: the call is out before the press is over.
    expect(calls()).toEqual(["no to ask-1"]);
    expect(noes.has("ask-1")).toBe(true);
    void noes.say(api, drawn(), true, nobody);
    void noes.say(api, drawn(), false, nobody);
    expect(calls()).toHaveLength(1);
    expect(only(noes)).toMatchObject({ stage: "ending", strange: true, why: null });
  });

  it("is done only once the computer says so, and its address is ended", async () => {
    const { api, call, calls } = computer();
    const noes = new Noes();
    const stages: string[] = [];
    noes.subscribe(() => stages.push(only(noes).stage));
    const heard: RemoteStatus[] = [];
    const done = noes.say(api, drawn(), true, (status) => heard.push(status));
    expect(only(noes).stage).toBe("ending");
    (await call(0)).give(REFUSED);
    const close = await call(1);
    // Refused, and its address still works: nothing is said to be over yet.
    expect(stages).toEqual(["ending"]);
    close.give(has(null));
    expect(await done).toBe(true);
    expect(stages).toEqual(["ending", "ended"]);
    expect(heard).toEqual([REFUSED, has(null)]);
    expect(calls()).toEqual(["no to ask-1", "close"]);
  });

  it("is done by no other word than that it was refused, or that its time was over", async () => {
    const link = { bot: "bot-2" };
    const newer = { state: "something newer" } as unknown as RemoteBotCardState;
    for (const [up, done] of [
      [card({ state: "refused" }), true],
      [card({ state: "expired" }), true],
      // It has the question still, its address or a link.
      [card({ state: "asked", ask: asks() }), false],
      [card({ state: "waiting" }), false],
      [card({ state: "opening" }), false],
      [card({ state: "approved", ...link }), false],
      [card({ state: "linked", ...link }), false],
      // It says something else, or nothing of this question: that is no word of its being over.
      [card({ state: "failed", reason: "No." }), false],
      [card(newer), false],
      [null, false],
      [card({ state: "refused" }, "x4f8-t2hv"), false],
      [card({ state: "asked", ask: asks("ask-2") }), false],
    ] as const) {
      const { api, call, calls } = computer();
      const noes = new Noes();
      const said = noes.say(api, drawn(), false, nobody);
      (await call(0)).give(has(up));
      if (done) (await call(1)).give(has(null));
      const what = up ? `${up.state.state} on ${up.code}` : "no card";
      expect(await said, what).toBe(done);
      expect(only(noes), what).toMatchObject({ stage: done ? "ended" : "failed", address: false });
      expect(calls(), what).toHaveLength(done ? 2 : 1);
    }
  });

  it("is not done while its address could not be ended, whatever the card says of the question", async () => {
    const { api, call, does, calls } = computer();
    const noes = new Noes();
    const said = noes.say(api, drawn(), false, nobody);
    (await call(0)).give(REFUSED);
    (await call(1)).fail(new Error(AWAY));
    expect(await said).toBe(false);
    expect(only(noes)).toMatchObject({ stage: "failed", why: AWAY, address: true });
    expect(noStage(only(noes), REFUSED.card)).toBe("failed");
    expect(notSo(only(noes), REFUSED.card, "Grok Bot", NOW).title).toBe("This address still works");
    // Once more it is all of it, from the no on.
    noes.again(api, "ask-1", nobody);
    await does(2);
    await expect.poll(() => only(noes).stage).toBe("ended");
    expect(only(noes).address).toBe(false);
    expect(calls()).toEqual(["no to ask-1", "close", "no to ask-1", "close"]);
  });

  it("says why it is not done, and is the same call when it is said again", async () => {
    const { api, call, does, calls } = computer();
    const noes = new Noes();
    const first = noes.say(api, drawn(), true, nobody);
    (await call(0)).fail(new Error(AWAY));
    expect(await first).toBe(false);
    expect(only(noes)).toMatchObject({ stage: "failed", why: AWAY, again: false });

    noes.again(api, "ask-1", nobody);
    // It stays what it is until it is known to be done, and is asked for once at a time.
    expect(only(noes)).toMatchObject({ stage: "failed", why: AWAY, again: true });
    noes.again(api, "ask-1", nobody);
    expect(calls()).toEqual(["no to ask-1", "no to ask-1"]);
    (await call(1)).fail("not even an error");
    await expect.poll(() => only(noes).again).toBe(false);
    expect(only(noes)).toMatchObject({ stage: "failed", why: "Something went wrong." });

    noes.again(api, "ask-1", nobody);
    await does(2);
    await expect.poll(() => only(noes).stage).toBe("ended");
    expect(only(noes)).toMatchObject({ why: null, again: false, strange: true });
    // What is done is done, and what was never said is not said again.
    noes.again(api, "ask-1", nobody);
    noes.again(api, "ask-2", nobody);
    expect(calls()).toHaveLength(4);
  });

  it("takes in that the number was another one while it is on its way", async () => {
    const { api, does, calls } = computer();
    const noes = new Noes();
    const said = noes.say(api, drawn(), false, nobody);
    expect(await noes.say(api, drawn(), true, nobody)).toBe(false);
    expect(calls()).toHaveLength(1);
    expect(only(noes)).toMatchObject({ stage: "ending", strange: true });
    await does(0);
    await said;
    expect(only(noes)).toMatchObject({ stage: "ended", strange: true });
    expect(await noes.say(api, drawn(), false, nobody)).toBe(true);
    expect(only(noes).strange).toBe(true);
  });

  it("is kept for each question by itself, the last one first", async () => {
    const { api, does, calls } = computer();
    const noes = new Noes();
    void noes.say(api, drawn("ask-1"), false, nobody);
    const second = noes.say(api, drawn("ask-2"), true, nobody);
    expect(calls()).toEqual(["no to ask-1", "no to ask-2"]);
    await does(1);
    await second;
    expect(noes.all().map((no) => [no.ask.id, no.stage])).toEqual([
      ["ask-2", "ended"],
      ["ask-1", "ending"],
    ]);
  });

  it("tells nobody who went away", () => {
    const { api } = computer();
    const noes = new Noes();
    let told = 0;
    const stop = noes.subscribe(() => {
      told += 1;
    });
    void noes.say(api, drawn(), false, nobody);
    stop();
    void noes.say(api, drawn("ask-2"), false, nobody);
    expect(told).toBe(1);
  });
});

describe("what is so after a no", () => {
  const no = (more: Partial<No> = {}): No => ({
    ...drawn(),
    strange: true,
    stage: "failed",
    why: AWAY,
    address: false,
    again: false,
    ...more,
  });

  it("is what the computer says by now, where it could not do it before", () => {
    const refused = card({ state: "refused" });
    expect(noStage(no(), refused)).toBe("ended");
    expect(noStage(no(), card({ state: "expired" }))).toBe("ended");
    // Another card, or none, says nothing of it: that alone is no answer.
    expect(noStage(no(), card({ state: "refused" }, "x4f8-t2hv"))).toBe("failed");
    expect(noStage(no(), null)).toBe("failed");
    expect(noStage(no({ code: "" }), card({ state: "refused" }, ""))).toBe("failed");
    expect(noStage(no(), card({ state: "asked", ask: asks() }))).toBe("failed");
    expect(noStage(no(), card({ state: "failed", reason: "No." }))).toBe("failed");
    // One that is on its way is not done before its own answer.
    expect(noStage(no({ stage: "ending" }), refused)).toBe("ending");
    expect(noStage(no({ stage: "ended" }), null)).toBe("ended");
  });

  it("is said as it is: a link, an address with its time, or a question", () => {
    const open = card({ state: "asked", ask: asks() });
    const until = new Date(NOW + 600_000).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    const says = (one: No, up: RemoteBotCard | null, now = NOW) => notSo(one, up, "Grok Bot", now);
    expect(says(no(), open)).toEqual({
      title: "This address still works",
      words: `Ghost could not end it. This address works until ${until}. Nothing is linked unless you approve it.`,
    });
    for (const state of ["approved", "linked"] as const)
      expect(says(no(), card({ state, bot: "bot-2" })).title).toBe("Grok Bot is still linked");
    // Its time is over, it came by the address everybody has, or nobody said anything of another number.
    for (const said of [
      says(no(), open, NOW + 600_000),
      says(no({ code: "" }), open),
      says(no({ strange: false }), open),
    ])
      expect(said.title).toBe("It is not refused yet");
  });
});
