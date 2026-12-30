/**
 * Development-only imitation of what Rust answers to "Rules from your chats", for previews, tests
 * and browser checks. It keeps its rules in memory, looks only when it is asked to, and finds what
 * its scenario says. No agent is asked, and no message here is anybody's.
 */
import type {
  RuleChange,
  RuleMessage,
  RuleProposal,
  RulesAgent,
  RulesAsked,
  RulesView,
} from "../bindings";
import { type RulesApi, withAdded, withChange } from "../lib/chatRules";
import { targetKey } from "../lib/instructions";

/** How the section stands. A look that runs ends in the one that was asked for with it. */
export type RulesScenario =
  | "new"
  /** Ghost reads on this computer, and nobody was asked yet. */
  | "reading"
  /** An agent reads. */
  | "asked"
  | "none"
  | "few"
  | "nothing-new"
  | "three"
  | "eight"
  /** Two that contradict each other. */
  | "opposed"
  /** Words, names and places as long as they get. */
  | "long"
  | "failed"
  /** None of the agents that can read is here. */
  | "no-agent";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const AGENTS: readonly RulesAgent[] = [
  {
    agent: "claude",
    name: "Claude Code",
    maker: "Anthropic",
    ready: true,
    models: [
      { value: "haiku", name: "Haiku 4.5" },
      { value: "sonnet", name: "Sonnet 5.5" },
      { value: "opus", name: "Opus 5.6" },
    ],
    light: "haiku",
  },
  {
    agent: "codex",
    name: "Codex",
    maker: "OpenAI",
    ready: true,
    models: [
      { value: "gpt-5.5-mini", name: "GPT-5.5 Mini" },
      { value: "gpt-5.5", name: "GPT-5.5" },
    ],
    light: "gpt-5.5-mini",
  },
];

const ASKED: RulesAsked = { agent: "Claude Code", model: "Haiku 4.5", messages: 84, chats: 31 };

/** What somebody wrote: in which chat, how many days ago, and the words. */
type Wrote = readonly [chat: string, days: number, text: string];

function message([chat, days, text]: Wrote, project: string): RuleMessage {
  return {
    chat_id: `${project}/${chat}`,
    chat,
    project,
    at: Date.now() - days * DAY,
    text,
  };
}

function rule(
  id: string,
  words: string,
  project: string,
  wrote: readonly Wrote[],
  more: Partial<RuleProposal> = {},
): RuleProposal {
  const messages = wrote.map((each) => message(each, project));
  return {
    id,
    rule: words,
    chosen: true,
    folder_id: null,
    folders: [project === "Website" ? "site" : "app"],
    chats: new Set(messages.map((each) => each.chat_id)).size,
    messages,
    opposes: [],
    against: null,
    widens: null,
    ...more,
  };
}

const tests = () =>
  rule(
    "tests",
    "Run the tests before you say that something is done.",
    "auracode",
    [
      [
        "Sort the sidebar by last use",
        1,
        "did you run the tests? please run them before you say it is done",
      ],
      ["Steadier uploads", 3, "Again: the tests first, then tell me it's finished."],
      ["A menu for the header", 8, "it says done but two tests are red. always run them"],
      ["Rename the settings pages", 12, "Run the test suite before you say you're done."],
      ["Fix the flicker on open", 20, "tests?"],
    ],
    { folder_id: "app" },
  );

const plain = () =>
  rule("plain", "Answer in short, plain sentences, without em dashes.", "auracode", [
    ["Release notes", 2, "Shorter, please. And no em dashes."],
    ["Copy for the pricing page", 5, "no em dashes!!"],
    ["Explain the cache", 9, "Say it in two plain sentences."],
  ]);

const branch = () =>
  rule("branch", "Commit to a branch as you go, and never to main.", "Website", [
    ["New footer", 4, "Not on main. Make a branch and commit there as you go."],
    ["Faster pictures", 11, "why is this on main? always work on a branch"],
  ]);

const pnpm = () =>
  rule(
    "pnpm",
    "Use pnpm, not npm.",
    "Website",
    [
      ["New footer", 4, "pnpm, not npm"],
      ["New footer", 4, "This made a package-lock.json again. We use pnpm here."],
      ["Faster pictures", 11, "use pnpm please"],
    ],
    { folder_id: "site" },
  );

