import type { PromptOrigin } from "../../bindings";

/**
 * A prompt Ghost itself sent to a chat for its project's Software Factory: the task that starts a
 * coordinator, a worker's assignment, a worker's report on its way to the coordinator, a routine.
 *
 * `EVENT_PREFIX` in `crates/ghost-core/src/session/coordinator.rs` begins each one:
 *
 *     [auracode project event] <title>\n
 *     \n
 *     <what the agent was sent>
 *
 * The person did not type it, so the chat shows it as one quiet line that opens what was sent,
 * not as their message.
 */
export interface ProjectEvent {
  /** What happened, in a few words: "Worker report", "Routine: Watch pull requests". */
  readonly title: string;
  /** Everything the agent was sent after the title. */
  readonly body: string;
  /** What Ghost sent it for, where that is not the project's Software Factory. */
  readonly origin?: PromptOrigin;
}

const PREFIX = "[auracode project event] ";

/** The event a sent message is, or null for a message the person wrote. */
export function projectEvent(sent: string): ProjectEvent | null {
  if (!sent.startsWith(PREFIX)) return null;
  const rest = sent.slice(PREFIX.length);
  const end = rest.indexOf("\n");
  const title = (end < 0 ? rest : rest.slice(0, end)).trim();
  if (!title) return null;
  return { title, body: end < 0 ? "" : rest.slice(end + 1).replace(/^\n+/u, "") };
}

/**
 * Who sent a message into a running turn, by the id the chat's actor gave it
 * (`PromptOrigin::message_id` in `crates/ghost-protocol`): `project.<id>`, or `project.<who>.<id>`.
 */
export function ghostSteer(messageId: string): PromptOrigin {
  const [, who = "", id] = messageId.split(".");
  return id !== undefined && who in GHOST_SENT ? (who as PromptOrigin) : "project";
}

/** How a sent prompt reads in a chat. */
export type SentPrompt =
  | { readonly kind: "event"; readonly event: ProjectEvent }
  | { readonly kind: "continuation" }
  | { readonly kind: "person" };

/** What a prompt Ghost sent is called where its own text does not say. */
const GHOST_SENT: Partial<Record<PromptOrigin, string>> = {
  project: "Software Factory",
  check: "A check failed",
  pull_request: "The pull request needs work",
  schedule: "On schedule",
};

/**
 * The schedule a message was sent on, by its name in the sentence Ghost adds after the person's own
 * words (`message` in `crates/ghost-core/src/session/schedules/run.rs`: the two change together).
 * Null for a command of the agent's own, which is sent as it was written.
 */
const ON_SCHEDULE =
  /\n\nGhost sent this by itself, on the schedule "([^\n]+)"\. The person may not be there: [^\n]+$/u;

/** What Ghost sent for a reason of its own, called by it. */
function ownEvent(text: string, origin: PromptOrigin, title: string): ProjectEvent {
  if (origin === "project") return { title, body: text };
  const name = origin === "schedule" ? ON_SCHEDULE.exec(text)?.[1] : undefined;
  return { title: name ? `${title}: ${name}` : title, body: text, origin };
}

/**
 * What a sent prompt is. Its origin decides when its turn named one (from December 2026): only
 * what Ghost sent folds, so a message the person typed with the marker stays theirs. Without one
 * (an older turn, a message typed while a turn ran) the marker decides, as it always did.
 */
export function sentPrompt(text: string, origin: PromptOrigin | null | undefined): SentPrompt {
  if (origin === "continuation") return { kind: "continuation" };
  if (origin === "person") return { kind: "person" };
  const event = projectEvent(text);
  if (event) return { kind: "event", event };
  // Ghost's own without the marker: still not the person's words.
  const title = origin ? GHOST_SENT[origin] : undefined;
  if (origin && title) return { kind: "event", event: ownEvent(text, origin, title) };
  return { kind: "person" };
}

/**
 * The words a queued prompt is listed by when Ghost queued it (a Software Factory event, the
 * continuation after a usage limit), or null for the person's own, listed by what they wrote.
 */
export function queuedWords(
  preview: string,
  origin: PromptOrigin | null | undefined,
): string | null {
  if (origin === "continuation") return "Carry on after the usage limit";
  if (origin !== "project") return (origin && GHOST_SENT[origin]) ?? null;
  const event = projectEvent(preview);
  return event ? `Software Factory: ${event.title}` : "Software Factory";
}
