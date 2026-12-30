import { ASSISTANTS } from "@ghost/ui/graphite";
import { describe, expect, it } from "vitest";
import type {
  RemoteBot,
  RemoteBotAsk,
  RemoteBotCard,
  RemoteBotCardState,
  RemoteBotQuestion,
  RemoteStatus,
} from "../bindings";
import {
  alive,
  askOf,
  atStart,
  becameOf,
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
  nothingLeft,
  saidName,
  soonOver,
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
  const PAGE = "The sign-in page shows the same number.";
  const BOT = "The bot shows the same number.";
  /** An address of each bot's own service, and one that it answers at beside it. */
  const HOMES = {
    grok: ["grok.com", "auth.x.ai"],
    muse: ["muse.ai", "www.meta.ai"],
    instinct: ["app.instinct.com", "instinct.com"],
    poke: ["poke.com", "interaction.co"],
    dots: ["chatgpt.com", "auth.openai.com"],
    claude: ["claude.ai", "api.anthropic.com"],
  } as const;

  /*
   * The bot of the card, the name that is said, its address with whether it is proven, whether it
   * signs in with a code; and what comes of it: the title, the mark, the warning, the answer at hand.
   */
  type Line = readonly [
    kind: string,
    said: string,
    site: string,
    proven: "proven" | "not proven",
    by: "page" | "code",
    title: string,
    mark: string | null,
    warning: string | null,
    prepared: "approve" | "refuse" | null,
  ];
  const says = (what: string) => `Something that calls itself "${what}" wants to link`;
  const NOTHING = "Something that gives no name wants to link";
  const same = "Approve only if the number is the same.";
  const yourself = "Approve only if you gave it this address yourself.";
  const NOBODY =
    "Nothing proves who it is. Approve only if you gave it this address and the number is the same.";
  const TABLE: readonly Line[] = [
    // The bot itself, at its own address: its name, its mark, no word of doubt.
    [
      "grok",
      "Grok",
      "grok.com",
      "proven",
      "page",
      "Grok Bot wants to link",
      "grok",
      null,
      "approve",
    ],
    [
      "dots",
      "ChatGPT",
      "chatgpt.com",
      "proven",
      "page",
      "Dots wants to link",
      "dots",
      null,
      "approve",
    ],
    ["", "Grok", "grok.com", "proven", "page", "Grok Bot wants to link", "grok", null, "approve"],
    // Its name counts for nothing beside that.
    [
      "grok",
      "Claude",
      "grok.com",
      "proven",
      "page",
      "Grok Bot wants to link",
      "grok",
      null,
      "approve",
    ],
    // The same words and the same address, and nothing proves them.
    [
      "grok",
      "Grok Bot",
      "grok.com",
      "not proven",
      "page",
      says("Grok Bot"),
      null,
      `Nothing proves that this is Grok Bot. ${same}`,
      null,
    ],
    [
      "claude",
      "Claude",
      "claude.ai",
      "not proven",
      "page",
      says("Claude"),
      null,
      `Nothing proves that this is Claude. ${same}`,
      null,
    ],
    ["", "Grok Bot", "grok.com", "not proven", "page", says("Grok Bot"), null, NOBODY, null],
    // No address at all, and only its word: the hole this table is here for.
    [
      "grok",
      "Grok Bot",
      "",
      "not proven",
      "page",
      says("Grok Bot"),
      null,
      `Nothing proves that this is Grok Bot. ${same}`,
      null,
    ],
    [
      "grok",
      "Grok Bot",
      "",
      "proven",
      "page",
      says("Grok Bot"),
      null,
      `Nothing proves that this is Grok Bot. ${same}`,
      null,
    ],
    [
      "grok",
      "mcp-client",
      "",
      "not proven",
      "page",
      says("mcp-client"),
      null,
      `Nothing proves that this is Grok Bot. ${same}`,
      null,
    ],
    [
      "muse",
      "",
      "",
      "not proven",
      "page",
      NOTHING,
      null,
      `Nothing proves that this is Muse. ${same}`,
      null,
    ],
    // By a code the answer goes to whoever asked for it, whatever else is said.
    [
      "grok",
      "Grok Bot",
      "",
      "not proven",
      "code",
      says("Grok Bot"),
      null,
      `Nothing proves that this is Grok Bot. ${same}`,
      null,
    ],
    [
      "grok",
      "Grok Bot",
      "grok.com",
      "proven",
      "code",
      says("Grok Bot"),
      null,
      `Nothing proves that this is Grok Bot. ${same}`,
      null,
    ],
    ["", "Research bot", "", "not proven", "code", says("Research bot"), null, NOBODY, null],
    // Hermes and OpenClaw run on their person's own computer: there is nothing to prove.
    [
      "hermes",
      "Hermes Agent",
      "",
      "not proven",
      "page",
      says("Hermes Agent"),
      null,
      `Hermes on a computer of yours? Its address cannot be proven. ${same}`,
      null,
    ],
    [
      "hermes",
      "Hermes Agent",
      "",
      "not proven",
      "code",
      says("Hermes Agent"),
      null,
      `Hermes on a computer of yours? Its address cannot be proven. ${same}`,
      null,
    ],
    [
      "openclaw",
      "",
      "claw.example.net",
      "not proven",
      "page",
      NOTHING,
      null,
      `OpenClaw on a computer of yours? Its address cannot be proven. ${same}`,
      null,
    ],
    [
      "hermes",
      "Hermes",
      "box.example.net",
      "proven",
      "page",
      "box.example.net wants to link",
      null,
      "Hermes on a computer of yours? Approve only if box.example.net is yours and the number is the same.",
      null,
    ],
    // Somebody else than the card is for: both by name, and no is at hand.
    [
      "grok",
      "Poke",
      "poke.com",
      "proven",
      "page",
      "Poke wants to link",
      "poke",
      `This card is for Grok Bot, and poke.com asks. ${yourself}`,
      "refuse",
    ],
    [
      "hermes",
      "Hermes",
      "grok.com",
      "proven",
      "page",
      "Grok Bot wants to link",
      "grok",
      `This card is for Hermes, and grok.com asks. ${yourself}`,
      "refuse",
    ],
    [
      "grok",
      "Grok Bot",
      "evil.example",
      "proven",
      "page",
      "evil.example wants to link",
      null,
      `This card is for Grok Bot, and evil.example asks. ${yourself}`,
      "refuse",
    ],
    [
      "grok",
      "Grok Bot",
      "evil.example",
      "not proven",
      "page",
      says("Grok Bot"),
      null,
      `This card is for Grok Bot, and evil.example asks. ${yourself}`,
      "refuse",
    ],
    [
      "grok",
      "Claude Code",
      "",
      "not proven",
      "page",
      says("Claude Code"),
      null,
      `This card is for Grok Bot, and something that calls itself "Claude Code" asks. ${yourself}`,
      "refuse",
    ],
    [
      "hermes",
      "Claude Code",
      "",
      "not proven",
      "code",
      says("Claude Code"),
      null,
      `This card is for Hermes, and something that calls itself "Claude Code" asks. ${yourself}`,
      "refuse",
    ],
    // A card for any bot compares with none. A proven address is who it is.
    [
      "",
      "Research bot",
      "bots.example",
      "proven",
      "page",
      "bots.example wants to link",
      null,
      null,
      "approve",
    ],
    [
      "",
      "Research bot",
      "bots.example",
      "not proven",
      "page",
      says("Research bot"),
      null,
      NOBODY,
      null,
    ],
    ["", "", "", "not proven", "page", NOTHING, null, NOBODY, null],
  ];

  it("says what its address proves, and else only what it says of itself", () => {
    for (const [kind, name, site, proven, by, title, mark, warning, prepared] of TABLE) {
      const asker = whoAsks(
        kind,
        asks({ name, site, proven: proven === "proven" }, { by_code: by === "code" }),
      );
      const { bot, number } = asker;
      expect(
        { title: asker.title, mark: bot?.id ?? null, warning: asker.warning, at: asker.prepared },
        [kind || "any", name, site, proven, by].join(" / "),
      ).toEqual({ title, mark, warning, at: prepared });
      expect(number).toBe(by === "code" ? BOT : PAGE);
      // Where there is no room, a name nobody proved is not said at all.
      expect(asker.short).toBe(title.startsWith("Something") ? "A bot wants to link" : title);
    }
  });

  it("lends no bot's name, mark or yes to anything but that bot's own proven address", () => {
    const kinds = ["", ...ASSISTANTS.map((bot) => bot.id)];
    const names = ["", "mcp-client", "Research bot", ...ASSISTANTS.map((bot) => bot.name)];
    const places: readonly (readonly [site: string, owner: string | null])[] = [
      ["", null],
      ["evil.example", null],
      ["grok.com.evil.example", null],
      ["gr\u043ek.com", null],
      ["grok.com/evil", null],
      ...Object.entries(HOMES).flatMap(([owner, sites]) =>
        sites.map((site) => [site, owner] as const),
      ),
    ];
    let asked = 0;
    for (const kind of kinds)
      for (const name of names)
        for (const [site, owner] of places)
          for (const proven of [true, false])
            for (const by_code of [true, false]) {
              asked += 1;
              const what = JSON.stringify({ kind, name, site, proven, by_code });
              const asker = whoAsks(kind, asks({ name, site, proven }, { by_code }));
              const readable = site !== "" && !site.includes("/");
              const sure = proven && readable && !by_code;
              const mark = sure ? owner : null;
              expect(asker.bot?.id ?? null, what).toBe(mark);
              // The title begins with who it is where that is proven, and with a doubt where not.
              expect(asker.title.startsWith("Something that "), what).toBe(!sure);
              if (mark) expect(asker.title, what).toBe(`${asker.bot?.name} wants to link`);
              // Yes is at hand for the bot of the card, or for whoever is proven where it is for any.
              const yes = sure && (kind === "" || mark === kind);
              expect(asker.prepared === "approve", what).toBe(yes);
              expect(asker.warning === null, what).toBe(yes);
              // Where its words go is not said of a bot that only calls itself one.
              expect(whereItGoes(asker.bot).includes("its model's maker"), what).toBe(
                mark === null,
              );
              // A bot's service is known: whoever answers elsewhere is not it.
              if (kind in HOMES && site !== "" && owner !== kind)
                expect(asker.prepared, what).toBe("refuse");
            }
    expect(asked).toBe(9 * 11 * 17 * 4);
  });

  it("tells what is known of it, and never that it runs on this computer", () => {
    const known = (client: Partial<RemoteBotAsk["client"]>, by_code = false) =>
      whoAsks("hermes", asks(client, { by_code })).known;
    expect(known({ site: "grok.com", proven: true })).toBe("It was opened by grok.com.");
    expect(known({ name: "Claude", site: "claude.ai" })).toBe("Your answer goes to claude.ai.");
    expect(known({ name: "Hermes" }, true)).toBe(
      "It signs in with a code, from a computer without a browser.",
    );
    // It ends on the computer whose browser shows the page, which can be somebody else's.
    expect(known({ name: "Hermes" })).toBe("It runs on the computer that shows that page.");
  });
});

