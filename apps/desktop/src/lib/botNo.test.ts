import { describe, expect, it } from "vitest";
import type {
  RemoteBotAsk,
  RemoteBotCard,
  RemoteBotCardState,
  RemoteBotQuestion,
  RemoteStatus,
} from "../bindings";
import {
  afterNo,
  type Drawn,
  drawnOn,
  type No,
  type NoApi,
  Noes,
  noStage,
  stillOpen,
} from "./botNo";

const NOW = new Date(2026, 11, 30, 14, 22).getTime();
const AWAY = "The relay did not answer.";

const asks = (id = "ask-1"): RemoteBotAsk => ({
  id,
  number: "48",
  client: { name: "Grok Bot", site: "grok.com", proven: true },
  by_code: false,
  asked_at: NOW,
});

const card = (state: RemoteBotCardState): RemoteBotCard => ({
  kind: "grok",
  address: "https://onghost.dev/mcp/k7m2-9qd4",
  code: "k7m2-9qd4",
  expires_at: NOW + 600_000,
  state,
});

/** What the computer says of the question, or of another one. */
const became = (state: string, more: Partial<RemoteBotQuestion> = {}): RemoteBotQuestion => ({
  ask: "ask-1",
  ...more,
  state: state as RemoteBotQuestion["state"],
});

const has = (...questions: RemoteBotQuestion[]) =>
  ({ card: null, questions }) as unknown as RemoteStatus;