const asking = () =>
  rule(
    "asking",
    "Run commands without asking first.",
    "auracode",
    [
      ["Move the build to Vite", 6, "just run it, don't ask me every time"],
      ["Clean up the scripts", 15, "You don't have to ask before running a command."],
    ],
    { chosen: false, widens: "asking" },
  );

const tabs = () =>
  rule(
    "tabs",
    "Indent with tabs.",
    "Website",
    [
      ["New footer", 4, "tabs, please"],
      ["Faster pictures", 11, "The file has tabs, keep them."],
    ],
    { chosen: false, against: "Indent with two spaces.", folder_id: "site" },
  );

const pair = () => [
  rule(
    "every",
    "Write a test for every new function.",
    "auracode",
    [
      ["Steadier uploads", 3, "Every new function gets a test."],
      ["Parse the config twice", 17, "where is the test for this one? each function needs one"],
    ],
    { chosen: false, opposes: ["risky"] },
  ),
  rule(
    "risky",
    "Write tests only for what can break.",
    "auracode",
    [
      ["A menu for the header", 8, "Too many tests. Only test what can break."],
      ["Fix the flicker on open", 20, "we don't need a test for a getter"],
    ],
    { chosen: false, opposes: ["every"] },
  ),
];

const LONG_PATH =
  "apps/desktop/src/components/settings/instructions/rules/from/chats/a-file-with-a-name-that-does-not-end-anywhere-soon.tsx";

const long = () => [
  rule(
    "long",
    `Before you change ${LONG_PATH}, read the notes beside it, say in one sentence what you are about to do and why nothing smaller would do, and keep every name in it as it is.`,
    "a-project-with-a-name-that-is-longer-than-any-place-it-is-shown-in",
    Array.from(
      { length: 14 },
      (_, at): Wrote => [
        at % 2 === 0 ? `Everything about ${LONG_PATH}` : "",
        at * 2 + 1,
        `Read the notes first.\n\n${LONG_PATH} has a comment at its top.\n<img src=x onerror="document.title='read as a page'"> ${"Please read it before you touch anything. ".repeat(8)}`,
      ],
    ),
    { folder_id: "gone" },
  ),
  rule(
    "long-against",
    "Delete what is left over without asking.",
    "auracode",
    [["Tidy up", 2, "delete it, don't ask"]],
    {
      chosen: false,
      widens: "harm",
      against: `Never delete anything under ${LONG_PATH} unless somebody who knows it said so in the same chat.`,
    },
  ),
];

function start(scenario: RulesScenario): RulesView {
  const now = Date.now();
  const view: RulesView = {
    agents: AGENTS.map((agent) => ({ ...agent })),
    choice: { agent: "claude", model: null },
    looking: null,
    failed: null,
    last: null,
    since: null,
    proposals: [],
    refused: 0,
  };
  const found = (proposals: RuleProposal[], at = now - 4 * MINUTE): RulesView => ({
    ...view,
    last: { at, project_id: null, read: 412, asked: ASKED, found: proposals.length },
    since: at,
    proposals,
  });
  switch (scenario) {
    case "new":
      return view;
    case "reading":
      return { ...view, looking: { started_at: now, project_id: null, asked: null } };
    case "asked":
      return { ...view, looking: { started_at: now, project_id: null, asked: ASKED } };
    case "none":
      return found([]);
    case "few":
      return {
        ...view,
        last: { at: now, project_id: null, read: 1, asked: null, found: 0 },
        since: now,
      };
    case "nothing-new":
      return {
        ...view,
        last: { at: now, project_id: null, read: 412, asked: null, found: 0 },
        since: now,
      };
    case "three":
      return found([tests(), plain(), pnpm()]);
    case "eight":
      return found([tests(), plain(), branch(), pnpm(), asking(), tabs(), ...pair()]);
    case "opposed":
      return found([plain(), ...pair()]);
    case "long":
      return found(long());
    case "failed":
      return {
        ...view,
        failed:
          "Claude Code did not answer in the form Ghost asked for, so nothing was taken from it. Look again, or choose another model.",
      };
    case "no-agent":
      return { ...view, agents: AGENTS.map((agent) => ({ ...agent, ready: false })), choice: null };
  }
}

