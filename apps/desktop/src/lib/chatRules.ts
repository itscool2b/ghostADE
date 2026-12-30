import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  commands,
  type InstructionsAddedRule,
  type InstructionsTarget,
  type RuleChange,
  type RuleProposal,
  type RulesAgent,
  type RulesAsked,
  type RulesChoice,
  type RulesLook,
  type RulesView,
  type RuleWidens,
} from "../bindings";
import { onAgentsChanged } from "./agentChanges";
import { inTauri, settle } from "./ipc";
import { ago } from "./plugins/format";

/*
 * "Rules from your chats" on the Instructions page (docs/instructions.md): what the person keeps
 * telling agents, proposed as lines for their instruction files. Rust reads the messages, asks the
 * agent and keeps what came of it. Here are its commands, and what the page says about their
 * answers. Nothing in this file begins a look: only the page's button does (`look`).
 */

/** The window event Rust sends when the section reads differently (src-tauri/src/rules.rs). */
export const RULES_CHANGED = "ghost-rules-changed";

/** How many rules wait for an answer at most (ghost-protocol/src/rules.rs). */
export const MOST_OPEN = 8;
/** The longest rule, in characters. */
export const RULE_CHARS = 300;

export interface RulesApi {
  view(target: InstructionsTarget): Promise<RulesView>;
  /** Begins a look: messages are read, and some of them go to the chosen agent. */
  look(target: InstructionsTarget): Promise<void>;
  stop(): Promise<void>;
  choose(choice: RulesChoice): Promise<void>;
  change(id: string, change: RuleChange): Promise<void>;
  forget(): Promise<void>;
  /** Told whenever `view` may answer differently. */
  subscribe(changed: () => void): () => void;
}

function subscribe(changed: () => void): () => void {
  if (!inTauri()) return () => {};
  let disposed = false;
  let stop: UnlistenFn | null = null;
  void listen(RULES_CHANGED, () => {
    if (!disposed) changed();
  })
    .then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    })
    .catch(() => {});
  // One that was installed, or that has other models now, can read them too.
  const agents = onAgentsChanged(changed);
  return () => {
    disposed = true;
    stop?.();
    stop = null;
    agents();
  };
}

export const rulesApi: RulesApi = {
  view: (target) => settle(commands.rulesView(target)),
  look: async (target) => {
    await settle(commands.rulesLook(target));
  },
  stop: async () => {
    await settle(commands.rulesStop());
  },
  choose: async (choice) => {
    await settle(commands.rulesChoose(choice));
  },
  change: async (id, change) => {
    await settle(commands.rulesChange(id, change));
  },
  forget: async () => {
    await settle(commands.rulesForget());
  },
  subscribe,
};

/* ------------------------------------------------------------------- who reads */

/** One agent on one of its models, as the list offers it. */
export interface Reader {
  readonly key: string;
  readonly label: string;
  readonly choice: RulesChoice;
}

const SMALLEST = "its smallest model";

function readerKey(agent: string, model: string | null): string {
  return `${agent}/${model ?? ""}`;
}

/** Every agent that is here and can read, on its smallest model first. */
export function readers(agents: readonly RulesAgent[]): Reader[] {
  return agents
    .filter((agent) => agent.ready)
    .flatMap(({ agent, name, light, models }) => [
      {
        key: readerKey(agent, null),
        label: `${name}, ${models.find((model) => model.value === light)?.name ?? SMALLEST}`,
        choice: { agent, model: null },
      },
      ...models
        .filter((model) => model.value !== light)
        .map((model) => ({
          key: readerKey(agent, model.value),
          label: `${name}, ${model.name}`,
          choice: { agent, model: model.value },
        })),
    ]);
}

/** The agent that reads, and which line of the list it is. None: no agent that can is here. */
export function chosenReader(
  view: RulesView,
): { readonly key: string; readonly agent: RulesAgent } | null {
  const { choice } = view;
  const agent = choice && view.agents.find((known) => known.agent === choice.agent);
  if (!choice || !agent) return null;
  // The smallest is one line, whether it was chosen by name or left to Ghost.
  const model = choice.model === agent.light ? null : choice.model;
  return { key: readerKey(agent.agent, model), agent };
}

/* ----------------------------------------------------------------- what is said */

