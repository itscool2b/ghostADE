import { ASSISTANTS } from "@ghost/ui/graphite";
import { describe, expect, it } from "vitest";
import type {
  RemoteBot,
  RemoteBotAsk,
  RemoteBotCard,
  RemoteBotCardState,
  RemoteStatus,
} from "../bindings";
import {
  alive,
  askOf,
  atStart,
  botOf,
  calledBot,
  calledLink,
  cardState,
  cardView,
  choiceOf,
  digits,
  kindOf,
  letIn,
  linkDay,
  linkedBefore,
  missingFirst,
  saidName,
  soonOver,
  wantsToLink,
  whereItGoes,
  whoAsks,
} from "./botCard";

const NOW = new Date(2026, 11, 30, 12).getTime();

const asks = (
  client: Partial<RemoteBotAsk["client"]>,
  more: Partial<RemoteBotAsk> = {},
): RemoteBotAsk => ({
  id: "ask-1",
  number: "48",
  client: { name: "", site: "", proven: false, ...client },
  by_code: false,
  asked_at: NOW,
  ...more,
});

const card = (state: RemoteBotCardState, left = 600_000, kind = "grok"): RemoteBotCard => ({
  kind,
  address: "https://onghost.dev/mcp/k7m2-9qd4",
  code: "k7m2-9qd4",
  expires_at: NOW + left,
  state,
});

describe("who asks to be linked", () => {
  it("is said without doubt when its address is proven, and by the bot's name", () => {
    const grok = whoAsks("grok", asks({ name: "Grok", site: "grok.com", proven: true }));
    expect(grok).toMatchObject({
      name: "Grok Bot",
      number: "The sign-in page shows the same number.",
      known: "It was opened by grok.com.",
      warning: null,
    });
    expect(wantsToLink("grok", asks({ site: "grok.com", proven: true }))).toBe(
      "Grok Bot wants to link",
    );
    // A service answers at more than one address of its own.
    for (const [kind, site] of [
      ["grok", "auth.x.ai"],
      ["muse", "www.meta.ai"],
      ["instinct", "app.instinct.com"],
      ["poke", "poke.com"],
      ["dots", "chatgpt.com"],
      ["claude", "claude.ai"],
    ] as const)
      expect(whoAsks(kind, asks({ site, proven: true })).warning, kind).toBeNull();
  });

  it("is a name nobody proved, and never more, for a program that only says so", () => {
    const claude = whoAsks("claude", asks({ name: "Claude", site: "claude.ai" }));
    expect(claude.name).toBe("Claude");
    expect(claude.known).toBe(
      'It calls itself "Claude". That name is not proven. Your answer goes to claude.ai.',
    );
    expect(claude.warning).toBeNull();
    // Proven without an address proves nothing.
    expect(whoAsks("grok", asks({ name: "Grok", proven: true })).known).toContain("not proven");
    expect(whoAsks("hermes", asks({})).known).toMatch(/^It gives no name\./);
  });

  it("names both where the address is not the bot's, and does not lend it the bot's name", () => {
    const other = whoAsks("grok", asks({ name: "Grok Bot", site: "evil.example" }));
    expect(other.name).toBe("evil.example");
    expect(other.bot).toBeNull();
    expect(other.warning).toBe(
      "This card is for Grok Bot, and evil.example asks. Approve only if you gave it this address yourself.",
    );
    // Proven, it is still not the one the card is for; one Ghost knows is called by its name.
    const poke = whoAsks("grok", asks({ name: "Poke", site: "poke.com", proven: true }));
    expect(poke.name).toBe("Poke");
    expect(poke.warning).toContain("This card is for Grok Bot, and poke.com asks.");
    // A host that only ends like the bot's is not the bot's.
    for (const site of ["notgrok.com", "grok.com.evil.example", "x.ai.evil.example"])
      expect(whoAsks("grok", asks({ site })).warning, site).not.toBeNull();
  });

  it("names a program by what it says where it has no address, against the bot's name", () => {
    const code = whoAsks("grok", asks({ name: "Claude Code" }));
    expect(code.name).toBe('"Claude Code"');
    expect(code.warning).toContain('a program called "Claude Code" asks');
    // One that says nothing against it can be the bot.
    expect(whoAsks("grok", asks({ name: "mcp-client" })).warning).toBeNull();
  });

  it("takes a bot that runs wherever its person put it at any address but another bot's", () => {
    expect(whoAsks("hermes", asks({ name: "Hermes", site: "box.example.net" })).warning).toBeNull();
    expect(whoAsks("openclaw", asks({ site: "claw.example.net" })).warning).toBeNull();
    expect(whoAsks("hermes", asks({ site: "grok.com" })).warning).not.toBeNull();
  });

  it("never says that a sign-in without an address was opened on this computer", () => {
    // It ends on the computer whose browser shows the page, which can be somebody else's.
    const local = whoAsks("hermes", asks({ name: "Hermes Agent" }));
    expect(local.known).toBe(
      'It calls itself "Hermes Agent". That name is not proven. It runs on the computer that shows that page.',
    );
    expect(local.known).not.toContain("this computer");
  });

  it("points a sign-in by code at the bot, which shows the number itself", () => {
    const coded = whoAsks("hermes", asks({ name: "Hermes" }, { by_code: true }));
    expect(coded.number).toBe("The bot shows the same number.");
    expect(coded.known).toContain("with a code");
  });

  it("compares nothing for a card that is for any bot, and calls a proven one by its name", () => {
    expect(whoAsks("", asks({ name: "Research bot", site: "bots.example" }))).toMatchObject({
      name: "bots.example",
      bot: null,
      warning: null,
    });
    expect(whoAsks("", asks({ name: "Research bot" })).name).toBe('"Research bot"');
    expect(whoAsks("", asks({})).name).toBe("A program");
    expect(whoAsks("", asks({ site: "grok.com", proven: true })).name).toBe("Grok Bot");
    // Unproven, not even at the right address.
    expect(whoAsks("", asks({ name: "Grok", site: "grok.com" })).name).toBe("grok.com");
  });

  it("shows a name as one short line, whatever is in it", () => {
    expect(saidName("  Grok\n\nBot\t ")).toBe("Grok Bot");
    expect(saidName("a\u202Eb\u200Bc\u0000d")).toBe("a b c d");
    expect(saidName("\u2066\u2069")).toBe("");
    const long = saidName("x".repeat(300));
    expect([...long]).toHaveLength(48);
    expect(long.endsWith("…")).toBe(true);
    // An address that is none is not shown at all.
    expect(whoAsks("", asks({ name: "Bot", site: "grok.com/evil" })).name).toBe('"Bot"');
    expect(whoAsks("grok", asks({ site: "<b>grok.com</b>", proven: true })).known).toContain(
      "It gives no name.",
    );
  });
});

