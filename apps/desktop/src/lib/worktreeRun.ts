/**
 * Run in a worktree chat: the command saved in its folder's setup, started in the chat's worktree in
 * the docked terminal panel, with the worktree's first port in GHOST_PORT and PORT. Rust builds
 * and starts the process (`worktree_run_start`); nothing here constructs a command.
 */
import { commands, type SetupCommand, type WorktreeRun } from "../bindings";
import { cutAt } from "./format";
import { settle } from "./ipc";
import { type TerminalTransport, terminalTransport } from "./terminal";

export interface WorktreeRunApi {
  /** The chat's Run command and port; `null` when it does not work in a worktree of its own. */
  info(chatId: string): Promise<WorktreeRun | null>;
  terminal(chatId: string): TerminalTransport;
}

export const worktreeRunApi: WorktreeRunApi = {
  info: (chatId) => settle(commands.worktreeRun(chatId)),
  terminal: (chatId) => ({
    ...terminalTransport,
    // Run takes one of the project shells' slots, eight in the app.
    reserve: () => settle(commands.projectTerminalReserve()),
    start: (id, _agent, size) =>
      settle(commands.worktreeRunStart(chatId, id, size.rows, size.cols)),
  }),
};

/** What Run starts in each chat, as it was last said, and the questions that are on their way. */
interface Runs {
  readonly said: Map<string, WorktreeRun | null>;
  readonly asked: Map<string, Promise<WorktreeRun | null>>;
}

const runs = new WeakMap<WorktreeRunApi, Runs>();

function runsOf(api: WorktreeRunApi): Runs {
  let known = runs.get(api);
  if (known === undefined) {
    known = { said: new Map(), asked: new Map() };
    runs.set(api, known);
  }
  return known;
}

/** A chat's Run as it was last said: its header has the button from the first frame. */
export function knownRun(api: WorktreeRunApi, chatId: string): WorktreeRun | null {
  return runsOf(api).said.get(chatId) ?? null;
}

/** Asks for a chat's Run, one question at a time. One that cannot be answered offers none. */
export function askRun(api: WorktreeRunApi, chatId: string): Promise<WorktreeRun | null> {
  const { said, asked } = runsOf(api);
  const before = asked.get(chatId);
  if (before !== undefined) return before;
  const asking = api
    .info(chatId)
    .catch(() => null)
    .then((run) => {
      said.set(chatId, run);
      asked.delete(chatId);
      return run;
    });
  asked.set(chatId, asking);
  return asking;
}

/** Longer labels end in an ellipsis: the button's tooltip, not the whole script. */
const LABEL_LIMIT = 80;

/** "pnpm dev": the program's name without its folder or `.exe`, then its arguments. */
export function runLabel(command: SetupCommand): string {
  const name = (command.program.split(/[\\/]/).at(-1) ?? command.program).replace(/\.exe$/i, "");
  const label = [name, ...command.args].join(" ");
  return label.length > LABEL_LIMIT ? `${cutAt(label, LABEL_LIMIT - 1).trimEnd()}…` : label;
}
