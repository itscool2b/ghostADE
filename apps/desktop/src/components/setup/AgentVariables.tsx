import { Plus, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "../../lib/errors";
import {
  draftsOf,
  draftVariable,
  inputsOf,
  type MoreAgentsApi,
  type VariableDraft,
  variablesProblem,
} from "../../lib/moreAgents";
import { looksSecret, parseDotenv } from "../../lib/projectEnv";
import { Modal } from "../chat/Modal";
import "./more-agents.css";

/**
 * What an added agent is started with: one row a variable, its value and whether that is a secret.
 * A secret Ghost already keeps is not shown again: its row says so, and typing replaces it.
 */
export function VariableRows({
  drafts,
  disabled = false,
  onChange,
}: {
  readonly drafts: readonly VariableDraft[];
  readonly disabled?: boolean;
  readonly onChange: (drafts: VariableDraft[]) => void;
}) {
  const ids = useId();
  const list = useRef<HTMLDivElement>(null);
  const added = useRef<number | null>(null);
  // A row the person asked for has the keyboard in its name.
  useEffect(() => {
    if (added.current === null) return;
    const key = added.current;
    added.current = null;
    list.current?.querySelector<HTMLInputElement>(`[data-row="${key}"] input`)?.focus();
  });
  const set = (key: number, part: Partial<VariableDraft>) =>
    onChange(drafts.map((draft) => (draft.key === key ? { ...draft, ...part } : draft)));
  /** `NAME=value` lines, as a `.env` file holds them: each takes a row of its own. */
  const paste = (key: number, text: string): boolean => {
    const { entries } = parseDotenv(text);
    if (entries.length === 0) return false;
    const rows = entries.map((entry) =>
      draftVariable({ ...entry, secret: looksSecret(entry.name) }),
    );
    onChange(drafts.flatMap((draft) => (draft.key === key ? rows : [draft])));
    return true;
  };
  return (
    <div className="agent-variables" ref={list} data-testid="agent-variables">
      {drafts.length > 0 ? (
        <div className="agent-variable agent-variables-head" aria-hidden="true">
          <span>Name</span>
          <span>Value</span>
          <span>Secret</span>
        </div>
      ) : null}
      {drafts.map((draft, at) => {
        const keeps = draft.kept && draft.secret;
        return (
          <fieldset
            className="agent-variable"
            key={draft.key}
            data-row={draft.key}
            disabled={disabled}
          >
            <legend className="sr-only">{draft.name || `Variable ${at + 1}`}</legend>
            <input
              id={`${ids}-${draft.key}-name`}
              className="g-input agent-variable-mono"
              aria-label="Name"
              placeholder="NAME"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="characters"
              value={draft.name}
              onPaste={(event) => {
                const text = event.clipboardData.getData("text");
                if (text.includes("=") && paste(draft.key, text)) event.preventDefault();
              }}
              onChange={(event) => {
                const name = event.currentTarget.value;
                // The switch follows the name until there is a value to hide or show.
                const secret = draft.value === "" && !draft.kept ? looksSecret(name) : draft.secret;
                set(draft.key, { name, secret });
              }}
            />
            <input
              className="g-input agent-variable-mono"
              type={draft.secret ? "password" : "text"}
              aria-label={`Value of ${draft.name || `variable ${at + 1}`}`}
              placeholder={
                draft.unreadable
                  ? "Cannot be read: type it again"
                  : keeps
                    ? "Kept: type to replace it"
                    : "Its value"
              }
              spellCheck={false}
              autoComplete="off"
              value={draft.value}
              onChange={(event) => set(draft.key, { value: event.currentTarget.value })}
            />
            <input
              type="checkbox"
              role="switch"
              className="g-switch"
              aria-label={`${draft.name || `Variable ${at + 1}`} is a secret`}
              aria-checked={draft.secret}
              checked={draft.secret}
              // What was a secret stays one: turned off, it would show what was hidden.
              disabled={disabled || keeps}
              onChange={(event) => set(draft.key, { secret: event.currentTarget.checked })}
            />
            <button
              type="button"
              className="g-button g-button-ghost g-button-icon g-button-28"
              aria-label={`Remove ${draft.name || `variable ${at + 1}`}`}
              onClick={() => {
                onChange(drafts.filter((other) => other.key !== draft.key));
                list.current?.querySelector<HTMLButtonElement>(".agent-variables-add")?.focus();
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        className="g-button g-button-outline g-button-28 agent-variables-add"
        disabled={disabled}
        onClick={() => {
          const draft = draftVariable();
          added.current = draft.key;
          onChange([...drafts, draft]);
        }}
      >
        <Plus size={14} aria-hidden="true" /> Add a variable
      </button>
    </div>
  );
}

/** The variables one added agent starts with, in a dialog of their own. */
export function AgentVariablesDialog({
  agentId,
  agentName,
  api,
  wanted = [],
  onSaved,
  onClose,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly api: MoreAgentsApi;
  /** The names a way to sign in reads: each has a row to give its value in. */
  readonly wanted?: readonly string[];
  readonly onSaved: () => void;
  readonly onClose: () => void;
}) {
  const [drafts, setDrafts] = useState<readonly VariableDraft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lead = useId();
  const names = wanted.join("\n");
  useEffect(() => {
    let live = true;
    api.variables(agentId).then(
      (variables) => {
        if (!live) return;
        const kept = draftsOf(variables);
        const missing = names
          .split("\n")
          .filter((name) => name !== "" && !kept.some((draft) => draft.name === name));
        const rows = [
          ...kept,
          // A key an agent asks for is a secret whatever its name.
          ...missing.map((name) => draftVariable({ name, secret: true })),
        ];
        setDrafts(rows.length > 0 ? rows : [draftVariable()]);
      },
      (reason) => live && setError(errorMessage(reason)),
    );
    return () => {
      live = false;
    };
  }, [api, agentId, names]);
  const problem = drafts ? variablesProblem(drafts) : null;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (drafts === null || busy) return;
    if (problem !== null) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await api.setVariables(agentId, inputsOf(drafts));
      onSaved();
    } catch (reason) {
      setError(errorMessage(reason));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={wanted.length > 0 ? `Sign in to ${agentName}` : `Variables of ${agentName}`}
      size="md"
      waits={drafts === null && error === null}
      closeDisabled={busy}
      onClose={onClose}
    >
      <form className="add-agent" aria-describedby={lead} onSubmit={(event) => void save(event)}>
        <p className="add-agent-lead" id={lead}>
          {wanted.length > 0
            ? `${agentName} reads ${wanted.length === 1 ? "a key" : "its keys"} from ${wanted.length === 1 ? "this variable" : "these variables"}.`
            : `${agentName} starts with these, in every project.`}{" "}
          Secrets are sealed in this computer's secure storage, and a chat hides them wherever the
          agent prints them.
        </p>
        {drafts ? (
          <VariableRows
            drafts={drafts}
            disabled={busy}
            onChange={(next) => {
              setDrafts(next);
              setError(null);
            }}
          />
        ) : error === null ? (
          <p className="add-agent-lead g-slow" role="status">
            Reading its variables.
          </p>
        ) : null}
        {error ? (
          <p className="ui-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="g-dialog-actions">
          <button type="button" className="g-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="g-button g-button-primary"
            disabled={drafts === null || busy}
            data-testid="agent-variables-save"
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