/** What Ghost itself reads in a rule's words (session/rules/widens.rs), as far as a preview needs. */
function widened(words: string): RuleProposal["widens"] {
  if (/without asking|never ask|don.t ask/i.test(words)) return "asking";
  return /skip|without (the )?tests/i.test(words) ? "checks" : null;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * `moves`: a look goes on by itself, as in the app. Without it, it waits for `asks` and `ends`: a
 * check looks at each step for as long as it needs.
 */
export function createRulesFixture(scenario: RulesScenario = "new", moves = true) {
  const calls: string[] = [];
  const hears = new Set<() => void>();
  let view = start(scenario);
  let refusal: string | null = null;
  const refused: RuleProposal[] = [];

  const show = (next: Partial<RulesView>) => {
    view = { ...view, ...next };
    for (const hear of hears) hear();
  };
  /** An answer that was asked to be a refusal, once. */
  const answer = () => {
    const why = refusal;
    refusal = null;
    if (why) throw new Error(why);
  };
  const asks = () => {
    if (view.looking) show({ looking: { ...view.looking, asked: ASKED } });
  };
  const ends = (how: RulesScenario) => {
    if (!view.looking) return;
    const { last, since, failed, proposals } = start(how);
    const { project_id } = view.looking;
    show({
      looking: null,
      failed,
      // One that failed leaves everything as it was: the next one reads the same.
      ...(failed ? {} : { last: last && { ...last, project_id, at: Date.now() }, since }),
      // The newest first.
      proposals: [...proposals, ...view.proposals],
    });
  };

  const api: RulesApi = {
    view: async (target) => {
      calls.push(`view:${targetKey(target)}`);
      return structuredClone(view);
    },
    look: async (target) => {
      calls.push(`look:${targetKey(target)}`);
      answer();
      const project_id = target.type === "global" ? null : "project";
      const looking = { started_at: Date.now(), project_id, asked: null };
      show({ looking, failed: null });
      if (!moves) return;
      void (async () => {
        await wait(1_500);
        if (view.looking !== looking) return;
        asks();
        const reading = view.looking;
        await wait(5_000);
        if (view.looking === reading) ends(view.last ? "none" : "eight");
      })();
    },
    stop: async () => {
      calls.push("stop");
      answer();
      show({ looking: null });
    },
    choose: async (choice) => {
      calls.push(`choose:${choice.agent}/${choice.model ?? ""}`);
      answer();
      show({ choice });
    },
    change: async (id: string, change: RuleChange) => {
      calls.push(`change:${id}:${JSON.stringify(change)}`);
      answer();
      if (change.type === "refused" && !change.refused) {
        const at = refused.findIndex((each) => each.id === id);
        const [back] = refused.splice(at, 1);
        if (!back) throw new Error("This rule is answered already.");
        const order = [...start("eight").proposals, ...long()].map((each) => each.id);
        show({
          refused: view.refused - 1,
          proposals: [...view.proposals, back].sort(
            (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
          ),
        });
        return;
      }
      const rule = view.proposals.find((each) => each.id === id);
      if (!rule) throw new Error("This rule is answered already.");
      if (change.type === "refused") refused.push(rule);
      const next = withChange(view, id, change);
      show({
        ...next,
        proposals: next.proposals.map((each) =>
          each.id === id && change.type === "words"
            ? { ...each, widens: widened(each.rule) }
            : each,
        ),
      });
    },
    forget: async () => {
      calls.push("forget");
      answer();
      refused.length = 0;
      show({ looking: null, failed: null, last: null, since: null, proposals: [], refused: 0 });
    },
    subscribe: (changed) => {
      hears.add(changed);
      return () => hears.delete(changed);
    },
  };
  return {
    api,
    calls: () => [...calls],
    /** The look that runs has read enough here and asks the agent. */
    asks,
    /** The look that runs ends, as this scenario says. */
    ends,
    /** The next thing that is asked for is refused. */
    refuses: (why: string) => {
      refusal = why;
    },
    /** These stand in a file now. */
    added: (ids: readonly string[]) => show(withAdded(view, ids)),
  };
}

export type RulesFixture = ReturnType<typeof createRulesFixture>;

declare global {
  interface Window {
    rulesFixture?: RulesFixture;
  }
}

/**
 * The one a preview's address names: `&rules=eight` is how the section stands, and with `&step` a
 * look that is begun there goes on when a check says so.
 */
export function rulesOfAddress(): RulesFixture {
  const address = new URLSearchParams(location.search);
  const scenario = (address.get("rules") as RulesScenario | null) ?? "new";
  window.rulesFixture = createRulesFixture(scenario, !address.has("step"));
  return window.rulesFixture;
}
