import type {
  AuthCommand,
  Autonomy,
  ConfigCategory,
  ConfigOption,
  ConfigValue,
  ErrorKind,
  FolderState,
  PermissionOption,
  SessionStatus,
  SlashCommand,
  TokenUsage,
  UiAnswer,
  UiField,
  UiPrompt,
  UsageInfo,
} from "../../bindings";
import { formatCost, formatCount } from "../format";
import { askedPrompt, seen } from "./asked";
import type { PermissionResolution, QuestionResolution } from "./transcript";

/** The words the chat screens use for protocol values: pure, so tests check them directly. */

/**
 * What a session says of itself, to stand behind the word for its status. Where it begins with that
 * word it is the rest of it: "Starting Claude Code", and never "Starting · Starting Claude Code".
 */
export function statusMore(word: string, detail: string): string {
  return detail.startsWith(word) ? detail.slice(word.length) : ` · ${detail}`;
}

export function statusWord(status: SessionStatus): string {
  switch (status) {
    case "stopped":
      return "Stopped";
    case "starting":
      return "Starting";
    case "ready":
      return "Ready";
    case "running":
      return "Working";
    case "cancelling":
      return "Stopping the turn";
    case "stopping":
      return "Stopping";
    case "failed":
      return "Couldn't start";
    case "auth_required":
      return "Sign-in needed";
  }
}

/**
 * How long ago a chat last moved, as short as a sidebar row can hold: "now", "4m", "2h", "3d",
 * "5w", then the month and day. Empty for a time that is missing or not a real one, so a row
 * shows nothing rather than a date in 1970.
 */
export function shortAgo(at: number, now: number): string {
  if (!Number.isFinite(at) || at < Date.UTC(2020, 0, 1)) return "";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 56) return `${Math.floor(days / 7)}w`;
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** `null` for a folder that is fine. */
export function folderStateLabel(state: FolderState): string | null {
  switch (state) {
    case "ok":
      return null;
    case "missing":
      return "folder missing";
    case "not_allowed":
      return "folder not allowed";
  }
}

export function autonomyLabel(autonomy: Autonomy): string {
  switch (autonomy) {
    case "full_auto":
      return "Full auto";
    case "auto_edit":
      return "Auto-edit";
    case "ask":
      return "Ask";
  }
}

export const AUTONOMIES: readonly Autonomy[] = ["full_auto", "auto_edit", "ask"];

/** Who closed a card or question, when it was not the user's own answer. */
function closedBy(by: PermissionResolution["by"]): string | null {
  switch (by) {
    case "user":
      return null;
    case "auto":
      return "Auto-approved";
    case "agent":
      return "Withdrawn by the agent";
    case "turn":
      return "Closed when the turn ended";
    case "system":
      return "Closed when the agent stopped";
    case "other":
      return "Closed";
  }
}

/**
 * What a resolved permission card says: who closed it, or the choice the user made, as its button
 * read (asked.ts).
 */
export function permissionResolutionLabel(
  resolution: PermissionResolution,
  options: readonly PermissionOption[],
): string {
  const closed = closedBy(resolution.by);
  if (closed !== null && resolution.by !== "auto") return closed;
  if (resolution.decision.type === "cancelled") return closed ?? "Dismissed";
  const { option_id } = resolution.decision;
  const label = seen(options.find((option) => option.option_id === option_id)?.label ?? option_id);
  return closed === null ? `You chose: ${label}` : `${closed}: ${label}`;
}

