/**
 * Agents a person adds, as the core answers about them, for the previews: the public list from the
 * copy the Rust tests read, one that is added step by step, commands of one's own, variables and
 * sign-ins. Nothing is fetched, installed or started.
 */
import registry from "../../../../crates/ghost-agents/src/registry/list-2026-12-30.json";
import type {
  AddedAgent,
  AddingAgent,
  AgentAnswer,
  AgentEntry,
  AgentOrigin,
  AgentSignIn,
  AgentVariable,
  AgentVariableInput,
  MarkImage,
  MoreAgents,
  OfferedAgent,
  OwnAgentInput,
} from "../bindings";
import type { MoreAgentsApi } from "../lib/moreAgents";
import type { TerminalTransport } from "../lib/terminal";

/** What Ghost drives itself, and what stands for one of those: never offered. */
const GHOSTS_OWN = new Set([
  "antigravity-acp",
  "claude-acp",
  "codex-acp",
  "cursor",
  "grok-build",
  "opencode",
  "opencode-v2",
  "pi-acp",
]);

/** Marks made for the fixture: two of one colour, one with colours of its own, one broken. */
const drawing = (shapes: string) =>
  `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${shapes}</svg>`)}`;
const MARKS: Readonly<Record<string, MarkImage>> = {
  gemini: {
    address: drawing(
      '<path d="M8 0c.6 4.6 3.4 7.4 8 8-4.6.6-7.4 3.4-8 8-.6-4.6-3.4-7.4-8-8 4.6-.6 7.4-3.4 8-8z"/>',
    ),
    plain: true,
  },
  goose: {
    address: drawing('<circle cx="6" cy="5" r="3"/><path d="M6 8c0 4 3 6 8 5-1-4-3-6-8-5z"/>'),
    plain: true,
  },
  "qwen-code": {
    address: drawing(
      '<rect width="16" height="16" rx="4" fill="#615ced"/><circle cx="8" cy="8" r="4" fill="#fff"/>',
    ),
    plain: false,
  },
  "kimi-code": { address: "data:image/svg+xml;base64,PHN2Zz4=", plain: true },
};

interface Listed {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly authors?: readonly string[];
  readonly license?: string;
  readonly license_url?: string;
  readonly website?: string;
  readonly repository?: string;
  readonly distribution: {
    readonly npx?: { readonly package: string };
    readonly uvx?: { readonly package: string };
    readonly binary?: Readonly<
      Record<string, { readonly archive: string; readonly sha256?: string }>
    >;
  };
}

function offered(agent: Listed): OfferedAgent {
  const { npx, uvx, binary } = agent.distribution;
  const file = binary?.["windows-x86_64"];
  const at = npx?.package.lastIndexOf("@") ?? -1;
  const origin: AgentOrigin = npx
    ? { type: "npm", package: npx.package.slice(0, at), version: npx.package.slice(at + 1) }
    : uvx
      ? { type: "python", package: uvx.package.split(/==|@/)[0] ?? "", version: agent.version }
      : { type: "download", host: file ? new URL(file.archive).host : "" };
  const closed =
    npx || uvx
      ? null
      : file === undefined
        ? "Not made for Windows."
        : file.sha256
          ? null
          : "The list names no checksum for it, so Ghost cannot tell whether what arrives is the right file. Install it yourself, then add its command under Add your own.";
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    version: agent.version,
    // As the core reads them: a name without the address beside it, and no address alone.
    maker:
      agent.authors
        ?.map((name) => name.replace(/\s*<.*>$/, ""))
        .filter((name) => !name.includes("@"))
        .join(", ") || null,
    license: agent.license ?? null,
    license_url: agent.license_url ?? null,
    website: agent.website ?? null,
    repository: agent.repository ?? null,
    mark: MARKS[agent.id] ?? null,
    origin,
    offer: closed === null ? { state: "open" } : { state: "closed", reason: closed },
  };
}

const LIST: readonly OfferedAgent[] = (registry.agents as unknown as readonly Listed[])
  .filter((agent) => !GHOSTS_OWN.has(agent.id))
  .map(offered);

const BROWSER: AgentSignIn = {
  id: "oauth",
  name: "Google account",
  description: null,
  kind: { type: "agent" },
};
const KEY: AgentSignIn = {
  id: "key",
  name: "API key",
  description: null,
  kind: { type: "variables", names: ["GEMINI_API_KEY"] },
};
const TERMINAL: AgentSignIn = {
  id: "terminal",
  name: "Its own login",
  description: null,
  kind: { type: "terminal" },
};
const LATER: AgentSignIn = {
  id: "passkey",
  name: "Passkey",
  description: null,
  kind: { type: "unknown" },
};

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** How the fixture answers, by what a check or a picture asks for. */
export interface MoreAgentsPlan {
  /**
   * The list: `old` cannot be read anew, `none` never could, `waits` is still being read, `empty`
   * came without an agent.
   */
  readonly list?: "old" | "none" | "waits" | "empty";
  /** Adding one: it stands still while its file arrives, fails, or does not answer once added. */
  readonly adds?: "slow" | "fail" | "silent";
  /** A sign-in in the browser: never ends, or fails. */
  readonly signs?: "waits" | "fail";
  /** The agents added already, by id; `own` is a command of the person's own. */
  readonly added?: readonly string[];
}

/** The core's side of it. `agents` are the entries the fixture lists, changed in place. */
export class FakeMoreAgents implements MoreAgentsApi {
  /** What was asked, in order, for the checks. No value of a variable is in it. */
  readonly calls: string[] = [];
  readonly #agents: AgentEntry[];
  readonly #plan: MoreAgentsPlan;
  readonly #changed: () => void;
  readonly #listeners = new Set<() => void>();
  readonly #adding = new Map<string, AddingAgent>();
  readonly #variables = new Map<string, AgentVariable[]>();
  #trying: ((reason: Error) => void) | null = null;
  #signing: ((reason: Error) => void) | null = null;
  #offline: boolean;

  constructor(agents: AgentEntry[], changed: () => void, plan: MoreAgentsPlan = {}) {
    this.#agents = agents;
    this.#changed = changed;
    this.#plan = plan;
    this.#offline = plan.list === "none" || plan.list === "old";
    for (const id of plan.added ?? []) {
      if (id === "own") this.#stand(ownEntry("own-house-agent", "House agent"));
      else this.#stand(this.#entry(id));
    }
  }

  readonly onChanged = (changed: () => void) => {
    this.#listeners.add(changed);
    return () => {
      this.#listeners.delete(changed);
    };
  };

  async list(refresh: boolean): Promise<MoreAgents> {
    this.calls.push(refresh ? "list again" : "list");
    if (this.#plan.list === "waits") return new Promise(() => {});
    if (refresh) await pause(500);
    const trouble = "Ghost could not read the list: the server did not answer.";
    if (this.#plan.list === "none") return { agents: [], read_at: null, notice: trouble };
    const added = new Set(this.#agents.filter((agent) => agent.added).map((agent) => agent.id));
    return {
      agents:
        this.#plan.list === "empty"
          ? []
          : LIST.map((agent) =>
              added.has(agent.id) ? { ...agent, offer: { state: "added" } } : agent,
            ),
      read_at: this.#offline ? Date.UTC(2026, 10, 28, 12) : Date.now() - 60_000,
      notice: this.#offline ? trouble : null,
    };
  }

  async size(agentId: string): Promise<number | null> {
    await pause(120);
    const origin = LIST.find((agent) => agent.id === agentId)?.origin.type;
    return origin === "npm" ? 61_400_000 : origin === "download" ? 48_300_000 : null;
  }

  readonly adding = async () => [...this.#adding.values()];

  async add(agentId: string, version: string): Promise<boolean> {
    this.calls.push(`add ${agentId} ${version}`);
    const agent = LIST.find((one) => one.id === agentId);
    if (!agent) throw new Error("This agent is not in the public list any more. Refresh the list.");
    const total = 48_300_000;
    const at = (step: AddingAgent["step"]) => {
      this.#adding.set(agentId, { id: agentId, name: agent.name, step });
      this.#tell();
    };
    const stopped = () => !this.#adding.has(agentId);
    at({ step: "downloading", received: 0, total });
    for (let part = 1; part <= 4; part += 1) {
      await pause(120);
      if (stopped()) return false;
      at({ step: "downloading", received: Math.round((total * part) / 4), total });
      while (this.#plan.adds === "slow" && part === 2) {
        await pause(100);
        if (stopped()) return false;
      }
    }
    if (this.#plan.adds === "fail") {
      const message =
        "What arrived does not match the checksum the list names, so Ghost deleted it. Nothing was added.";
      at({ step: "failed", message });
      throw new Error(message);
    }
    at({ step: "installing" });
    await pause(120);
    if (stopped()) return false;
    at({ step: "checking" });
    await pause(200);
    this.#adding.delete(agentId);
    this.#stand(this.#entry(agentId, this.#plan.adds === "silent"));
    this.#tell();
    return true;
  }

  async stopAdding(agentId: string): Promise<void> {
    this.calls.push(`stop ${agentId}`);
    this.#adding.delete(agentId);
    this.#tell();
  }

  async remove(agentId: string): Promise<void> {
    this.calls.push(`remove ${agentId}`);
    await pause(150);
    const at = this.#agents.findIndex((agent) => agent.id === agentId);
    if (at >= 0) this.#agents.splice(at, 1);
    this.#tell();
  }

  async tryOwn(input: OwnAgentInput): Promise<AgentAnswer> {
    this.calls.push(`try ${input.command.program} ${input.command.arguments}`.trimEnd());
    await new Promise<void>((done, stop) => {
      this.#trying = stop;
      if (!input.command.program.includes("slow")) setTimeout(done, 300);
    });
    if (input.command.program.includes("wrong"))
      throw new Error(
        "It answered, but not in the Agent Client Protocol. Many agents need an argument for that, such as acp or --acp.",
      );
    return answer("House agent", "2.4.0", []);
  }

  async stopTrying(): Promise<void> {
    this.calls.push("stop trying");
    this.#trying?.(new Error("Stopped."));
  }

  async saveOwn(input: OwnAgentInput): Promise<string> {
    this.calls.push(`save ${input.name}: ${input.command.program} ${input.command.arguments}`);
    await pause(100);
    const id = input.id ?? `own-${input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const entry = ownEntry(id, input.name, input.command);
    const at = this.#agents.findIndex((agent) => agent.id === id);
    if (at >= 0) this.#agents[at] = entry;
    else this.#stand(entry);
    await this.setVariables(id, input.variables);
    return id;
  }

  async variables(agentId: string): Promise<AgentVariable[]> {
    return structuredClone(this.#variables.get(agentId) ?? []);
  }

  async setVariables(agentId: string, variables: AgentVariableInput[]): Promise<void> {
    this.calls.push(`variables ${agentId}: ${variables.map(({ name }) => name).join(" ")}`);
    this.#variables.set(
      agentId,
      variables.map(({ name, value, secret }) => ({
        name,
        secret,
        value: secret ? null : value,
        unreadable: false,
      })),
    );
    this.#change(agentId, { variables: variables.map(({ name }) => name) });
  }

  async check(agentId: string): Promise<AgentAnswer> {
    this.calls.push(`check ${agentId}`);
    await pause(300);
    const said = answer("gemini-cli-acp", "0.74.1", [BROWSER, KEY, TERMINAL, LATER]);
    this.#change(agentId, { trouble: null, answer: said });
    return said;
  }

  async signIn(agentId: string, method: string): Promise<void> {
    this.calls.push(`sign in ${agentId} ${method}`);
    await new Promise<void>((done, stop) => {
      this.#signing = stop;
      if (this.#plan.signs !== "waits") setTimeout(done, 400);
    });
    if (this.#plan.signs === "fail")
      throw new Error("The sign-in did not work: the page was closed before it was finished.");
  }

  async stopSignIn(agentId: string): Promise<void> {
    this.calls.push(`stop sign in ${agentId}`);
    this.#signing?.(new Error("Stopped."));
  }

  signInTerminal(method: string): TerminalTransport {
    let played = false;
    return {
      reserve: async () => "sign-in-fixture",
      start: async (id, agentId) => {
        this.calls.push(`terminal ${agentId} ${method}`);
        return id;
      },
      read: async () => {
        if (played) return { bytes: [], done: true, exit_code: 0, truncated: false };
        played = true;
        await pause(200);
        const printed = "Open https://example.com/device and enter GHST-2026.\r\nSigned in.\r\n";
        return {
          bytes: Array.from(new TextEncoder().encode(printed)),
          done: false,
          exit_code: null,
          truncated: false,
        };
      },
      write: async () => {},
      resize: async () => {},
      close: async () => {},
    };
  }

  async setUnattended(agentId: string, allowed: boolean): Promise<void> {
    this.calls.push(`unattended ${agentId} ${allowed}`);
    this.#change(agentId, { unattended: allowed });
  }

  #entry(agentId: string, silent = false): AgentEntry {
    const agent = LIST.find((one) => one.id === agentId);
    if (!agent) throw new Error(`No agent ${agentId} in this fixture.`);
    const ways =
      agentId === "gemini"
        ? [BROWSER, KEY, TERMINAL, LATER]
        : agentId === "goose"
          ? []
          : [{ ...BROWSER, name: `${agent.name} account` }];
    return entry(agentId, agent.name, agent.description, agent.version, {
      origin: agent.origin,
      maker: agent.maker,
      license: agent.license,
      website: agent.website,
      mark: agent.mark,
      size: 61_400_000,
      command: null,
      variables: [],
      answer: silent ? null : answer(`${agentId}-acp`, agent.version, ways),
      trouble: silent ? "It ended before it answered: Node.js 24 or newer is needed." : null,
      unattended: false,
    });
  }

  #stand(agent: AgentEntry): void {
    this.#agents.push(agent);
    this.#variables.set(
      agent.id,
      (agent.added?.variables ?? []).map((name) => ({
        name,
        secret: name.endsWith("KEY"),
        value: name.endsWith("KEY") ? null : "https://models.example.com",
        unreadable: false,
      })),
    );
  }

  #change(agentId: string, part: Partial<AddedAgent>): void {
    const at = this.#agents.findIndex((agent) => agent.id === agentId);
    const agent = this.#agents[at];
    if (!agent?.added) return;
    this.#agents[at] = { ...agent, added: { ...agent.added, ...part } };
    this.#tell();
  }

  #tell(): void {
    this.#changed();
    for (const listener of [...this.#listeners]) listener();
  }
}

function answer(name: string, version: string, ways: AgentSignIn[]): AgentAnswer {
  return { name, version, images: true, resumes: ways.length > 0, sign_in: ways, at: Date.now() };
}

function ownEntry(
  id: string,
  name: string,
  command = { program: "node", arguments: "D:/agents/house/main.js --acp" },
): AgentEntry {
  return entry(id, name, "A command of your own.", "2.4.0", {
    origin: { type: "command" },
    maker: null,
    license: null,
    website: null,
    mark: null,
    size: null,
    command,
    variables: ["HOUSE_URL", "HOUSE_API_KEY"],
    answer: answer("House agent", "2.4.0", []),
    trouble: null,
    unattended: true,
  });
}

function entry(
  id: string,
  name: string,
  description: string,
  version: string,
  added: AddedAgent,
): AgentEntry {
  return {
    id,
    name,
    description,
    availability: { state: "ready", version, path: `C:/fixture/agents/${id}` },
    launch: id,
    needs_download: false,
    last_verified: "",
    harness: null,
    added,
  };
}
