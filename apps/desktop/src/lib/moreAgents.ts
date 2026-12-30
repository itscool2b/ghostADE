import { learnAgentMarks } from "@ghost/ui/graphite";
import {
  type AddingAgent,
  type AddStep,
  type AgentAnswer,
  type AgentEntry,
  type AgentOrigin,
  type AgentSignIn,
  type AgentVariable,
  type AgentVariableInput,
  commands,
  type MoreAgents,
  type OfferedAgent,
  type OwnAgentInput,
  type OwnCommand,
} from "../bindings";
import { onAgentsChanged } from "./agentChanges";
import { formatBytes } from "./dataCleanup";
import { errorMessage } from "./errors";
import { settle } from "./ipc";
import { nameProblem } from "./projectEnv";
import { type TerminalTransport, terminalTransport } from "./terminal";

/**
 * The agents a person adds themselves (docs/more-agents.md): one of the public list, or a command
 * of their own. The core decides what may be added, fetches and starts it; no secret comes back.
 */
export interface MoreAgentsApi {
  /** The public list. The copy Ghost keeps answers at once; `refresh` waits for a new one. */
  list(refresh: boolean): Promise<MoreAgents>;
  /** How much there is to fetch, in bytes, when its place says so. */
  size(agentId: string): Promise<number | null>;
  /** What is on its way in, and what did not make it. */
  adding(): Promise<AddingAgent[]>;
  /** False: the person stopped it. */
  add(agentId: string, version: string): Promise<boolean>;
  /** Stops an agent on its way in, or puts away what its failure said. */
  stopAdding(agentId: string): Promise<void>;
  remove(agentId: string): Promise<void>;
  tryOwn(input: OwnAgentInput): Promise<AgentAnswer>;
  stopTrying(): Promise<void>;
  /** Answers the agent's id. */
  saveOwn(input: OwnAgentInput): Promise<string>;
  variables(agentId: string): Promise<AgentVariable[]>;
  setVariables(agentId: string, variables: AgentVariableInput[]): Promise<void>;
  /** Asks the agent again what it is and what it offers. */
  check(agentId: string): Promise<AgentAnswer>;
  /** A sign-in the agent does by itself. Answers once that is over. */
  signIn(agentId: string, method: string): Promise<void>;
  stopSignIn(agentId: string): Promise<void>;
  /** A sign-in the agent offers for a terminal. */
  signInTerminal(method: string): TerminalTransport;
  /** Whether bots and Software Factory may start it. */
  setUnattended(agentId: string, allowed: boolean): Promise<void>;
  /** Calls `changed` when an agent, or how far one has come, may read differently. */
  onChanged(changed: () => void): () => void;
}

export const moreAgentsApi: MoreAgentsApi = {
  list: (refresh) => settle(commands.moreAgents(refresh)),
  size: (agentId) => settle(commands.moreAgentSize(agentId)),
  adding: () => settle(commands.agentsBeingAdded()),
  add: (agentId, version) => settle(commands.agentAdd(agentId, version)),
  stopAdding: async (agentId) => {
    await settle(commands.agentAddStop(agentId));
  },
  remove: async (agentId) => {
    await settle(commands.agentRemove(agentId));
  },
  tryOwn: (input) => settle(commands.ownAgentTry(input)),
  stopTrying: async () => {
    await settle(commands.ownAgentTryStop());
  },
  saveOwn: (input) => settle(commands.ownAgentSave(input)),
  variables: (agentId) => settle(commands.agentVariables(agentId)),
  setVariables: async (agentId, variables) => {
    await settle(commands.agentSetVariables(agentId, variables));
  },
  check: (agentId) => settle(commands.agentCheck(agentId)),
  signIn: async (agentId, method) => {
    await settle(commands.agentSignIn(agentId, method));
  },
  stopSignIn: async (agentId) => {
    await settle(commands.agentSignInStop(agentId));
  },
  signInTerminal: (method) => ({
    ...terminalTransport,
    start: (id, agentId, size) =>
      settle(commands.agentSignInTerminal(id, agentId, method, size.rows, size.cols)),
  }),
  setUnattended: async (agentId, allowed) => {
    await settle(commands.agentSetUnattended(agentId, allowed));
  },
  onChanged: onAgentsChanged,
};