/** The answer a question got, in words: its choices as they were read, the person's own as typed. */
export function answerLabel(answer: UiAnswer, sent: UiPrompt): string {
  const prompt = askedPrompt(sent);
  switch (answer.type) {
    case "confirm":
      if (prompt.type === "link") return answer.yes ? "Opened in the browser" : "Declined";
      return answer.yes ? "Yes" : "No";
    case "form": {
      if (!answer.accept) return "Declined";
      const fields = prompt.type === "form" ? prompt.fields : [];
      const shown = answer.values.map((item) => {
        const field = fields.find((candidate) => candidate.id === item.id);
        const value = item.value;
        const text =
          value.type === "text"
            ? value.text
            : value.type === "number"
              ? String(value.number)
              : value.type === "boolean"
                ? value.value
                  ? "Yes"
                  : "No"
                : value.selected
                    .map((index) =>
                      field?.kind.type === "choice"
                        ? (field.kind.options[index] ?? `Choice ${index + 1}`)
                        : `Choice ${index + 1}`,
                    )
                    .join(", ");
        return `${field?.label ?? item.id}: ${text}`;
      });
      return shown.length ? shown.join("; ") : "Submitted";
    }
    case "select":
      return prompt.type === "select"
        ? (prompt.options[answer.index] ?? `Choice ${answer.index + 1}`)
        : `Choice ${answer.index + 1}`;
    case "input":
      return answer.text;
    case "questions":
      return answer.answers
        .map((item) => {
          const question =
            prompt.type === "questions"
              ? prompt.questions.find((question) => question.id === item.question_id)
              : undefined;
          const values = item.selected.map(
            (index) => question?.options[index]?.label ?? `Choice ${index + 1}`,
          );
          if (item.text !== null) values.push(item.text);
          return `${question?.question || question?.header || item.question_id}: ${values.join(", ")}`;
        })
        .join("; ");
  }
}

export function questionResolutionLabel(resolution: QuestionResolution, prompt: UiPrompt): string {
  if (resolution.by === "user") {
    return resolution.answer === null
      ? "Dismissed"
      : `You answered: ${answerLabel(resolution.answer, prompt)}`;
  }
  if (resolution.answer !== null) return answerLabel(resolution.answer, prompt);
  return closedBy(resolution.by) ?? "Closed";
}

/** One thing that was asked, and the answer it got; `null` where it got none. */
export interface Answered {
  readonly asked: string;
  readonly answer: string | null;
}

/** A question that no longer waits, as it is read. */
export interface SettledQuestion {
  /** What became of it: "You answered: Green", "Dismissed", "Withdrawn by the agent". */
  readonly words: string;
  /** What it was about. */
  readonly title: string;
  /** What stands over the parts, where they do not say it: a form's or a link's own words. */
  readonly over: string | null;
  /** The MCP server whose form or link it was. */
  readonly source: string | null;
  /** The address a link asked to open. */
  readonly address: string | null;
  /** Each thing that was asked, with its answer. */
  readonly rows: readonly Answered[];
}

function fieldAnswer(field: UiField, answer: UiAnswer | null): string | null {
  const given =
    answer?.type === "form" && answer.accept
      ? answer.values.find((item) => item.id === field.id)?.value
      : undefined;
  switch (given?.type) {
    case undefined:
      return null;
    case "text":
      return given.text;
    case "number":
      return String(given.number);
    case "boolean":
      return given.value ? "Yes" : "No";
    case "choices": {
      const options = field.kind.type === "choice" ? field.kind.options : [];
      return given.selected.map((index) => options[index] ?? `Choice ${index + 1}`).join(", ");
    }
  }
}

/** What was asked, part by part: the agent's choices as they were read, the person's own as typed. */
function answered(prompt: UiPrompt, answer: UiAnswer | null): readonly Answered[] {
  switch (prompt.type) {
    case "notify":
    case "link":
      return [];
    case "form":
      return prompt.fields.map((field) => ({
        asked: field.label,
        answer: fieldAnswer(field, answer),
      }));
    case "questions":
      return prompt.questions.map(({ id, header, question, options }) => {
        const given =
          answer?.type === "questions"
            ? answer.answers.find((item) => item.question_id === id)
            : undefined;
        const values = given?.selected.map(
          (index) => options[index]?.label ?? `Choice ${index + 1}`,
        );
        if (given?.text) values?.push(given.text);
        return { asked: question || header, answer: values?.join(", ") ?? null };
      });
    case "confirm":
    case "select":
    case "input":
      return [{ asked: prompt.message, answer: answer && plainAnswer(prompt, answer) }];
  }
}

function plainAnswer(prompt: UiPrompt, answer: UiAnswer): string | null {
  switch (answer.type) {
    case "confirm":
      return answer.yes ? "Yes" : "No";
    case "select":
      return (
        (prompt.type === "select" ? prompt.options[answer.index] : undefined) ??
        `Choice ${answer.index + 1}`
      );
    case "input":
      return answer.text;
    default:
      return null;
  }
}