describe("a name from outside", () => {
  const title = (name: string) => whoAsks("", asks({ name })).title;

  it("is one short line, whatever is in it", () => {
    expect(saidName("  Grok\n\nBot\t ")).toBe("Grok Bot");
    // Controls, marks that turn the text around, and what takes no room or looks like none.
    expect(saidName("a\u202Eb\u200Bc\u0000d")).toBe("a b c d");
    expect(saidName("\u2066\u2069\u3164\u115f\uffa0\u2800\u034f\ufe0f\u{e0041}")).toBe("");
    const long = saidName("x".repeat(100_000));
    expect([...long]).toHaveLength(48);
    expect(long.endsWith("\u2026")).toBe(true);
    // Half a letter at the cut is none.
    expect(saidName(`${"y".repeat(383)}\u{1F600}`)).toMatch(/^y+\u2026$/);
    // Letters of every alphabet stay, with the marks they are written with.
    for (const name of ["Агент", "エージェント", "वकील", "Ngôn ngữ", "Sam\u2019s bot"])
      expect(saidName(name)).toBe(name.normalize("NFC"));
  });

  it("does not climb out of its line", () => {
    const zalgo = saidName(`B${"\u0336".repeat(40)}ot`);
    expect(zalgo).toBe(`B${"\u0336".repeat(3)}ot`);
    // Nor does it hang its marks on the quotes before it.
    expect(saidName("\u0336\u0336Bot")).toBe("Bot");
  });

  it("cannot end the sentence it stands in", () => {
    for (const quote of ['"', "\u201c", "\u201d", "\u201e", "\u00ab", "\u2033", "\uff02", "\u02ba"])
      expect(title(`Grok Bot${quote} is proven. It`), quote).toBe(
        'Something that calls itself "Grok Bot is proven. It" wants to link',
      );
    expect(title('""')).toBe("Something that gives no name wants to link");
  });
});

