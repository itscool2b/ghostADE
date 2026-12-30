import { useState } from "react";
import type {
  AccountSwitch,
  AgentAccounts,
  AgentUsage,
  ConfigOption,
  GoesOn,
  SessionStatus,
  UsageLimit,
} from "../../bindings";
import {
  type AgentAccountsApi,
  accountName,
  accountUsage,
  modelMatches,
  resetText,
  useAgentAccounts,
} from "../../lib/agentAccounts";
import { atTime, type LimitStanding, limitStanding } from "../../lib/chat/goesOn";
import { errorMessage } from "../../lib/errors";
import { useClock } from "../../lib/hooks";
import { AddAccountDialog } from "../setup/AddAccountDialog";
import { usageBinding } from "./AccountPicker";

/** Another agent the conversation can move to, with what waits in the queue. */
export interface OtherAgent {
  readonly id: string;
  readonly name: string;
}

/** Going on here, on the same agent and account, once the limit is over. */
export interface AfterLimit {
  /** When it can, and whether it does by itself (`SessionInfo.goes_on`). */
  readonly goesOn: GoesOn | null;
  /** What the limit stopped waits in the queue, and whether it is held there. */
  readonly queued: boolean;
  readonly held: boolean;
  /** "Go on at 5:32 PM" for this chat, or its Cancel. Rejects with the reason. */
  readonly onPlan: (on: boolean) => Promise<void>;
  /** Sends what is held now. */
  readonly onNow: () => Promise<void>;
  /** Starts the agent again after a start that failed. */
  readonly onRetry: () => Promise<void>;
}

/**
 * A limit that ends this soon is worth waiting for: a session's window is five hours long. For one
 * that lasts for days another agent is the better answer, where one is ready.
 */
const SOON_MS = 6 * 60 * 60 * 1000;
/** Ghost goes on two minutes after a reset: more than this, and another limit lasts longer. */
const LATER_MS = 10 * 60 * 1000;

/** One of the card's ways on. The filled one is chosen by its key. */
interface Answer {
  readonly key: string;
  readonly testId: string;
  readonly label: string;
  /** Its words while it is on its way. */
  readonly doing?: string;
  /** What it does, with every button waiting for it, and its reason under them when it fails. */
  readonly work?: () => Promise<unknown>;
  /** What it opens. */
  readonly press?: () => void;
  readonly account?: string;
  readonly full?: boolean;
  readonly quiet?: boolean;
}

/**
 * The accounts a limited chat can continue on, roomiest first: the ones whose window that limits
 * this chat has the most left, then the ones that never reported, then the used up ones. The
 * account at the limit is left out.
 */
export function continueOrder(
  accounts: AgentAccounts | null,
  usage: AgentUsage | null,
  limited: string | null,
  model: string | null,
  now = Date.now(),
): { readonly id: string | null; readonly used: number | null }[] {
  if (!accounts) return [];
  const ids: (string | null)[] = [null, ...accounts.accounts.map((account) => account.id)];
  const rank = (used: number | null) => (used === null ? 100 : used >= 100 ? 200 + used : used);
  return ids
    .filter((id) => id !== limited)
    .map((id) => ({
      id,
      used: usageBinding(accountUsage(usage, id), model, now)?.used_percent ?? null,
    }))
    .sort((a, b) => rank(a.used) - rank(b.used));
}

/**
 * Another model of the chat's agent to continue on when only one model's own allowance ran out
 * (Fable's week): the first choice the limit does not name, past the agent's `default` alias.
 */
export function otherModel(
  option: ConfigOption | null | undefined,
  limited: string | null | undefined,
): { readonly optionId: string; readonly value: string; readonly name: string } | null {
  if (!limited || !option || option.kind.type !== "select") return null;
  const choice = option.kind.choices.find(
    (entry) =>
      entry.value !== "default" &&
      !modelMatches(
        limited,
        [entry.value, entry.name, entry.description].filter(Boolean).join(" "),
      ),
  );
  return choice ? { optionId: option.id, value: choice.value, name: choice.name } : null;
}

