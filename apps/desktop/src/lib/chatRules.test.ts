import { describe, expect, it } from "vitest";
import type { RuleProposal, RulesAgent, RulesLook, RulesView } from "../bindings";
import { createRulesFixture } from "../dev/rulesFixture";
import {
  additions,
  cameTo,
  chosenReader,
  counted,
  fromElsewhere,
  goingOn,
  grouped,
  readers,
  saidHowOften,
  WIDENS,
  withAdded,
  withChange,
} from "./chatRules";

const claude: RulesAgent = {
  agent: "claude",
  name: "Claude Code",
  maker: "Anthropic",
  ready: true,
  models: [
    { value: "opus", name: "Opus 5.6" },
    { value: "haiku", name: "Haiku 4.5" },
  ],
  light: "haiku",
};
const codex: RulesAgent = {
  agent: "codex",
  name: "Codex",
  maker: "OpenAI",
  ready: true,
  models: [],
  light: null,
};

const rule = (id: string, more: Partial<RuleProposal> = {}): RuleProposal => ({
  id,
  rule: `Rule ${id}.`,
  chosen: true,
  folder_id: null,
  folders: [],
  chats: 2,
  messages: [],
  opposes: [],
  against: null,
  widens: null,
  ...more,
});

const view = (more: Partial<RulesView> = {}): RulesView => ({
  agents: [claude, codex],
  choice: { agent: "claude", model: null },
  looking: null,
  failed: null,
  last: null,
  since: null,
  proposals: [],
  refused: 0,
  ...more,
});

const NOW = 1_800_000_000_000;
const look = (more: Partial<RulesLook> = {}): RulesLook => ({
  at: NOW - 5 * 60_000,
  project_id: null,
  read: 412,
  asked: { agent: "Claude Code", model: "Haiku 4.5", messages: 84, chats: 31 },
  found: 3,
  ...more,
});

describe("who reads the messages", () => {
  it("offers each agent on its smallest model first, by name, and once", () => {
    expect(readers([claude, codex])).toEqual([
      {
        key: "claude/",
        label: "Claude Code, Haiku 4.5",
        choice: { agent: "claude", model: null },
      },
      {
        key: "claude/opus",
        label: "Claude Code, Opus 5.6",
        choice: { agent: "claude", model: "opus" },
      },
      {
        key: "codex/",
        label: "Codex, its smallest model",
        choice: { agent: "codex", model: null },
      },
    ]);
  });
  it("offers none that is not here", () => {
    expect(readers([{ ...claude, ready: false }])).toEqual([]);
  });
  it("finds the chosen one in that list, however its smallest model was named", () => {
    for (const model of [null, "haiku"])
      expect(chosenReader(view({ choice: { agent: "claude", model } }))).toEqual({
        key: "claude/",
        agent: claude,
      });
    expect(chosenReader(view({ choice: { agent: "claude", model: "opus" } }))?.key).toBe(
      "claude/opus",
    );
  });
  it("finds nobody where nobody can read", () => {
    expect(chosenReader(view({ choice: null }))).toBeNull();
    expect(chosenReader(view({ agents: [] }))).toBeNull();
  });
});

describe("what the section says of a look", () => {
  it("counts in words", () => {
    expect(counted(1, "rule")).toBe("1 rule");
    expect(counted(1234, "message")).toBe("1,234 messages");
  });
  it("says that nothing was sent for as long as nobody was asked", () => {
    expect(goingOn(null)).toEqual({
      title: "Reading your messages on this computer",
      detail: "Nothing has been sent yet.",
    });
  });
  it("says who reads how much of it", () => {
    const asked = { agent: "Codex", model: "", messages: 1, chats: 1 };
    expect(goingOn(asked).title).toBe("Codex is reading 1 message");
    expect(goingOn(asked).detail).toMatch(/^From 1 chat\. /);
    expect(goingOn({ ...asked, model: "Mini", chats: 4 }).detail).toMatch(
      /^From 4 chats, on Mini\. /,
    );
  });
  it("says what came of it, and whether something still waits", () => {
    const by = "Claude Code read 84 messages from 31 chats, on Haiku 4.5, 5 minutes ago.";
    expect(cameTo(look(), 2, NOW)).toEqual({ title: "The last look found 3 rules", detail: by });
    expect(cameTo(look(), 0, NOW).detail).toBe(`${by} All of them are answered.`);
    expect(cameTo(look({ found: 1 }), 0, NOW)).toEqual({
      title: "The last look found 1 rule",
      detail: `${by} It is answered.`,
    });
    expect(cameTo(look({ found: 0 }), 0, NOW)).toEqual({
      title: "Nothing found that you keep repeating",
      detail: by,
    });
  });
  it("says that nobody was asked, and why", () => {
    const none = (more: Partial<RulesLook>) =>
      cameTo(look({ asked: null, found: 0, ...more }), 0, NOW);
    expect(none({ read: 0 })).toEqual({
      title: "Too few messages to look at",
      detail: "Looked 5 minutes ago. You wrote nothing in the last 30 days, so no agent was asked.",
    });
    expect(none({ read: 1, project_id: "p" }).detail).toBe(
      "Looked 5 minutes ago. You wrote one message in this project in the last 30 days, so no agent was asked.",
    );
    expect(none({ read: 2 })).toEqual({
      title: "Nothing new to look at",
      detail: "Looked 5 minutes ago. There were no new messages to compare, so no agent was asked.",
    });
  });
  it("says what another project's look left there", () => {
    expect(fromElsewhere(view())).toBeNull();
    expect(fromElsewhere(view({ proposals: [rule("a")], refused: 1 }))?.detail).toBe(
      "1 rule waits for your answer. 1 rule you said No to is not proposed again.",
    );
    expect(fromElsewhere(view({ proposals: [rule("a"), rule("b")] }))?.detail).toBe(
      "2 rules wait for your answer.",
    );
    expect(fromElsewhere(view({ refused: 2 }))?.detail).toBe(
      "2 rules you said No to are not proposed again.",
    );
  });
  it("says how often the person said it", () => {
    const message = { chat_id: "c", chat: "", project: "", at: 0, text: "" };
    expect(saidHowOften(rule("a", { chats: 5 }))).toBe("You said this in 5 chats");
    expect(saidHowOften(rule("a", { chats: 1, messages: [message, message] }))).toBe(
      "You said this 2 times in one chat",
    );
    expect(saidHowOften(rule("a", { chats: 1, messages: [message] }))).toBe(
      "You said this in one chat",
    );
  });
  it("has a sentence for every way a rule can let agents do more", () => {
    for (const words of Object.values(WIDENS)) expect(words).toMatch(/^With this, agents .+\.$/);
  });
});