describe("a long address", () => {
  it("shows its end, which says whose it is, and never its beginning alone", () => {
    const site = `grok.com.${"a".repeat(60)}.evil.example`;
    const asker = whoAsks("grok", asks({ site }));
    expect(asker.name).toHaveLength(40);
    expect(asker.name).toMatch(/^….*\.evil\.example$/);
    expect(asker.name).not.toContain("grok.com");
    expect(asker.known).toContain(asker.name);
    expect(asker.warning).toContain(`and ${asker.name} asks.`);
  });
});

describe("an address out of the ordinary", () => {
  it("is shown with its port, and belongs to whoever has its name", () => {
    const port = whoAsks("grok", asks({ name: "Grok", site: "auth.grok.com:8443", proven: true }));
    expect(port.known).toBe("It was opened by auth.grok.com:8443.");
    expect(port.warning).toBeNull();
    const other = whoAsks("grok", asks({ name: "Grok", site: "example.com:8443", proven: true }));
    expect(other.name).toBe("example.com:8443");
    expect(other.warning).toContain("and example.com:8443 asks.");
    expect(whoAsks("hermes", asks({ site: "[2001:db8::7]:443" })).known).toContain(
      "Your answer goes to [2001:db8::7]:443.",
    );
  });

  it("never passes for a program on somebody's computer because it cannot be read", () => {
    for (const site of ["bad host", "grok.com/../evil", "grok.com\u202e", "<b>grok.com</b>"]) {
      const asker = whoAsks("grok", asks({ name: "Grok", site, proven: true }));
      expect(asker.known, site).toBe(
        'It calls itself "Grok". That name is not proven. Your answer goes to an address Ghost cannot read.',
      );
      expect(asker.name, site).toBe('"Grok"');
      expect(asker.warning, site).not.toBeNull();
    }
  });
});