// ---- What the window holds of it ----

export interface MoreAgentsState {
  readonly list: MoreAgents | null;
  /** Why nothing could be read at all. */
  readonly error: string | null;
  /** The person asked for a new copy, and it is on its way. */
  readonly refreshing: boolean;
  readonly adding: readonly AddingAgent[];
}

const NOTHING: MoreAgentsState = { list: null, error: null, refreshing: false, adding: [] };

/** How long the list waits for changes to end before it is read again. */
const SETTLE_MS = 300;

/**
 * The list and what is on its way in, one for every surface that shows them. The list is asked for
 * when the first of them opens it, never before.
 */
export class MoreAgentsStore {
  #state = NOTHING;
  #listeners = new Set<() => void>();
  #unlisten: (() => void) | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #reading = 0;

  constructor(readonly api: MoreAgentsApi) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (this.#listeners.size === 1) {
      this.#unlisten = this.api.onChanged(() => void this.#changed());
      void this.#changed();
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0) return;
      this.#unlisten?.();
      this.#unlisten = null;
      clearTimeout(this.#timer);
    };
  };

  readonly getSnapshot = (): MoreAgentsState => this.#state;

  /** Reads the list, or `refresh` asks its server for a new copy. */
  async read(refresh = false): Promise<void> {
    const turn = ++this.#reading;
    if (refresh) this.#set({ refreshing: true });
    try {
      const list = await this.api.list(refresh);
      learnAgentMarks(list.agents);
      if (turn === this.#reading) this.#set({ list, error: null });
    } catch (reason) {
      // A copy that is there stays: what went wrong is said beside it.
      if (turn === this.#reading) this.#set({ error: errorMessage(reason) });
    } finally {
      if (turn === this.#reading) this.#set({ refreshing: false });
    }
  }

  async #changed(): Promise<void> {
    const before = this.#state.adding;
    let adding: readonly AddingAgent[];
    try {
      adding = await this.api.adding();
    } catch {
      return;
    }
    if (JSON.stringify(adding) !== JSON.stringify(before)) this.#set({ adding });
    // A download says how far it is four times a second: the list is the same meanwhile.
    const ids = (list: readonly AddingAgent[]) => list.map((agent) => agent.id).join("\n");
    if (this.#state.list === null || (adding.length > 0 && ids(adding) === ids(before))) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.read(), SETTLE_MS);
  }

  #set(part: Partial<MoreAgentsState>): void {
    this.#state = { ...this.#state, ...part };
    for (const listener of [...this.#listeners]) listener();
  }
}

const stores = new WeakMap<MoreAgentsApi, MoreAgentsStore>();

export function moreAgentsStore(api: MoreAgentsApi): MoreAgentsStore {
  let store = stores.get(api);
  if (!store) {
    store = new MoreAgentsStore(api);
    stores.set(api, store);
  }
  return store;
}

/** Every surface draws an added agent's own mark once the window has read it (AgentMark). */
export function teachMarks(agents: readonly AgentEntry[]): void {
  learnAgentMarks(
    agents.flatMap(({ id, name, added }) => (added ? [{ id, name, mark: added.mark }] : [])),
  );
}

// ---- The list ----

/** The agents people ask for by name, before the rest in the order of the alphabet. */
const ASKED_FOR = [
  "gemini",
  "github-copilot-cli",
  "kimi-code",
  "qwen-code",
  "goose",
  "amp-acp",
  "factory-droid",
  "mistral-vibe",
];

/** How many rows stand there before the rest is asked for. */
export const FIRST_ROWS = ASKED_FOR.length;

/** The list as it is shown: what cannot be added on this computer comes last. */
export function inOrder(agents: readonly OfferedAgent[]): OfferedAgent[] {
  const place = (agent: OfferedAgent) => {
    if (agent.offer.state === "closed") return ASKED_FOR.length + 1;
    const at = ASKED_FOR.indexOf(agent.id);
    return at < 0 ? ASKED_FOR.length : at;
  };
  return [...agents].sort(
    (a, b) => place(a) - place(b) || a.name.localeCompare(b.name, "en-US", { sensitivity: "base" }),
  );
}

/** The day the kept list is from, with its year once that is over. */
export function listDay(at: number, now = Date.now()): string {
  const day = new Date(at);
  const past = day.getFullYear() !== new Date(now).getFullYear();
  return day.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(past ? { year: "numeric" } : {}),
  });
}

/** The agents whose name, maker, line or license hold every word of `query`. */
export function matching(agents: readonly OfferedAgent[], query: string): OfferedAgent[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...agents];
  return agents.filter((agent) => {
    const text = [agent.name, agent.id, agent.maker, agent.description, agent.license]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** "Google · Apache-2.0": who made it and what it may be used under. */
export function byLine(agent: { maker: string | null; license: string | null }): string {
  return [agent.maker, licenseWords(agent.license)].filter(Boolean).join(" · ");
}

/** A license by its name; the list writes "proprietary" for a program that is its maker's alone. */
export function licenseWords(license: string | null): string | null {
  if (license === null) return null;
  return license.toLowerCase() === "proprietary" ? "Not open source" : license;
}

/** Where the program comes from, in one line. */
export function originWords(origin: AgentOrigin): string {
  switch (origin.type) {
    case "npm":
      return `npm, ${origin.package} ${origin.version}`;
    case "python":
      return `PyPI, ${origin.package} ${origin.version}`;
    case "download":
      return `${origin.host}, checked against the list's checksum`;
    case "command":
      return "A command of your own";
  }
}

/** How much there is to fetch. Of a package its server knows its own size only. */
export function sizeWords(bytes: number | null, origin: AgentOrigin): string {
  if (bytes === null) return "Its server does not say";
  const size = formatBytes(bytes);
  return origin.type === "download" ? size : `${size}, and the packages it uses`;
}

/** How far an agent on its way in is. */
export function stepWords(step: AddStep): string {
  switch (step.step) {
    case "downloading":
      if (step.received === 0) return "Starting the download";
      return step.total
        ? `${formatBytes(step.received)} of ${formatBytes(step.total)}`
        : `${formatBytes(step.received)} so far`;
    case "installing":
      return "Installing";
    case "checking":
      return "Starting it once";
    case "failed":
      return step.message;
  }
}

/** How much of it is there, from 0 to 1, when that is known. */
export function stepShare(step: AddStep): number | null {
  if (step.step !== "downloading" || !step.total) return null;
  return Math.min(1, step.received / step.total);
}

// ---- An agent that was removed ----

/**
 * Whether a chat's agent is one the person added and has taken away again: Ghost's own agents are
 * always in the list, installed or not, and one of their other connections counts as them.
 */
export function agentGone(agents: readonly AgentEntry[] | null, agentId: string): boolean {
  if (!agents?.length || agentId === "mock") return false;
  return !agents.some(
    (agent) =>
      agent.id === agentId || agent.connections?.options.some((option) => option.id === agentId),
  );
}

// ---- What an agent answers ----

/** What an agent said about itself, in sentences. */
export function answerWords(answer: AgentAnswer): string[] {
  return [
    answer.images ? "It takes pictures." : "It takes no pictures.",
    answer.resumes
      ? "It goes on with a chat after it was stopped."
      : "Once it is stopped, it does not remember a chat. What was said stays here to read.",
  ];
}

/** "Gemini CLI 0.74.1", as the agent calls itself, when it does. */
export function answeredAs(answer: AgentAnswer): string | null {
  if (answer.name === null) return answer.version;
  return answer.version === null ? answer.name : `${answer.name} ${answer.version}`;
}

/** What a way to sign in asks of the person. */
export function signInWords(way: AgentSignIn): string {
  if (way.description) return way.description;
  switch (way.kind.type) {
    case "agent":
      return "Opens your browser.";
    case "terminal":
      return "Runs the agent's own sign-in in a terminal.";
    case "variables":
      return `Asks for ${listWords(way.kind.names)}.`;
    case "unknown":
      return "Ghost does not know this way. Sign in with the program itself.";
  }
}

/** "A", "A and B", "A, B and 3 more". */
export function listWords(names: readonly string[], most = 3): string {
  const shown = names.slice(0, names.length > most ? most - 1 : most);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} and ${rest} more`;
  if (shown.length < 2) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

// ---- A command of one's own ----

/** A program a path ends in on Windows, with or without spaces before it. */
const WINDOWS_PROGRAM = /^(.*?\.(?:exe|cmd|bat|com))(?:\s+(.*))?$/i;

/**
 * A whole line as people copy it, `npx -y my-agent --acp`, parted into the program and its
 * arguments. `null`: it names a program and nothing else. A path with spaces is one program when
 * it stands in quotes, ends as programs do on Windows, or goes on with nothing like an option.
 */
export function partLine(line: string): OwnCommand | null {
  const text = line.trim();
  const parted = (program: string, rest: string | undefined): OwnCommand | null => {
    const args = (rest ?? "").trim();
    return args === "" && program === text ? null : { program, arguments: args };
  };
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, 1);
    return end > 1 ? parted(text.slice(1, end), text.slice(end + 1)) : null;
  }
  const windows = WINDOWS_PROGRAM.exec(text);
  if (windows?.[1]) return parted(windows[1], windows[2]);
  const space = text.search(/\s/);
  if (space < 0) return null;
  const path = /^(?:[a-z]:|[\\/~.])/i.test(text);
  const cut = path ? text.search(/\s+-/) : space;
  return cut < 0 ? null : parted(text.slice(0, cut), text.slice(cut));
}

/** A variable as a form holds it. */
export interface VariableDraft {
  readonly key: number;
  readonly name: string;
  readonly value: string;
  readonly secret: boolean;
  /** It has a value already, which was not typed here. */
  readonly kept: boolean;
  /** Its value was sealed under a key that is gone: it has to be typed again. */
  readonly unreadable: boolean;
}

let nextKey = 0;

export function draftVariable(part: Partial<Omit<VariableDraft, "key">> = {}): VariableDraft {
  nextKey += 1;
  return {
    key: nextKey,
    name: "",
    value: "",
    secret: false,
    kept: false,
    unreadable: false,
    ...part,
  };
}

/** The variables an agent has, as a form starts with them. */
export function draftsOf(variables: readonly AgentVariable[]): VariableDraft[] {
  return variables.map((variable) =>
    draftVariable({
      name: variable.name,
      value: variable.value ?? "",
      secret: variable.secret,
      kept: !variable.unreadable,
      unreadable: variable.unreadable,
    }),
  );
}

/** What has to be put right before the variables are saved, or null. The core checks them too. */
export function variablesProblem(drafts: readonly VariableDraft[]): string | null {
  const names = new Set<string>();
  for (const draft of drafts) {
    const name = draft.name.trim();
    if (name === "") {
      if (draft.value !== "") return "Give every variable a name.";
      continue;
    }
    const problem = nameProblem(name);
    if (problem) return `${name}: ${problem}`;
    // Windows takes the two for one variable.
    const same = name.toUpperCase();
    if (names.has(same)) return `${name} stands there twice.`;
    names.add(same);
    if (draft.value === "" && !draft.kept && (draft.secret || draft.unreadable))
      return `Give ${name} a value.`;
  }
  return null;
}

/** What is given to the core: a value left alone stays the one it is. Empty rows are left out. */
export function inputsOf(drafts: readonly VariableDraft[]): AgentVariableInput[] {
  return drafts
    .filter((draft) => draft.name.trim() !== "" || draft.value !== "")
    .map((draft) => ({
      name: draft.name.trim(),
      value: draft.kept && draft.secret && draft.value === "" ? null : draft.value,
      secret: draft.secret,
    }));
}