describe("the list", () => {
  it("puts what contradicts each other together, where the first of it stands", () => {
    const list = [
      rule("a"),
      rule("b", { opposes: ["d"] }),
      rule("c"),
      rule("d", { opposes: ["b", "e"] }),
      rule("e", { opposes: ["d"] }),
    ];
    expect(grouped(list).map((group) => group.map(({ id }) => id))).toEqual([
      ["a"],
      ["b", "d", "e"],
      ["c"],
    ]);
  });
  it("stands a rule alone whose opposite is gone", () => {
    expect(grouped([rule("a", { opposes: ["gone"] })])).toHaveLength(1);
  });
  it("adds the chosen ones place by place, the person's own files first", () => {
    expect(
      additions([
        rule("a", { folder_id: "app" }),
        rule("b", { chosen: false }),
        rule("c"),
        rule("d", { folder_id: "site" }),
        rule("e", { folder_id: "app" }),
      ]),
    ).toEqual([
      { folder_id: null, rules: [{ id: "c", text: "Rule c." }] },
      {
        folder_id: "app",
        rules: [
          { id: "a", text: "Rule a." },
          { id: "e", text: "Rule e." },
        ],
      },
      { folder_id: "site", rules: [{ id: "d", text: "Rule d." }] },
    ]);
  });
  it("adds nothing nobody chose", () => {
    expect(additions([rule("a", { chosen: false })])).toEqual([]);
  });
});

describe("a change, before Rust has kept it", () => {
  const opposed = view({
    proposals: [
      rule("a", { chosen: true, opposes: ["b"] }),
      rule("b", { chosen: false, opposes: ["a"] }),
      rule("c"),
    ],
    refused: 2,
  });
  const chosen = ({ proposals }: RulesView) =>
    proposals.filter((each) => each.chosen).map(({ id }) => id);

  it("leaves the opposite out as one is chosen, and only then", () => {
    expect(chosen(withChange(opposed, "b", { type: "chosen", chosen: true }))).toEqual(["b", "c"]);
    expect(chosen(withChange(opposed, "a", { type: "chosen", chosen: false }))).toEqual(["c"]);
  });
  it("takes the words as one line, and the place", () => {
    const [first] = withChange(opposed, "a", { type: "words", rule: "  Two \n words " }).proposals;
    expect(first?.rule).toBe("Two words");
    const [moved] = withChange(opposed, "a", { type: "place", folder_id: "app" }).proposals;
    expect(moved?.folder_id).toBe("app");
  });
  it("takes a refused rule away, and what contradicted it stands alone", () => {
    const after = withChange(opposed, "a", { type: "refused", refused: true });
    expect(after.proposals.map(({ id, opposes }) => [id, opposes])).toEqual([
      ["b", []],
      ["c", []],
    ]);
    expect(after.refused).toBe(3);
  });
  it("changes nothing for a rule that is not there", () => {
    expect(withChange(opposed, "gone", { type: "refused", refused: true })).toBe(opposed);
  });
  it("takes away what stands in a file now, and what contradicts it", () => {
    expect(withAdded(opposed, ["b"]).proposals.map(({ id }) => id)).toEqual(["c"]);
  });
});

describe("the preview's own answers", () => {
  it("ask nobody before a look is asked for, and tell of each step", async () => {
    const { api, calls, asks, ends } = createRulesFixture("new", false);
    let told = 0;
    api.subscribe(() => {
      told += 1;
    });
    expect((await api.view({ type: "global" })).looking).toBeNull();
    await api.look({ type: "global" });
    expect((await api.view({ type: "global" })).looking?.asked).toBeNull();
    asks();
    expect((await api.view({ type: "global" })).looking?.asked?.agent).toBe("Claude Code");
    ends("eight");
    const after = await api.view({ type: "global" });
    expect([after.looking, after.last?.found, after.proposals.length]).toEqual([null, 8, 8]);
    expect(told).toBe(3);
    expect(calls().filter((call) => !call.startsWith("view:"))).toEqual(["look:global"]);
  });
});