describe("where a bot's words go", () => {
  it("names the maker of each, and nobody for one whose model is its owner's choice", () => {
    const goes = Object.fromEntries(ASSISTANTS.map((bot) => [bot.id, whereItGoes(bot)]));
    expect(goes.grok).toBe(
      "What it does passes Ghost's relay readable, and what it reads goes to xAI.",
    );
    expect(goes.dots).toContain("what it reads goes to OpenAI.");
    expect(goes.hermes).toContain("what it reads goes to its model's maker.");
    expect(goes.openclaw).toContain("what it reads goes to its model's maker.");
    expect(whereItGoes(null)).toContain("its model's maker");
    // On this computer nothing passes the relay.
    expect(whereItGoes(null, true)).toBe(
      "Its calls stay on this computer. What it reads goes to its model's maker.",
    );
  });
});

describe("where a card stands", () => {
  it("ends with its time, whatever the computer last said", () => {
    expect(cardState(card({ state: "waiting" }), NOW)?.state).toBe("waiting");
    expect(cardState(card({ state: "waiting" }, 0), NOW)?.state).toBe("expired");
    expect(cardState(card({ state: "opening" }, -1), NOW)?.state).toBe("expired");
    // A question and what was approved have a time of their own, which the computer keeps.
    const asked = card({ state: "asked", ask: asks({}) }, -1);
    expect(cardState(asked, NOW)?.state).toBe("asked");
    expect(cardState(card({ state: "approved", bot: "bot-2" }, -1), NOW)?.state).toBe("approved");
    expect(cardState(null, NOW)).toBeNull();
    expect(cardState(undefined, NOW)).toBeNull();
  });

  it("is shown again only while there is something left to do", () => {
    for (const [state, left, on] of [
      [{ state: "opening" }, 1000, true],
      [{ state: "waiting" }, 1000, true],
      [{ state: "waiting" }, -1000, false],
      [{ state: "asked", ask: asks({}) }, 1000, true],
      [{ state: "approved", bot: "bot-2" }, 1000, true],
      [{ state: "linked", bot: "bot-2" }, 1000, false],
      [{ state: "refused" }, 1000, false],
      [{ state: "expired" }, 1000, false],
      [{ state: "failed", reason: "No." }, 1000, false],
    ] as const)
      expect(alive(card(state as RemoteBotCardState, left), NOW), state.state).toBe(on);
    expect(alive(null, NOW)).toBe(false);
  });

  it("counts its time only in its last three minutes", () => {
    expect(soonOver(card({ state: "waiting" }, 180_001), NOW)).toBeNull();
    expect(soonOver(card({ state: "waiting" }, 180_000), NOW)).toBe(180_000);
    expect(soonOver(card({ state: "waiting" }, 1), NOW)).toBe(1);
    expect(soonOver(card({ state: "waiting" }, 0), NOW)).toBeNull();
  });

  it("asks something only while a program does", () => {
    expect(askOf(card({ state: "asked", ask: asks({}) }))?.id).toBe("ask-1");
    expect(askOf(card({ state: "waiting" }))).toBeNull();
    expect(askOf(null)).toBeNull();
  });

  it("reads its number digit by digit", () => {
    expect(digits("48")).toBe("4 8");
    expect(digits("0 7")).toBe("0 7");
  });
});

describe("the bot a card is for", () => {
  it("is its id, or nothing for one Ghost does not name", () => {
    for (const bot of ASSISTANTS) {
      expect(choiceOf(bot.id)).toBe(bot.id);
      expect(kindOf(bot.id)).toBe(bot.id);
      expect(calledBot(bot.id)).toBe(bot.name);
    }
    expect(kindOf("other")).toBe("");
    for (const kind of ["", "something newer", null, undefined])
      expect(choiceOf(kind)).toBe("other");
    expect(calledBot("other")).toBe("your bot");
    expect(atStart(calledBot("other"))).toBe("Your bot");
    expect(atStart("Grok Bot")).toBe("Grok Bot");
  });

  it("is said by its link, and for one from before by the name its person gave it", () => {
    expect(botOf({ name: "Work", kind: "muse" })).toBe("muse");
    expect(botOf({ name: "Grok Bot" })).toBe("grok");
    expect(botOf({ name: "My Hermes at home", kind: "" })).toBe("hermes");
    // Its own word counts before a name does, also a word this Ghost does not know.
    expect(botOf({ name: "Claude", kind: "poke" })).toBe("poke");
    expect(botOf({ name: "Claude", kind: "something newer" })).toBe("other");
    expect(botOf({ name: "Research" })).toBe("other");
  });

  it("is called by its name, unless that is one the computer had to make up", () => {
    const client = { name: "Research bot", site: "", proven: false };
    expect(calledLink({ name: "Grok Bot", kind: "grok" })).toBe("Grok Bot");
    expect(calledLink({ name: "Hermes", kind: "hermes", client: null })).toBe("Hermes");
    expect(calledLink({ name: "Research bot", kind: "", client })).toBe("Research bot");
    expect(calledLink({ name: "Bot", kind: "" })).toBe("your bot");
    expect(calledLink({ name: " \u200b ", kind: "muse" })).toBe("Muse");
  });
});