/**
 * The agent said its usage limit is reached, or (`refused`) it refused an added account's token.
 * Its own words, when it resets, then the way on in one click with nothing to type: another model
 * of the same account when only the chat's model ran out, else the account with the most room
 * (filled), another account, a new one, or another agent. Each picks up where the turn stopped:
 * the agent goes on in the same session and Ghost sends a short continuation, since the session
 * holds the request. While the agent starts again the card is one live line; a start that fails
 * brings the card back under the reason, with Retry on the account it was starting on.
 *
 * Or the chat stays where it is and goes on by itself once the limit is over: "Go on at 5:32 PM"
 * asks for that in one press, whatever the setting says, and the card then says when, with Go on
 * now and Cancel (`after`; docs/agent-accounts.md). An agent that never said when its limit ends
 * is offered nothing Ghost could not keep.
 */
export function UsageLimitCard({
  limit,
  chatId,
  agentId,
  agentName,
  accountId,
  api,
  refused = false,
  status = "ready",
  pending = null,
  model = null,
  modelOption = null,
  onModel,
  otherAgent = null,
  onOtherAgent,
  startError = null,
  after = null,
}: {
  readonly limit: UsageLimit;
  readonly chatId: string;
  readonly agentId: string;
  readonly agentName: string;
  /** The added account the agent last started on; `null`: its own sign-in. */
  readonly accountId: string | null;
  /** Absent for an agent that takes no added accounts. */
  readonly api?: AgentAccountsApi;
  readonly refused?: boolean;
  readonly status?: SessionStatus;
  /** The account a continue is on its way to (`SessionInfo.account_switch`). */
  readonly pending?: AccountSwitch | null;
  /** The chat's model ([`modelText`]), for the window that limits it on each account. */
  readonly model?: string | null;
  /** The chat's Model option: a limit of one model's own allowance offers another of its models. */
  readonly modelOption?: ConfigOption | null;
  /** Puts the chat on another model and carries on where the limit stopped it. */
  readonly onModel?: (optionId: string, value: string) => Promise<void>;
  /** A ready agent the conversation can move to, with what waits in the queue. */
  readonly otherAgent?: OtherAgent | null;
  readonly onOtherAgent?: (agentId: string) => void;
  /** Why the last start failed, while the chat is Failed after one. */
  readonly startError?: string | null;
  /** Absent for a refused token: waiting does not help there. */
  readonly after?: AfterLimit | null;
}) {
  const { accounts, usage, error: loadError, cache } = useAgentAccounts(agentId, api);
  // A time that passes while the card is read turns its button into Go on now.
  const now = useClock(after?.goesOn != null, 15_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const error = failure ?? startError ?? loadError;
  const standing: LimitStanding = after
    ? limitStanding({ ...after, resetsAt: limit.resets_at, status }, now)
    : { state: "nothing" };
  // The agent's own words may say it, and so does the time the chat goes on.
  const resets =
    /\breset/i.test(limit.message) || ["planned", "over", "failed"].includes(standing.state)
      ? null
      : resetText(limit.resets_at);
  const addable = api !== undefined && accounts?.unavailable === null;
  // A continue whose start failed: Retry goes back to that account, so it is not offered twice.
  const retry = status === "failed" && pending !== null && !pending.waiting && api !== undefined;
  // Added accounts only where they can be used here; the agent's own sign-in always is one.
  const choices = api
    ? continueOrder(accounts, usage, accountId, model).filter(
        (choice) =>
          (choice.id === null || addable) &&
          !(retry && choice.id === (pending?.account_id ?? null)),
      )
    : [];
  const alternative = refused || !onModel ? null : otherModel(modelOption, limit.model);
  const modelOnly = !refused && limit.kind === "model" && limit.model != null;
  const live =
    pending !== null && (pending.waiting || status === "starting" || status === "stopping");
  const pendingName =
    pending === null ? null : (pending.name ?? accountName(accounts, pending.account_id ?? null));
  const switchTo = (id: string | null) => {
    if (!api || !cache) throw new Error("Accounts are not available here.");
    return cache.change(agentId, () => api.switchChat(chatId, agentId, id));
  };
  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    setFailure(null);
    try {
      await work();
    } catch (reason) {
      setFailure(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  };

  if (live && pendingName !== null) {
    return (
      <div
        className="chat-block"
        data-kind="usage-limit"
        data-state="switching"
        data-testid="usage-limit-card"
      >
        <p className="chat-limit-live" role="status" data-testid="usage-limit-switching">
          <span className="ui-pulse" aria-hidden="true" />
          {pending?.waiting
            ? `Continues on ${pendingName} when this turn ends.`
            : `Starting ${agentName} on ${pendingName}…`}
        </p>
      </div>
    );
  }

  if (standing.state === "going" && !retry) {
    return (
      <div
        className="chat-block"
        data-kind="usage-limit"
        data-state="switching"
        data-testid="usage-limit-card"
      >
        <p className="chat-limit-live" role="status" data-testid="usage-limit-going">
          <span className="ui-pulse" aria-hidden="true" />
          Going on where it stopped…
        </p>
      </div>
    );
  }

  const best = choices[0];
  const room = best !== undefined && (best.used === null || best.used < 100);
  const agent = otherAgent && onOtherAgent ? otherAgent : null;
  const soon = standing.state === "offered" && standing.at - now <= SOON_MS;
  // One filled answer, the one that gets on soonest and changes least: Retry after a failed start,
  // Go on now once the limit is over, another model when only the chat's model ran out, the
  // roomiest account that has room, waiting where it is not for long, else another agent. A chat
  // that goes on by itself asks for nothing, so nothing is filled.
  const primary =
    standing.state === "planned"
      ? null
      : retry
        ? "retry"
        : standing.state === "failed"
          ? "again"
          : standing.state === "over"
            ? "now"
            : modelOnly && alternative
              ? "model"
              : room
                ? `account:${best.id ?? "main"}`
                : soon || (standing.state === "offered" && !agent)
                  ? "plan"
                  : agent
                    ? "agent"
                    : null;

  const picksUp = `${agentName} picks up where it stopped`;
  const lead = (() => {
    if (refused) return `Continue on another account and ${picksUp}.`;
    if (standing.state === "planned") {
      const when = standing.at > now ? atTime(standing.at, now) : "in a moment";
      // Sooner than its own reset, by what the settings say: another account has room then.
      const there = limit.resets_at !== null && standing.at < limit.resets_at;
      const models = modelOnly && alternative ? " Other models on this account still work." : "";
      return `Goes on ${when}${there ? " on another account" : ""} and picks up where it stopped.${models}`;
    }
    if (standing.state === "over") return `The limit is over. Go on, and ${picksUp}.`;
    if (standing.state === "failed" && !retry)
      return `${agentName} did not start. Once it does, it picks up where it stopped.`;
    if (modelOnly)
      return `Only ${limit.model}'s own allowance is used up. Other models on this account still work, and ${picksUp}.`;
    if (standing.state === "offered")
      return room
        ? `Continue on another account now, or here once the limit resets: ${picksUp}.`
        : `This chat can go on by itself once the limit resets: ${picksUp}.`;
    if (choices.length > 0) return `Continue on another account and ${picksUp}.`;
    // Nothing waits any more: what the limit stopped was removed.
    const gone = after?.queued === false && (status === "ready" || status === "stopped");
    if (agent)
      return `Continue with ${agent.name}, or wait for the reset: ${gone ? "write again then" : "Send in the queue carries on then"}.`;
    return gone
      ? "Once it resets, write again to carry on."
      : "Once it resets, Send in the queue carries on where it stopped.";
  })();
  const time = standing.state === "offered" || standing.state === "planned" ? standing.at : null;
  // What the buttons do not say. Another of the account's limits can outlast the one the agent named.
  const note =
    standing.state === "unknown"
      ? `${agentName} did not say when the limit ends, so this chat cannot go on by itself.`
      : time !== null && limit.resets_at !== null && time - limit.resets_at > LATER_MS
        ? "Another limit of this account lasts until then."
        : choices.length > 0 && !room
          ? "Every other account is at its limit too."
          : null;

  const answers: Answer[] = [];
  if (retry && pendingName !== null)
    answers.push({
      key: "retry",
      testId: "usage-limit-retry",
      label: `Retry on ${pendingName}`,
      doing: "Retrying…",
      account: pending?.account_id ?? "main",
      work: () => switchTo(pending?.account_id ?? null),
    });
  else if (after && standing.state === "failed")
    answers.push({
      key: "again",
      testId: "usage-limit-again",
      label: "Retry",
      doing: "Retrying…",
      work: after.onRetry,
    });
  if (after && (standing.state === "over" || standing.state === "planned"))
    answers.push({
      key: "now",
      testId: "usage-limit-now",
      label: "Go on now",
      doing: "Going on…",
      work: after.onNow,
    });
  if (after && standing.state === "planned")
    answers.push({
      // The key of the button that asked for it: the keyboard is still on it to take it back.
      key: "plan",
      testId: "usage-limit-cancel",
      label: "Cancel",
      work: () => after.onPlan(false),
    });
  if (alternative && onModel)
    answers.push({
      key: "model",
      testId: "usage-limit-model",
      label: `Continue on ${alternative.name}`,
      doing: `Moving to ${alternative.name}…`,
      work: () => onModel(alternative.optionId, alternative.value),
    });
  for (const choice of choices)
    answers.push({
      key: `account:${choice.id ?? "main"}`,
      testId: "usage-limit-account",
      label: `Continue on ${accountName(accounts, choice.id)}`,
      doing: "Continuing…",
      account: choice.id ?? "main",
      full: choice.used !== null && choice.used >= 100,
      work: () => switchTo(choice.id),
    });
  if (after && standing.state === "offered")
    answers.push({
      key: "plan",
      testId: "usage-limit-wait",
      label: `Go on ${atTime(standing.at, now)}`,
      work: () => after.onPlan(true),
    });
  if (agent && onOtherAgent)
    answers.push({
      key: "agent",
      testId: "usage-limit-agent",
      label: `Continue with ${agent.name}`,
      press: () => onOtherAgent(agent.id),
    });
  if (addable && standing.state !== "planned")
    answers.push({
      key: "add",
      testId: "usage-limit-add",
      label: "Add account…",
      quiet: true,
      press: () => setAdding(true),
    });
  // The one that acts comes first, and the others keep their order.
  answers.sort((a, b) => Number(b.key === primary) - Number(a.key === primary));
  return (
    <div
      className="chat-block"
      data-kind={refused ? "account-refused" : "usage-limit"}
      data-model-only={modelOnly ? "" : undefined}
      data-goes-on={after ? standing.state : undefined}
      data-testid={refused ? "account-refused-card" : "usage-limit-card"}
    >
      <div className="chat-block-head">
        <span className="chat-block-title" data-testid="usage-limit-message">
          {limit.message}
        </span>
      </div>
      {/* Heard as it changes: a press that asks for a time is answered here. */}
      <p className="chat-limit-text" aria-live="polite">
        {resets ? `${resets} ` : ""}
        {lead}
      </p>
      {answers.length > 0 ? (
        <div className="ui-row chat-limit-actions">
          {answers.map((answer) => (
            <button
              key={answer.key}
              type="button"
              className={
                answer.key === primary
                  ? "g-button g-button-primary"
                  : answer.quiet
                    ? "g-button g-button-ghost"
                    : "g-button"
              }
              data-testid={answer.testId}
              data-account={answer.account}
              data-full={answer.full ? "" : undefined}
              disabled={busy !== null}
              onClick={(event) => {
                // A double click's second press lands on what took the button's place.
                if (event.detail > 1) return;
                if (answer.work) void run(answer.key, answer.work);
                else answer.press?.();
              }}
            >
              {busy === answer.key ? (answer.doing ?? answer.label) : answer.label}
            </button>
          ))}
        </div>
      ) : null}
      {note ? <p className="chat-limit-note">{note}</p> : null}
      {accounts?.unavailable ? <span className="ui-muted">{accounts.unavailable}</span> : null}
      {error ? (
        <span role="alert" className="ui-error" data-testid="usage-limit-error">
          {error}
        </span>
      ) : null}
      {adding && api ? (
        <AddAccountDialog
          agentId={agentId}
          agentName={agentName}
          api={api}
          onClose={() => setAdding(false)}
          accounts={accounts}
          after="switch"
          onAdded={async (_next, id) => {
            await switchTo(id);
            setAdding(false);
          }}
        />
      ) : null}
    </div>
  );
}
