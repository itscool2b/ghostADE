import {
  type ConfigChoice,
  type ConfigOption,
  type ConfigValue,
  commands,
  type SessionLists,
  type SideAnswer,
  type SideAsk,
  type SideAsker,
  type SideChats,
  type SideChoice,
  type SideExchange,
} from "../bindings";
import { settle } from "./ipc";
import { standardSpeed } from "./speed";

/** Deliberately separate from Transport's chat actions. An answer is never a writable chat. */
export interface SideApi {
  list(about: string): Promise<SideChats>;
  history(about: string, id: string): Promise<SideExchange[]>;
  models(agentId: string): Promise<SideAsker>;
  ask(question: SideAsk): Promise<SideAnswer>;
  stop(about: string): Promise<void>;
}

export const sideApi: SideApi = {
  list: (about) => settle(commands.sideChats(about)),
  history: (about, id) => settle(commands.sideHistory(about, id)),
  models: (id) => settle(commands.sideModels(id)),
  ask: (ask) => settle(commands.sideAsk(ask)),
  stop: async (about) => {
    await settle(commands.sideStop(about));
  },
};

export const checkClaim = "Did it do what it said?";

const fallback: ConfigChoice = { value: "", name: "Default", description: null, group: null };

export function sideLists(asker: SideAsker, choice: SideChoice): SessionLists {
  const options: ConfigOption[] = [];
  function add(id: "model" | "effort" | "speed", name: string, values: ConfigChoice[]) {
    if (!values.length && id !== "model") return;
    const value = choice[id];
    const current = values.find((v) => v.value === value)?.value ?? "";
    const option: ConfigOption = {
      id,
      category: id,
      name,
      description: null,
      pending: null,
      kind: {
        type: "select",
        current,
        choices: current || id === "speed" ? values : [fallback, ...values],
      },
    };
    if (id === "speed" && !current) {
      const standard = standardSpeed(option);
      if (standard?.type === "choice" && option.kind.type === "select")
        option.kind.current = standard.value;
    }
    options.push(option);
  }
  add("model", "Model", asker.models);
  add("effort", "Thinking", asker.levels[choice.model ?? ""] ?? []);
  add("speed", "Speed", asker.speeds[choice.model ?? ""] ?? []);
  return {
    revision: 1,
    options,
    capabilities: null,
    commands: [],
    autonomy: { requested: "ask", auto_answer: { type: "never" }, native_mode: null, note: null },
  };
}

export function sideOption(choice: SideChoice, id: string, next: ConfigValue): SideChoice {
  if (next.type !== "choice") return choice;
  const value = next.value || null;
  if (id === "model" && choice.model !== value)
    return { agent_id: choice.agent_id, model: value, effort: null, speed: null };
  if (id === "effort" || id === "speed") return { ...choice, [id]: value };
  return choice;
}

export function quoteSide(answer: string): string {
  return (
    "From the side chat\n" +
    answer
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n")
  );
}
