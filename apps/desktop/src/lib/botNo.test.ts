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
  const api: NoApi = {
    answerBotAsk: (ask, approve) =>
      new Promise((give, fail) => {
        asked.push({ what: `${approve ? "yes" : "no"} to ${ask}`, give, fail });
      }),
  };
  /** The call number `at`, whose answer is given. */
  const call = (at: number) => asked[at] as (typeof asked)[number];
  return { api, call, calls: () => asked.map((one) => one.what) };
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

  it("is done only once the computer says so", async () => {
    const { api, call } = computer();
    const noes = new Noes();
    const stages: string[] = [];
    noes.subscribe(() => stages.push(only(noes).stage));
    const heard: RemoteStatus[] = [];
    const done = noes.say(api, drawn(), true, (status) => heard.push(status));
    expect(only(noes).stage).toBe("ending");
    call(0).give(REFUSED);
    expect(await done).toBe(true);
    expect(stages).toEqual(["ending", "ended"]);
    expect(heard).toEqual([REFUSED]);
  });

  it("is not done where the answer itself still has the question, its address or a link", async () => {
    const link = { bot: "bot-2" };
    for (const [up, done] of [
      [card({ state: "asked", ask: asks() }), false],
      [card({ state: "approved", ...link }), false],
      [card({ state: "linked", ...link }), false],
      [card({ state: "waiting" }), false],
      [card({ state: "opening" }), false],
      [card({ state: "refused" }), true],
      [card({ state: "expired" }), true],
      [card({ state: "failed", reason: "No." }), true],
      [null, true],
      // What stands there by now is another card's: a new address, or somebody else's question.
      [card({ state: "waiting" }, "x4f8-t2hv"), true],
      [card({ state: "asked", ask: asks("ask-2") }, "x4f8-t2hv"), true],
    ] as const) {
      const { api, call } = computer();
      const noes = new Noes();
      const said = noes.say(api, drawn(), false, nobody);
      call(0).give(has(up));
      expect(await said, up?.state.state ?? "no card").toBe(done);
      expect(only(noes).stage).toBe(done ? "ended" : "failed");
    }
  });

  it("says why it is not done, and is the same call when it is said again", async () => {
    const { api, call, calls } = computer();
    const noes = new Noes();
    const first = noes.say(api, drawn(), true, nobody);
    call(0).fail(new Error(AWAY));
    expect(await first).toBe(false);
    expect(only(noes)).toMatchObject({ stage: "failed", why: AWAY, again: false });

    noes.again(api, "ask-1", nobody);
    // It stays what it is until it is known to be done, and is asked for once at a time.
    expect(only(noes)).toMatchObject({ stage: "failed", why: AWAY, again: true });
    noes.again(api, "ask-1", nobody);
    expect(calls()).toEqual(["no to ask-1", "no to ask-1"]);
    call(1).fail("not even an error");
    await expect.poll(() => only(noes).again).toBe(false);
    expect(only(noes)).toMatchObject({ stage: "failed", why: "Something went wrong." });

    noes.again(api, "ask-1", nobody);
    call(2).give(REFUSED);
    await expect.poll(() => only(noes).stage).toBe("ended");
    expect(only(noes)).toMatchObject({ why: null, again: false, strange: true });
    // What is done is done, and what was never said is not said again.
    noes.again(api, "ask-1", nobody);
    noes.again(api, "ask-2", nobody);
    expect(calls()).toHaveLength(3);
  });

  it("takes in that the number was another one while it is on its way", async () => {
    const { api, call, calls } = computer();
    const noes = new Noes();
    const said = noes.say(api, drawn(), false, nobody);
    expect(await noes.say(api, drawn(), true, nobody)).toBe(false);
    expect(calls()).toHaveLength(1);
    expect(only(noes)).toMatchObject({ stage: "ending", strange: true });
    call(0).give(REFUSED);
    await said;
    expect(only(noes)).toMatchObject({ stage: "ended", strange: true });
    expect(await noes.say(api, drawn(), false, nobody)).toBe(true);
    expect(only(noes).strange).toBe(true);
  });

  it("is kept for each question by itself, the last one first", async () => {
    const { api, call, calls } = computer();
    const noes = new Noes();
    void noes.say(api, drawn("ask-1"), false, nobody);
    const second = noes.say(api, drawn("ask-2"), true, nobody);
    expect(calls()).toEqual(["no to ask-1", "no to ask-2"]);
    call(1).give(has(card({ state: "refused" })));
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