/** "1 message", "84 messages". */
export function counted(count: number, one: string): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`;
}

const onModel = (model: string) => (model ? `, on ${model}` : "");

/** A line of the section and what stands under it. */
export interface Said {
  readonly title: string;
  readonly detail: string;
}

/** How a look that runs is going. */
export function goingOn(asked: RulesAsked | null): Said {
  if (!asked)
    return {
      title: "Reading your messages on this computer",
      detail: "Nothing has been sent yet.",
    };
  return {
    title: `${asked.agent} is reading ${counted(asked.messages, "message")}`,
    detail: `From ${counted(asked.chats, "chat")}${onModel(asked.model)}. It can take a few minutes, and goes on when you leave this page.`,
  };
}

/** What the last look came to. `waiting`: how many rules still wait for an answer. */
export function cameTo(look: RulesLook, waiting: number, now: number): Said {
  const { asked, found, read, at } = look;
  const when = ago(at, now);
  if (!asked) {
    const where = look.project_id === null ? "" : " in this project";
    return read < 2
      ? {
          title: "Too few messages to look at",
          detail: `Looked ${when}. You wrote ${read === 0 ? "nothing" : "one message"}${where} in the last 30 days, so no agent was asked.`,
        }
      : {
          title: "Nothing new to look at",
          detail: `Looked ${when}. There were no new messages to compare, so no agent was asked.`,
        };
  }
  const by = `${asked.agent} read ${counted(asked.messages, "message")} from ${counted(asked.chats, "chat")}${onModel(asked.model)}, ${when}.`;
  if (found === 0) return { title: "Nothing found that you keep repeating", detail: by };
  return {
    title: `The last look found ${counted(found, "rule")}`,
    detail: waiting === 0 ? `${by} ${found === 1 ? "It is" : "All of them are"} answered.` : by,
  };
}

/** What stands there from looks at other chats than the page is open on. */
export function fromElsewhere({ proposals, refused }: RulesView): Said | null {
  if (proposals.length === 0 && refused === 0) return null;
  return {
    title: "Kept from an earlier look",
    detail: [
      proposals.length > 0
        ? `${counted(proposals.length, "rule")} ${proposals.length === 1 ? "waits" : "wait"} for your answer.`
        : "",
      refused > 0
        ? `${counted(refused, "rule")} you said No to ${refused === 1 ? "is" : "are"} not proposed again.`
        : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** Why a rule is proposed: how often the person said it. */
export function saidHowOften({ chats, messages }: RuleProposal): string {
  if (chats > 1) return `You said this in ${chats} chats`;
  return messages.length > 1
    ? `You said this ${messages.length} times in one chat`
    : "You said this in one chat";
}

/** What a rule that lets agents do more than now does, said beside it. */
export const WIDENS: Readonly<Record<RuleWidens, string>> = {
  asking: "With this, agents stop asking you first.",
  checks: "With this, agents skip a check.",
  harm: "With this, agents do something that is hard to take back.",
  more: "With this, agents may do more than they do now.",
};

/* ------------------------------------------------------------------- the list */

/** Rules that say the opposite of each other stand together, each of the others alone. */
export function grouped(proposals: readonly RuleProposal[]): RuleProposal[][] {
  const left = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const groups: RuleProposal[][] = [];
  for (const first of proposals) {
    if (!left.delete(first.id)) continue;
    const group = [first];
    // It grows while it is read: the opposite of an opposite stands here too.
    for (const member of group)
      for (const id of member.opposes) {
        const other = left.get(id);
        if (other && left.delete(id)) group.push(other);
      }
    groups.push(group);
  }
  return groups;
}

/**
 * The section as it will be once `change` is kept: a choice shows at once, and the next answer of
 * Rust's stands in its place. What a change does is Rust's to say (chatstore/rules.rs): choosing one
 * of two that contradict each other leaves the other out.
 */
export function withChange(view: RulesView, id: string, change: RuleChange): RulesView {
  if (!view.proposals.some((proposal) => proposal.id === id)) return view;
  const each = (to: (proposal: RuleProposal) => RuleProposal): RulesView => ({
    ...view,
    proposals: view.proposals.map(to),
  });
  switch (change.type) {
    case "words": {
      const rule = change.rule.split(/\s+/).filter(Boolean).join(" ");
      return each((proposal) => (proposal.id === id ? { ...proposal, rule } : proposal));
    }
    case "place":
      return each((proposal) =>
        proposal.id === id ? { ...proposal, folder_id: change.folder_id } : proposal,
      );
    case "chosen":
      return each((proposal) =>
        proposal.id === id
          ? { ...proposal, chosen: change.chosen }
          : change.chosen && proposal.opposes.includes(id)
            ? { ...proposal, chosen: false }
            : proposal,
      );
    case "refused":
      if (!change.refused) return view;
      return {
        ...view,
        refused: view.refused + 1,
        proposals: view.proposals
          .filter((proposal) => proposal.id !== id)
          .map((proposal) => ({
            ...proposal,
            opposes: proposal.opposes.filter((other) => other !== id),
          })),
      };
  }
}

/** The section once these stand in a file: they are answered, and so is what contradicts them. */
export function withAdded(view: RulesView, ids: readonly string[]): RulesView {
  return {
    ...view,
    proposals: view.proposals.filter(
      ({ id, opposes }) => !ids.includes(id) && !opposes.some((other) => ids.includes(other)),
    ),
  };
}

/** The chosen rules that go into one place's files. */
export interface Addition {
  /** None: the person's own files, for every project. */
  readonly folder_id: string | null;
  readonly rules: InstructionsAddedRule[];
}

/** What "Add 3 rules" writes, place by place: everywhere first, then the projects as they come. */
export function additions(proposals: readonly RuleProposal[]): Addition[] {
  const places = new Map<string | null, InstructionsAddedRule[]>();
  for (const { id, rule, folder_id } of proposals.filter(({ chosen }) => chosen))
    places.set(folder_id, [...(places.get(folder_id) ?? []), { id, text: rule }]);
  return [...places]
    .map(([folder_id, rules]) => ({ folder_id, rules }))
    .sort((a, b) => Number(a.folder_id !== null) - Number(b.folder_id !== null));
}
