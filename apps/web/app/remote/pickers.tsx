import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Accounts, Choices, RemoteAgent, RemoteClient } from "./client";
import { Notice } from "./notice";
import { Sheet } from "./sheet";

const words = (failure: unknown): string =>
  failure instanceof Error && failure.message ? failure.message : "The computer refused.";

/** The selected value always comes from the computer. A rejected request or failed
 * revalidation cannot leave an optimistic value behind or announce false success. */
export function ChatPickers({
  client,
  chatId,
  agentId,
  agentName,
  agents,
  running,
  onClose,
}: {
  readonly client: RemoteClient;
  readonly chatId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly agents: readonly RemoteAgent[];
  readonly running: boolean;
  readonly onClose: () => void;
}) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [accounts, setAccounts] = useState<Accounts | null>(null);
  const [account, setAccount] = useState("");
  const [agent, setAgent] = useState(agentId);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const [error, setError] = useState("");
  const [accountHint, setAccountHint] = useState("");
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const ids = useId();
  const offersAccounts =
    (agentId === "claude" || agentId === "claude-code") &&
    client.getState().features.includes("chat_accounts_v1");

  const load = useCallback(async () => {
    const read = ++sequence.current;
    setLoading(true);
    const [options, saved] = await Promise.allSettled([
      client.options(chatId),
      offersAccounts ? client.accounts(chatId) : Promise.resolve(null),
    ]);
    if (read !== sequence.current) return;
    setLoading(false);
    if (options.status === "fulfilled") setChoices(options.value);
    else setError(words(options.reason));
    const current = saved.status === "fulfilled" ? saved.value : null;
    setAccounts(current);
    setAccount(current?.current ?? "");
    setAccountHint(saved.status === "rejected" ? words(saved.reason) : "");
    return { options: options.status === "fulfilled" ? options.value : null, accounts: current };
  }, [client, chatId, offersAccounts]);

  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  const others = agents.filter((entry) => entry.available || entry.id === agentId);
  const next = others.find((entry) => entry.id === agent);
  const handoff = agentId !== agent;
  const changing = !handoff && accounts && account && account !== accounts.current;
  const locked = busy || loading;
  const apply = async (
    kind: "Model" | "Thinking" | "Speed" | "Account" | "Agent",
    value: string,
  ) => {
    if (locked || !value || (running && (kind === "Agent" || kind === "Account"))) return;
    setBusy(true);
    setError("");
    setSaid("");
    let failure = "";
    try {
      if (kind === "Agent") {
        await client.switchAgent(chatId, value);
        onClose();
        return;
      }
      if (kind === "Account") await client.switchAccount(chatId, value);
      else if (kind === "Model") await client.setModel(chatId, value);
      else if (kind === "Speed") await client.setSpeed(chatId, value);
      else await client.setThinking(chatId, value);
    } catch (error) {
      failure = words(error);
    }
    const fresh = await load();
    if (!fresh) return;
    const current =
      kind === "Model"
        ? fresh.options?.model
        : kind === "Thinking"
          ? fresh.options?.thinking_level
          : kind === "Speed"
            ? fresh.options?.speed?.current
            : fresh.accounts?.current;
    const entries =
      kind === "Model"
        ? fresh.options?.models
        : kind === "Thinking"
          ? fresh.options?.thinking
          : kind === "Speed"
            ? fresh.options?.speed?.choices
            : fresh.accounts?.accounts;
    if (failure) setError(failure);
    else if (current === value)
      setSaid(`${kind} set to ${entries?.find((entry) => entry.value === value)?.name ?? value}.`);
    else setError("The computer didn’t confirm this change. Refresh to check what it’s using.");
    setBusy(false);
  };
  const select = (
    kind: "Model" | "Thinking" | "Speed",
    list: Choices["models"],
    value: string | null,
  ) =>
    list.length > 0 ? (
      <div className="g-card-row remote-picker-row">
        <label htmlFor={`${ids}-${kind}`}>{kind}</label>
        <select
          id={`${ids}-${kind}`}
          className="g-select"
          value={value ?? ""}
          disabled={locked || handoff || Boolean(changing) || Boolean(error && !choices)}
          onChange={(event) => void apply(kind, event.currentTarget.value)}
        >
          {!list.some((entry) => entry.value === value) ? (
            <option disabled value={value ?? ""}>
              {value || "Default"}
            </option>
          ) : null}
          {list.map((entry) => (
            <option
              key={entry.value}
              value={entry.value}
              disabled={
                kind === "Speed" &&
                !!choices?.speed?.unavailable &&
                choices.speed.faster.includes(entry.value)
              }
            >
              {entry.name}
            </option>
          ))}
        </select>
      </div>
    ) : null;
  return (
    <Sheet busy={busy} onClose={onClose}>
      {(titleId, leave) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (handoff && next?.available) void apply("Agent", agent);
            else if (changing) void apply("Account", account);
          }}
        >
          <h2 id={titleId}>Model and agent</h2>
          <p className="remote-hint">
            {choices?.speed
              ? "Model, thinking and speed change right away."
              : "Model and thinking change right away."}
          </p>
          <div className="g-card remote-pickers">
            <div className="g-card-row remote-picker-row">
              <label htmlFor={`${ids}-agent`}>Agent</label>
              <select
                id={`${ids}-agent`}
                className="g-select"
                value={agent}
                disabled={locked}
                onChange={(event) => {
                  setAgent(event.currentTarget.value);
                  setAccount(accounts?.current ?? "");
                  setSaid("");
                }}
              >
                {others.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.id === agentId ? `${entry.name} (now)` : entry.name}
                  </option>
                ))}
              </select>
            </div>
            {accounts && accounts.accounts.length > 1 ? (
              <div className="g-card-row remote-picker-row">
                <label htmlFor={`${ids}-account`}>Account</label>
                <select
                  id={`${ids}-account`}
                  className="g-select"
                  value={account}
                  disabled={locked || handoff}
                  onChange={(event) => {
                    setAccount(event.currentTarget.value);
                    setSaid("");
                  }}
                >
                  {!accounts.accounts.some((entry) => entry.value === account) ? (
                    <option value={account} disabled>
                      Removed account
                    </option>
                  ) : null}
                  {accounts.accounts.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.name}
                      {entry.value === accounts.current ? " (now)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {choices && select("Model", choices.models, choices.model)}
            {choices && select("Thinking", choices.thinking, choices.thinking_level)}
            {choices?.speed && select("Speed", choices.speed.choices, choices.speed.current)}
          </div>
          {choices?.speed && (choices.speed.unavailable || choices.speed.note) ? (
            <p className="remote-hint">{choices.speed.unavailable || choices.speed.note}</p>
          ) : null}
          {offersAccounts && !loading && (!accounts || accounts.accounts.length < 2) ? (
            <details className="remote-help">
              <summary>Saved Claude accounts</summary>
              <p className="remote-hint">
                {accountHint || "On this computer, add another Claude account in Settings, Agents."}
              </p>
              <button
                type="button"
                className="g-button g-button-ghost g-button-44"
                disabled={locked}
                onClick={() => void load()}
              >
                Check again
              </button>
            </details>
          ) : null}
          {choices && !choices.models.length && !choices.thinking.length && !choices.speed ? (
            <p className="remote-hint">{agentName} offers no model or thinking choices here yet.</p>
          ) : null}
          {handoff || changing ? (
            <p className="remote-hint">
              {running
                ? `${agentName} is still working. Wait for this turn to finish.`
                : handoff
                  ? `Continue with ${next?.name ?? "the other agent"}. It receives context from this chat. Your earlier messages stay available.`
                  : "This chat will use the selected account. Claude may restart and continue any work held by a usage limit."}
            </p>
          ) : null}
          {said || loading || busy ? (
            <p className="remote-hint" role="status">
              <span>{busy ? "Applying change…" : loading ? "Asking the computer…" : said}</span>
            </p>
          ) : null}
          {error ? (
            <Notice
              tone="danger"
              role="alert"
              action={
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-44"
                  disabled={locked}
                  onClick={() => {
                    setError("");
                    setSaid("");
                    void load();
                  }}
                >
                  Refresh
                </button>
              }
            >
              {error}
            </Notice>
          ) : null}
          <div className="remote-dialog-actions">
            <button
              type="button"
              // The one filled button, until there is a switch to make.
              className={
                handoff || changing
                  ? "g-button remote-button remote-quiet"
                  : "g-button g-button-primary remote-button"
              }
              disabled={busy}
              onClick={leave}
            >
              Done
            </button>
            {handoff || changing ? (
              <button
                type="submit"
                className="g-button g-button-primary remote-button"
                disabled={locked || running || (handoff && !next?.available)}
              >
                {busy
                  ? "Switching"
                  : handoff
                    ? `Switch to ${next?.name ?? "agent"}`
                    : "Switch account"}
              </button>
            ) : null}
          </div>
        </form>
      )}
    </Sheet>
  );
}