function questionOutcome(
  prompt: UiPrompt,
  resolution: QuestionResolution | null,
  rows: readonly Answered[],
): string {
  if (resolution === null) return "No longer waiting for an answer";
  const { answer, by } = resolution;
  if (answer === null) return closedBy(by) ?? "Dismissed";
  if (prompt.type === "link" && answer.type === "confirm")
    return answer.yes ? "Opened in the browser" : "You declined";
  if (answer.type === "form" && !answer.accept) return "You declined";
  const given = rows.flatMap((row) => (row.answer === null ? [] : [row.answer]));
  const told = by === "user" ? "You answered" : "Answered";
  return given.length > 0 ? `${told}: ${given.join(" · ")}` : told;
}

/**
 * A question once it is answered, or closed without an answer (`null` where nobody knows how it
 * went): the line it leaves in the chat, and what that opens to.
 */
export function settledQuestion(
  sent: UiPrompt,
  resolution: QuestionResolution | null,
): SettledQuestion {
  const prompt = askedPrompt(sent);
  const rows = answered(prompt, resolution?.answer ?? null);
  const parts = prompt.type === "questions" ? rows.map((row) => row.asked).join(" ") : "";
  return {
    words: questionOutcome(prompt, resolution, rows),
    title: parts || prompt.message,
    over: prompt.type === "form" || prompt.type === "link" ? prompt.message : null,
    source: prompt.type === "form" || prompt.type === "link" ? prompt.source : null,
    address: prompt.type === "link" ? prompt.url : null,
    rows,
  };
}

/** The buttons an error card offers. */
export interface ErrorActions {
  /** Start the agent again (`chat_start`), continuing its session. */
  readonly retry: boolean;
  /** Review a visible handoff into a fresh native session when continuing the old one failed. */
  readonly startFresh: boolean;
  /** Review recreating the chat's app-owned worktree folder, deleted outside the app. */
  readonly recreate: boolean;
}

/** Start failures offer Retry; turn errors (the session stays ready) and internal ones do not. */
export function isStartFailure(kind: ErrorKind): boolean {
  switch (kind) {
    case "agent_unavailable":
    case "folder_missing":
    case "folder_not_allowed":
    case "spawn_failed":
    case "start_timeout":
    case "protocol_mismatch":
    case "agent_exited":
      return true;
    case "auth_required":
    case "usage_limit":
    case "agent_error":
    case "protocol_error":
    case "storage":
    case "internal":
    case "other":
      return false;
  }
}

/**
 * Only the newest error card acts, and only while the session has no process: an old card's Retry
 * would start an agent for a problem that is gone. Start fresh shows when there is an earlier
 * session that a resume may have failed to continue. Recreate folder shows when the start failed
 * because the folder is missing and that folder is the chat's own worktree, deleted by hand.
 */
export function errorActions(
  kind: ErrorKind,
  context: {
    readonly newest: boolean;
    readonly live: boolean;
    readonly resumable: boolean;
    readonly recreatable?: boolean;
  },
): ErrorActions {
  const retry = isStartFailure(kind) && context.newest && !context.live;
  return {
    retry,
    startFresh: retry && context.resumable,
    recreate: retry && kind === "folder_missing" && context.recreatable === true,
  };
}

/** A word that must be quoted for a POSIX shell. */
function shellWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** A word as PowerShell reads it: single quotes, a quote inside them doubled. */
function powerShellWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "''")}'`;
}

const onWindows = (): boolean =>
  typeof navigator !== "undefined" && /\bWindows\b/.test(navigator.userAgent);

/**
 * A sign-in command as the user types it: its variables, then its words. On Windows it is
 * written for PowerShell, the terminal Windows opens (`$env:NAME='value'; & 'program' words`),
 * since `NAME=value program` only works in a POSIX shell.
 */
export function authCommandText(command: AuthCommand, windows: boolean = onWindows()): string {
  if (windows) {
    const env = command.env.map(([name, value]) => `$env:${name}=${powerShellWord(value)};`);
    const [program = "", ...words] = command.argv;
    const run = powerShellWord(program);
    // A quoted program is a string to PowerShell until `&` calls it; a bare name runs as it is.
    const call = run === program ? [run] : ["&", run];
    return [...env, ...call, ...words.map(powerShellWord)].join(" ");
  }
  const env = command.env.map(([name, value]) => `${name}=${shellWord(value)}`);
  return [...env, ...command.argv.map(shellWord)].join(" ");
}