const REFUSED = has(became("refused"));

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
  /** The computer does all of it: from the call number `at` on, for the question `ask`. */
  const does = async (at: number, ask = "ask-1") => {
    (await call(at)).give(has(became("refused", { ask })));
    (await call(at + 1)).give(REFUSED);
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
    close.give(has());
    expect(await done).toBe(true);
    expect(stages).toEqual(["ending", "ended"]);
    expect(heard).toEqual([REFUSED, has()]);
    expect(calls()).toEqual(["no to ask-1", "close"]);
  });

  it("is done by no other word than the computer's that nothing of that question is left", async () => {
    for (const [said, done] of [
      [[became("refused")], true],
      [[became("expired")], true],
      [[became("ended", { bot: "bot-2" })], true],
      // It has the question still, or a link, or is not through with that.
      [[became("open")], false],
      [[became("approved", { bot: "bot-2" })], false],
      [[became("ending", { bot: "bot-2", reason: AWAY })], false],
      // It says something this window does not know, or nothing of this question at all.
      [[became("something newer")], false],
      [[], false],
      [[became("refused", { ask: "ask-2" })], false],
      [[became("refused", { ask: "ask-2" }), became("approved")], false],
    ] as const) {
      const { api, call, calls } = computer();
      const noes = new Noes();
      const no = noes.say(api, drawn(), false, nobody);
      (await call(0)).give(has(...said));
      if (done) (await call(1)).give(has());
      const what = said.map((one) => `${one.ask} ${one.state}`).join(", ") || "nothing";
      expect(await no, what).toBe(done);
      expect(only(noes), what).toMatchObject({ stage: done ? "ended" : "failed", address: false });
      expect(calls(), what).toHaveLength(done ? 2 : 1);
    }
  });

  it("is not done while its address could not be ended, whatever is said of the question", async () => {
    const { api, call, does, calls } = computer();
    const noes = new Noes();
    const said = noes.say(api, drawn(), false, nobody);
    (await call(0)).give(REFUSED);
    (await call(1)).fail(new Error(AWAY));
    expect(await said).toBe(false);
    expect(only(noes)).toMatchObject({ stage: "failed", why: AWAY, address: true });
    expect(noStage(only(noes), became("refused"))).toBe("failed");
    expect(afterNo(only(noes), became("refused"), "Grok Bot", NOW)).toMatchObject({
      done: false,
      open: true,
      title: "This address still works",
    });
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
    await does(1, "ask-2");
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
    why: null,
    address: false,
    again: false,
    ...more,
  });

  it("is what the computer says by now, where it could not do it before", () => {
    for (const state of ["refused", "expired", "ended"])
      expect(noStage(no(), became(state)), state).toBe("ended");
    for (const state of ["open", "approved", "ending", "something newer"])
      expect(noStage(no(), became(state)), state).toBe("failed");
    // Silence is no answer.
    expect(noStage(no(), null)).toBe("failed");
    // One that is on its way is not done before its own answer, and one that is done stays done.
    expect(noStage(no({ stage: "ending" }), became("refused"))).toBe("ending");
    expect(noStage(no({ stage: "ended" }), null)).toBe("ended");
  });

  it("is something to be looked at while somebody could still come in by it", () => {
    for (const [one, question, open] of [
      [no({ stage: "ending" }), became("open"), true],
      [no({ stage: "ending" }), null, true],
      [no(), became("approved"), true],
      [no(), became("open"), true],
      [no(), null, true],
      // Nothing can be done with a link that is ending, and Ghost goes on by itself.
      [no(), became("ending"), false],
      [no(), became("ended"), false],
      [no({ stage: "ended" }), became("refused"), false],
    ] as const)
      expect(stillOpen(one, question), `${one.stage} ${question?.state}`).toBe(open);
  });

  const until = new Date(NOW + 600_000).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const ENDED = { stage: "ended" } as const;
  const STOP = "It was approved before Ghost could stop it";

  /*
   * What this window knows of the no, or nothing where it was said somewhere else; what the computer
   * says of the question; and what comes of it: whether it is done, whether somebody could still come
   * in, the title while it is not done, and how the words begin.
   */
  const SAID: readonly (readonly [
    No | null,
    RemoteBotQuestion | null,
    done: boolean,
    open: boolean,
    title: string | null,
    words: string,
  ])[] = [
    // Done, by the computer's own word.
    [
      no(ENDED),
      became("refused"),
      true,
      false,
      null,
      "Somebody else may have opened this address, so Ghost ended it. Nothing was linked.",
    ],
    [
      no({ ...ENDED, strange: false }),
      became("refused"),
      true,
      false,
      null,
      "You refused it. Nothing was linked.",
    ],
    [
      no({ strange: false }),
      became("expired"),
      true,
      false,
      null,
      "You refused it. Nothing was linked.",
    ],
    [null, became("refused"), true, false, null, "It was refused. Nothing was linked."],
    // A link was there for a moment, and that is not hidden.
    [
      no(ENDED),
      became("ended"),
      true,
      false,
      null,
      `Somebody else may have opened this address. ${STOP}, so Ghost ended that link as well.`,
    ],
    [
      no({ ...ENDED, strange: false }),
      became("ended"),
      true,
      false,
      null,
      "You refused it after it was approved, so Ghost ended the link.",
    ],
    [
      null,
      became("ended"),
      true,
      false,
      null,
      "It was refused after it was approved, so Ghost ended the link.",
    ],
    // Not done. Its link works, or is gone here and not yet all over.
    [
      no(),
      became("approved"),
      false,
      true,
      "Grok Bot is still linked",
      `${STOP}, and the link could not be taken back.`,
    ],
    [
      no(),
      became("ending"),
      false,
      false,
      "Ghost is still ending the link",
      `${STOP}. Nothing can be done with the link any more`,
    ],
    [
      null,
      became("ending"),
      false,
      false,
      "Ghost is still ending the link",
      `${STOP}. Nothing can be done with the link any more`,
    ],
    // The address still brings a question, as far as anybody knows.
    [
      no(),
      became("open"),
      false,
      true,
      "This address still works",
      `Ghost could not end it. This address works until ${until}. Nothing is linked unless you approve it.`,
    ],
    [no(), null, false, true, "This address still works", "Ghost could not end it."],
    [
      no(),
      became("something newer"),
      false,
      true,
      "This address still works",
      "Ghost could not end it.",
    ],
    // Nobody spoke of another number, it came by the address everybody has, or its time is over.
    [
      no({ strange: false }),
      became("open"),
      false,
      true,
      "It is not refused yet",
      "Ghost could not refuse it.",
    ],
    [
      no({ code: "" }),
      became("open"),
      false,
      true,
      "It is not refused yet",
      "Ghost could not refuse it.",
    ],
    [
      no({ until: NOW }),
      became("open"),
      false,
      true,
      "It is not refused yet",
      "Ghost could not refuse it.",
    ],
  ];

  it("is told as it is, and as done only where it is", () => {
    for (const [one, question, done, open, title, words] of SAID) {
      const what = `${one ? `${one.stage}${one.strange ? ", strange" : ""}` : "elsewhere"}, ${question?.state}`;
      const after = afterNo(one, question, "Grok Bot", NOW);
      expect(after, what).toMatchObject({ done, open, title });
      expect(after.words, what).toContain(words);
      // Nothing that is not done reads as if it were.
      if (!done)
        expect(after.words, what).not.toMatch(/Nothing was linked|Ghost ended|is left of it/);
    }
  });

  it("says what it waits for, in the computer's words before the call's own", () => {
    const why = (one: No | null, question: RemoteBotQuestion | null) =>
      afterNo(one, question, "Grok Bot", NOW).why;
    expect(why(no({ why: AWAY }), became("approved"))).toBe(AWAY);
    expect(why(no({ why: AWAY }), became("ending", { reason: "The relay is asleep." }))).toBe(
      "The relay is asleep.",
    );
    expect(why(null, became("ending", { reason: AWAY }))).toBe(AWAY);
    expect(why(no(), null)).toBeNull();
    // What is done has no reason any more.
    expect(why(no({ ...ENDED, why: AWAY }), became("refused", { reason: AWAY }))).toBeNull();
  });
});