describe("a link the new one takes the place of", () => {
  const links = [
    { id: "a", name: "Grok Bot", kind: "", created_at: 10 },
    { id: "b", name: "Work", kind: "grok", created_at: 30 },
    { id: "c", name: "Hermes", kind: "openclaw", created_at: 40 },
    { id: "d", name: "Claude", created_at: 20 },
  ];

  it("is the newest of the same bot, by its kind, and by its name where it records none", () => {
    expect(linkedBefore("grok", links)?.id).toBe("b");
    expect(linkedBefore("grok", links.slice(0, 1))?.id).toBe("a");
    expect(linkedBefore("claude", links)?.id).toBe("d");
    // The kind is the link's word for what it is; its name is its owner's.
    expect(linkedBefore("hermes", links)).toBeNull();
    expect(linkedBefore("openclaw", links)?.id).toBe("c");
    // Any other bot can be any other: nothing is replaced on a guess.
    expect(linkedBefore("", links)).toBeNull();
    expect(linkedBefore("muse", links)).toBeNull();
  });

  it("is named by its day", () => {
    expect(linkDay(NOW - 60_000, NOW)).toBe("today");
    expect(linkDay(new Date(2026, 11, 29, 23, 59).getTime(), NOW)).toBe("yesterday");
    const day = new Date(2026, 11, 12, 9).getTime();
    expect(linkDay(day, NOW)).toBe(
      new Date(day).toLocaleDateString(undefined, { day: "numeric", month: "long" }),
    );
    expect(linkDay(new Date(2025, 11, 12).getTime(), NOW)).toContain("2025");
  });
});

describe("what is missing before an address can be made", () => {
  const none = { devices: [], bots: [], automations: [], plan: null };
  const link = { id: "b", name: "Grok Bot", kind: "grok", created_at: 1 };
  const added = { ...none, bots: [link] } as unknown as Parameters<typeof missingFirst>[0];
  const signedIn = { available: true, signed_in: true };
  const full = { settled: true, used: 2, limit: 2, paused: [], pairing_paused: false };
  const given = (more: object) => ({ ...added, ...more }) as Parameters<typeof missingFirst>[0];

  it("is an account first, wherever the site has them", () => {
    const off = given({ ...none, enabled: false });
    expect(missingFirst(off, { available: true, signed_in: false }, "grok")).toBe("account");
    // A site without accounts asks for none, and one that has not answered is not guessed at.
    expect(missingFirst(off, { available: false, signed_in: false }, "grok")).toBeNull();
    expect(missingFirst(off, null, "grok")).toBeNull();
  });

  it("is remote access only where turning it on lets something else back in", () => {
    expect(missingFirst(given({ ...none, enabled: false }), signedIn, "grok")).toBeNull();
    expect(missingFirst(given({ enabled: false }), signedIn, "grok")).toBe("remote-access");
    expect(missingFirst(given({ enabled: true }), signedIn, "grok")).toBeNull();
  });

  it("says what comes back in with remote access, counted", () => {
    const has = (devices: number, bots: number, automations: number) =>
      letIn({
        devices: Array(devices).fill({}),
        bots: Array(bots).fill({}),
        automations: Array(automations).fill({}),
      });
    expect(has(2, 1, 1)).toBe("2 devices, 1 bot and 1 automation");
    expect(has(1, 0, 3)).toBe("1 device and 3 automations");
    expect(has(0, 1, 0)).toBe("1 bot");
  });

  it("is a place in the plan, unless the new link takes the place of one", () => {
    const on = { enabled: true, plan: full };
    expect(missingFirst(given(on), signedIn, "muse")).toBe("room");
    expect(missingFirst(given(on), signedIn, "")).toBe("room");
    expect(missingFirst(given(on), signedIn, "grok")).toBeNull();
    expect(
      missingFirst(given({ ...on, plan: { ...full, settled: false } }), signedIn, "muse"),
    ).toBeNull();
    expect(missingFirst(given({ ...on, plan: { ...full, used: 1 } }), signedIn, "muse")).toBeNull();
    // Where the site has no accounts nothing is counted.
    expect(missingFirst(given(on), null, "muse")).toBeNull();
  });
});