/** "1.2k in · 300 out · 800 cached (this turn)". */
export function tokensLabel(usage: TokenUsage): string {
  const parts = [
    `${formatCount(usage.input_tokens)} in`,
    `${formatCount(usage.output_tokens)} out`,
  ];
  if (usage.cache_read_tokens !== null && usage.cache_read_tokens > 0) {
    parts.push(`${formatCount(usage.cache_read_tokens)} cached`);
  }
  if (usage.reasoning_tokens !== null && usage.reasoning_tokens > 0) {
    parts.push(`${formatCount(usage.reasoning_tokens)} reasoning`);
  }
  const scope = usage.scope === "turn" ? "this turn" : "this session";
  return `${parts.join(" · ")} (${scope})`;
}

/** "Context 12k of 200k", or `null` when unknown. */
export function contextLabel(usage: UsageInfo | null): string | null {
  if (usage?.context_used === null || usage?.context_used === undefined) return null;
  const size = usage.context_size === null ? "" : ` of ${formatCount(usage.context_size)}`;
  return `Context ${formatCount(usage.context_used)}${size}`;
}

/** The session's cost so far, or `null` when unknown. */
export function costLabel(usage: UsageInfo | null): string | null {
  const cost = usage?.cost;
  return cost ? formatCost(cost.amount, cost.currency) : null;
}

const CATEGORY_ORDER: readonly ConfigCategory[] = [
  "model",
  "effort",
  "mode",
  "model_config",
  "other",
];

/** Options in the pickers' order: model, effort, mode, model config, other; stable within each. */
export function orderedOptions(options: readonly ConfigOption[]): ConfigOption[] {
  return [...options].sort(
    (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category),
  );
}

/** Plain names for the thinking levels agents send as bare ids (`xhigh`, `low`). */
const LEVEL_NAMES: Readonly<Record<string, string>> = {
  default: "Default",
  auto: "Auto",
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** Shorter names for the composer's pill at narrow widths. */
const LEVEL_SHORT_NAMES: Readonly<Record<string, string>> = {
  "Extra high": "X-high",
  Medium: "Med",
  Minimal: "Min",
};

/**
 * A thinking level's name: the agent's own when it gave one, else a plain name for its id
 * ("xhigh" reads "Extra high"), else the id with a capital.
 */
export function levelName(choice: { readonly value: string; readonly name: string }): string {
  if (choice.name !== choice.value) return choice.name;
  const known = LEVEL_NAMES[choice.value.toLowerCase()];
  if (known) return known;
  return choice.name.charAt(0).toUpperCase() + choice.name.slice(1);
}

/** The pill's short form of a level's name. */
export function levelShortName(name: string): string {
  return LEVEL_SHORT_NAMES[name] ?? name;
}

/** A pending value in words: the choice's name, or on and off. */
export function pendingLabel(option: ConfigOption, value: ConfigValue): string {
  if (value.type === "toggle") return value.value ? "on" : "off";
  if (option.kind.type === "select") {
    return option.kind.choices.find((choice) => choice.value === value.value)?.name ?? value.value;
  }
  return value.value;
}

/** The slash commands matching what follows a leading `/`, or `null` when the menu is closed. */
export function slashQuery(text: string): string | null {
  const match = /^\/(\S*)$/.exec(text);
  return match ? (match[1] ?? "") : null;
}

/** "1 minute", "3 minutes". */
export function minutesLabel(minutes: number): string {
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** The slash commands whose names contain `query`, those starting with it first. */
export function matchingCommands(
  commands: readonly SlashCommand[],
  query: string,
): readonly SlashCommand[] {
  const needle = query.toLowerCase();
  const matches = commands.filter((command) => command.name.toLowerCase().includes(needle));
  return [
    ...matches.filter((command) => command.name.toLowerCase().startsWith(needle)),
    ...matches.filter((command) => !command.name.toLowerCase().startsWith(needle)),
  ];
}