describe("an address from outside", () => {
  const proven = (site: string) => whoAsks("grok", asks({ name: "Grok Bot", site, proven: true }));

  it("shows the letters of another alphabet as the network has them", () => {
    // A Cyrillic o in the middle, a Greek one, and a whole name in Cyrillic.
    for (const [site, shown] of [
      ["gr\u043ek.com", "xn--grk-ted.com"],
      ["gr\u03bfk.com", "xn--grk-bzc.com"],
      ["\u0445.\u0430\u0456", "xn--u1a.xn--80a0f"],
    ] as const) {
      const asker = proven(site);
      expect(asker.title.endsWith(" wants to link")).toBe(true);
      expect(asker.title, site).not.toContain(site);
      expect(asker.title, site).toMatch(/^[a-z0-9.-]*xn--[a-z0-9.-]+ wants to link$/);
      expect(asker.title, site).toBe(`${shown} wants to link`);
      expect(asker.bot, site).toBeNull();
      expect(asker.prepared, site).toBe("refuse");
    }
    // As the network has it already, it is not turned back into what it looks like.
    expect(proven("xn--grk-ted.com").title).toBe("xn--grk-ted.com wants to link");
  });

  it("belongs to a bot only as a whole", () => {
    for (const site of ["notgrok.com", "grok.com.evil.example", "x.ai.evil.example", "grok.co"])
      expect(proven(site).prepared, site).toBe("refuse");
    for (const site of ["grok.com", "GROK.com", "grok.com.", "auth.grok.com:8443", "accounts.x.ai"])
      expect(proven(site).prepared, site).toBe("approve");
    expect(proven("auth.grok.com:8443").known).toBe("It was opened by auth.grok.com:8443.");
    expect(proven("example.com:8443").title).toBe("example.com:8443 wants to link");
    expect(whoAsks("hermes", asks({ site: "[2001:db8::7]:444" })).known).toBe(
      "Your answer goes to [2001:db8::7]:444.",
    );
  });

  it("shows the end of a long one, which says whose it is, and never its beginning alone", () => {
    const asker = proven(`grok.com.${"a".repeat(60)}.evil.example`);
    const place = asker.title.replace(" wants to link", "");
    expect([...place]).toHaveLength(40);
    expect(place).toMatch(/^\u2026.*\.evil\.example$/);
    expect(asker.title).not.toContain("grok.com");
    expect(asker.known).toBe(`It was opened by ${place}.`);
    expect(asker.warning).toContain(`and ${place} asks.`);
  });

  it("is said to be unreadable where it is, and is never read halfway", () => {
    for (const site of [
      "bad host",
      "grok.com/../evil",
      "grok.com\u202e",
      "gr\u200bok.com",
      "grok.com@evil.example",
      "evil.example#grok.com",
      "grok%2ecom",
      "<b>grok.com</b>",
      "a".repeat(301),
      "..",
    ]) {
      const asker = proven(site);
      expect(asker.title, site).toBe('Something that calls itself "Grok Bot" wants to link');
      expect(asker.bot, site).toBeNull();
      expect(asker.known, site).toBe("Your answer goes to an address Ghost cannot read.");
      expect(asker.warning, site).toContain(
        "This card is for Grok Bot, and something at an address Ghost cannot read asks.",
      );
      expect(asker.prepared, site).toBe("refuse");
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
      [{ state: "linked", bot: "bot-2" }, 1000, false],
      [{ state: "refused" }, 1000, false],
      [{ state: "expired" }, 1000, false],
      [{ state: "failed", reason: "No." }, 1000, false],
    ] as const)
      expect(alive(card(state as RemoteBotCardState, left), NOW), state.state).toBe(on);
    expect(alive(null, NOW)).toBe(false);
    // An approved one is on its way in only where somebody signs in. A key was handed over.
    const made = card({ state: "approved", bot: "bot-2" });
    expect(alive({ ...made, question: { ask: "ask-1", state: "approved" } }, NOW)).toBe(true);
    expect(alive({ ...made, question: null }, NOW)).toBe(false);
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

  it("reads what became of a question by its id, and nothing the computer does not say of it", () => {
    const became = (
      ask: string,
      state: RemoteBotQuestion["state"],
      bot: string | null = null,
    ): RemoteBotQuestion => ({ ask, state, bot });
    const before = became("ask-1", "approved", "bot-2");
    const last = became("ask-2", "refused");
    const up = { ...card({ state: "refused" }), question: last };
    // On the card it came on, and among the ones before it, also once that card is closed.
    expect(becameOf({ card: up }, "ask-2")).toBe(last);
    expect(becameOf({ card: up, questions: [last, before] }, "ask-1")).toBe(before);
    expect(becameOf({ card: null, questions: [last, before] }, "ask-2")).toBe(last);
    // What a card says of its own question is no word of another one, whatever it stands at.
    expect(becameOf({ card: up }, "ask-1")).toBeNull();
    expect(becameOf({ card: { ...up, question: null } }, "ask-2")).toBeNull();
    expect(becameOf({ card: up, questions: [last] }, "")).toBeNull();
    expect(becameOf({ card: null, questions: [] }, "ask-1")).toBeNull();
    expect(becameOf(null, "ask-1")).toBeNull();
  });

  it("has nothing left of a question only where the computer says so", () => {
    const left = (state: string, bot: string | null = null) =>
      nothingLeft({ ask: "ask-1", state, bot } as RemoteBotQuestion);
    for (const state of ["refused", "expired", "ended"]) expect(left(state), state).toBe(true);
    // It ended one that had a link: that stays named, and is gone.
    expect(left("ended", "bot-2")).toBe(true);
    for (const state of ["open", "approved", "ending", "something newer", ""])
      expect(left(state), state).toBe(false);
    expect(nothingLeft(null)).toBe(false);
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
    // A name somebody gave, and an address, are nothing to be written another way.
    for (const name of ["Grok Bot", "research helper", "muse.ai", '"claw"'])
      expect(atStart(name)).toBe(name);
  });

  it("is what its person said where nobody signed in, and for one from before its name", () => {
    expect(botOf({ name: "Work", kind: "muse", client: null })).toBe("muse");
    expect(botOf({ name: "Grok Bot" })).toBe("grok");
    expect(botOf({ name: "My Hermes at home", kind: "", client: null })).toBe("hermes");
    // Its own word counts before a name does, also a word this Ghost does not know.
    expect(botOf({ name: "Claude", kind: "poke" })).toBe("poke");
    expect(botOf({ name: "Claude", kind: "something newer" })).toBe("other");
    expect(botOf({ name: "Research" })).toBe("other");
  });

  it("is called by the name its person or this computer gave it", () => {
    expect(calledLink({ name: "Grok Bot", kind: "grok" })).toBe("Grok Bot");
    expect(calledLink({ name: "Hermes", kind: "hermes", client: null })).toBe("Hermes");
    expect(calledLink({ name: "Research bot", kind: "" })).toBe("Research bot");
    expect(calledLink({ name: " \u200b ", kind: "muse" })).toBe("Muse");
    expect(calledLink({ name: "", kind: "" })).toBe("your bot");
  });

  /*
   * A link somebody signed in for, whatever its card was for and whatever it was named after: the
   * name it gives itself, its address, whether that is proven; and the bot it is, and what it is
   * called.
   */
  const SIGNED_IN: readonly (readonly [
    said: string,
    site: string,
    proven: boolean,
    bot: string,
    called: string,
  ])[] = [
    ["Grok", "grok.com", true, "grok", "Grok Bot"],
    ["mcp-client", "auth.x.ai", true, "grok", "Grok Bot"],
    ["Grok Bot", "claude.ai", true, "claude", "Claude"],
    // Proven to be somebody Ghost does not know.
    ["Grok Bot", "evil.example", true, "other", "evil.example"],
    ["Grok Bot", "grok.com.evil.example", true, "other", "grok.com.evil.example"],
    ["Grok Bot", "gr\u043ek.com", true, "other", "xn--grk-ted.com"],
    // Its own address, and nothing proves it: the address stands there, not the bot.
    ["Grok Bot", "grok.com", false, "other", "grok.com"],
    ["Muse", "muse.ai", false, "other", "muse.ai"],
    // Nothing but its word for itself, which stands in quotes.
    ["Grok Bot", "", false, "other", '"Grok Bot"'],
    ["Grok Bot", "", true, "other", '"Grok Bot"'],
    ["Hermes Agent", "", false, "other", '"Hermes Agent"'],
    ['Grok\u202e" Bot', "", false, "other", '"Grok Bot"'],
    ["Grok Bot", "gr ok", true, "other", '"Grok Bot"'],
    ["", "", false, "other", "your bot"],
  ];

  it("is, for one that signed in, the bot at whose own proven address that ended, or none", () => {
    for (const [name, site, proven, bot, called] of SIGNED_IN)
      for (const kind of ["grok", "hermes", "", undefined])
        for (const given of ["Grok Bot", "Research bot", ""]) {
          const link = { name: given, kind, client: { name, site, proven } };
          const what = JSON.stringify(link);
          expect(botOf(link), what).toBe(bot);
          expect(calledLink(link), what).toBe(called);
        }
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

  it("is the one its card made for that bot, unless who signed in speaks against it", () => {
    const by = (id: string, kind: string, name: string, site: string, proven = false) => ({
      id,
      name: "Muse",
      kind,
      created_at: 50,
      client: { name, site, proven },
    });
    // Its person approved it as that bot, though nothing proves it: it can be replaced as that.
    expect(linkedBefore("muse", [by("e", "muse", "Muse", "muse.ai")])?.id).toBe("e");
    expect(linkedBefore("hermes", [by("f", "hermes", "Hermes Agent", "")])?.id).toBe("f");
    // Somebody else who was let in on its card is not given up for it.
    expect(linkedBefore("muse", [by("g", "muse", "Muse", "evil.example", true)])).toBeNull();
    expect(linkedBefore("muse", [by("h", "muse", "Claude Code", "")])).toBeNull();
    // A name decides only for a link from before, which has nothing else.
    expect(linkedBefore("muse", [by("i", "", "Muse", "muse.ai", true)])).toBeNull();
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
  const full = { settled: true, computers: 2, limit: 2, no_room: true };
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
    expect(missingFirst(given(on), signedIn, "grok")).toBe("room");
    expect(missingFirst(given(on), signedIn, "grok", true)).toBeNull();
    expect(missingFirst(given(on), signedIn, "hermes", true)).toBe("room");
    expect(missingFirst(given(on), signedIn, "hermes", false, true)).toBeNull();
    expect(
      missingFirst(given({ ...on, plan: { ...full, settled: false } }), signedIn, "muse"),
    ).toBeNull();
    expect(
      missingFirst(given({ ...on, plan: { ...full, no_room: false } }), signedIn, "muse"),
    ).toBeNull();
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