describe("what the card shows", () => {
  const signedIn = { available: true, signed_in: true };
  const quiet: RemoteStatus = {
    enabled: true,
    link: { state: "online" },
    host_name: "Studio PC",
    devices: [],
    bots: [],
    pairing_expires_at: null,
    keep_awake: false,
    plan: null,
    automations: [],
  };
  const bot = (more: Partial<RemoteBot> = {}) =>
    ({
      id: "bot-1",
      name: "Grok Bot",
      kind: "grok",
      created_at: NOW,
      last_used_at: null,
      ...more,
    }) as RemoteBot;
  const shows = (
    status: Partial<RemoteStatus> | null,
    more: Partial<Parameters<typeof cardView>[0]> = {},
  ) =>
    cardView({
      status: status && { ...quiet, ...status },
      account: signedIn,
      kind: "grok",
      mine: true,
      link: null,
      here: false,
      now: NOW,
      ...more,
    });

  it("waits for the computer, and then shows what the bot is to be given", () => {
    expect(shows(null)).toBe("reading");
    // Its address is on its way, or there.
    expect(shows({}, { mine: false })).toBe("send");
    expect(shows({ card: card({ state: "opening" }) })).toBe("send");
    expect(shows({ card: card({ state: "waiting" }) })).toBe("send");
  });

  it("follows the card from one state to the next", () => {
    expect(shows({ card: card({ state: "refused" }) })).toBe("refused");
    expect(shows({ card: card({ state: "failed", reason: "No." }) })).toBe("failed");
    expect(shows({ card: card({ state: "expired" }) })).toBe("ended");
    // Its time is over though nobody said so, and it went away while it was shown.
    expect(shows({ card: card({ state: "waiting" }, 0) })).toBe("ended");
    expect(shows({ card: null })).toBe("ended");
  });

  it("does not take what was left from before for its own", () => {
    for (const state of [
      { state: "refused" },
      { state: "expired" },
      { state: "failed", reason: "No." },
      { state: "linked", bot: "bot-1" },
      { state: "approved", bot: "bot-1" },
    ] as const)
      expect(shows({ card: card(state), bots: [bot()] }, { mine: false }), state.state).toBe(
        "send",
      );
  });

  it("puts a question first, whoever it is for and whatever is missing", () => {
    const asked = card({ state: "asked", ask: asks({}) }, 600_000, "muse");
    expect(shows({ card: asked }, { mine: false })).toBe("asked");
    expect(shows({ card: asked, enabled: false }, { account: null })).toBe("asked");
    expect(shows({ card: asked, bots: [bot()] }, { link: "bot-1" })).toBe("asked");
  });

  it("tells a link by its first call, also once its card is over", () => {
    const approved = { card: card({ state: "approved", bot: "bot-1" }), bots: [bot()] };
    expect(shows(approved)).toBe("approved");
    expect(shows({ ...approved, bots: [] })).toBe("approved");
    expect(shows({ ...approved, bots: [bot({ last_used_at: NOW })] })).toBe("linked");
    expect(shows({ card: card({ state: "linked", bot: "bot-1" }), bots: [bot()] })).toBe("linked");
    const later = { link: "bot-1" };
    expect(shows({ card: null, bots: [bot()] }, later)).toBe("approved");
    expect(shows({ card: null, bots: [bot({ last_used_at: NOW })] }, later)).toBe("linked");
    // Somebody removed it meanwhile.
    expect(shows({ card: null, bots: [] }, later)).toBe("ended");
  });

  it("says what is missing before it gives anything out", () => {
    const nobody = { available: true, signed_in: false };
    expect(shows({}, { account: nobody, mine: false })).toBe("account");
    // A bot on this computer does not pass the relay, which is what asks for an account.
    expect(shows({}, { account: nobody, mine: false, here: true, kind: "hermes" })).toBe("send");
    expect(shows({ enabled: false, bots: [bot()] }, { mine: false })).toBe("remote-access");
    expect(shows({ enabled: false, bots: [bot()] }, { mine: false, here: true })).toBe(
      "remote-access",
    );
    // Turned off under an address that was up: it can be made again, or is off for a reason.
    expect(shows({ enabled: false, card: null })).toBe("ended");
  });
});
