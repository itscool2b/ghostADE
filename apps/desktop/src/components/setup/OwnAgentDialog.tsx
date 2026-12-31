import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { AgentAnswer, AgentEntry } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import {
  draftsOf,
  inputsOf,
  type MoreAgentsApi,
  partLine,
  type VariableDraft,
  variablesProblem,
} from "../../lib/moreAgents";
import { Modal } from "../chat/Modal";
import { Fold, Notice } from "../settings/SettingsRow";
import { Answer } from "./AddAgentDialog";
import { VariableRows } from "./AgentVariables";
import "./more-agents.css";

/**
 * A command of the person's own as an agent: its name, the command, its arguments and what it is
 * started with. Try starts it once and says in plain words what it answered; it keeps nothing. For
 * an agent that speaks the Agent Client Protocol and is not in the public list.
 */
export function OwnAgentDialog({
  api,
  agent = null,
  onSaved,
  onClose,
}: {
  readonly api: MoreAgentsApi;
  /** The one whose command is changed; without it, one is added. */
  readonly agent?: AgentEntry | null;
  readonly onSaved: (agentId: string) => void;
  readonly onClose: () => void;
}) {
  const ids = useId();
  const id = agent?.id ?? null;
  const [name, setName] = useState(agent?.name ?? "");
  const [program, setProgram] = useState(agent?.added?.command?.program ?? "");
  const [args, setArgs] = useState(agent?.added?.command?.arguments ?? "");
  const [variables, setVariables] = useState<readonly VariableDraft[] | null>(id ? null : []);
  const [parted, setParted] = useState(false);
  const [trying, setTrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [answer, setAnswer] = useState<AgentAnswer | null>(null);
  const [silent, setSilent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const tries = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      // Closed while it is tried: the program ends with the dialog.
      if (tries.current) void api.stopTrying().catch(() => {});
    };
  }, [api]);
  useEffect(() => {
    if (id === null) return;
    let current = true;
    api.variables(id).then(
      (value) => current && setVariables(draftsOf(value)),
      (reason) => current && setError(errorMessage(reason)),
    );
    return () => {
      current = false;
    };
  }, [api, id]);
  /** What it answered was about the command as it stood. */
  const changed = () => {
    setAnswer(null);
    setSilent(null);
    setError(null);
  };
  /** A whole line, as it is copied from a page, stands in both fields. */
  const part = (line: string): boolean => {
    if (args.trim() !== "") return false;
    const command = partLine(line);
    if (!command) return false;
    setProgram(command.program);
    setArgs(command.arguments);
    setParted(command.arguments !== "");
    return true;
  };
  const problem = variables ? variablesProblem(variables) : null;
  const input = () => ({
    id,
    name: name.trim(),
    command: { program: program.trim(), arguments: args.trim() },
    variables: inputsOf(variables ?? []),
  });
  const attempt = async () => {
    changed();
    if (problem !== null) return setError(problem);
    setTrying(true);
    tries.current = true;
    try {
      const said = await api.tryOwn(input());
      if (!live.current) return;
      setAnswer(said);
      if (name.trim() === "" && said.name) setName(said.name);
    } catch (reason) {
      if (live.current && tries.current) setSilent(errorMessage(reason));
    } finally {
      tries.current = false;
      if (live.current) setTrying(false);
    }
  };
  const stop = () => {
    // What a stopped try says is not an answer.
    tries.current = false;
    void api.stopTrying().catch(() => {});
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || trying || !ready) return;
    if (problem !== null) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveOwn(input());
      onSaved(saved);
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  };
  const ready = program.trim() !== "" && variables !== null;
  const count = variables?.length ?? 0;
  return (
    <Modal
      title={agent ? `Change ${agent.name}` : "Add your own agent"}
      size="md"
      waits={variables === null && error === null}
      closeDisabled={saving}
      onClose={onClose}
    >
      <form
        className="add-agent"
        aria-describedby={`${ids}-lead`}
        data-testid="own-agent"
        onSubmit={(event) => void save(event)}
      >
        <p className="add-agent-lead" id={`${ids}-lead`}>
          The command that starts an agent on this computer. It must speak the Agent Client Protocol
          over its standard input and output.
        </p>
        <label className="ui-field">
          Name
          <input
            className="g-input"
            value={name}
            maxLength={60}
            autoComplete="off"
            required
            disabled={saving}
            data-autofocus={agent ? undefined : ""}
            onChange={(event) => {
              setName(event.currentTarget.value);
              setError(null);
            }}
          />
        </label>
        <label className="ui-field">
          Command
          <input
            className="g-input own-agent-mono"
            value={program}
            placeholder="my-agent"
            autoComplete="off"
            spellCheck={false}
            required
            disabled={saving}
            aria-describedby={parted ? `${ids}-parted` : undefined}
            data-testid="own-agent-command"
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (program.trim() === "" && part(text)) {
                event.preventDefault();
                changed();
              }
            }}
            onBlur={() => part(program)}
            onChange={(event) => {
              setProgram(event.currentTarget.value);
              setParted(false);
              changed();
            }}
          />
        </label>
        <label className="ui-field">
          Arguments
          <input
            className="g-input own-agent-mono"
            value={args}
            placeholder="--acp"
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
            data-testid="own-agent-arguments"
            onChange={(event) => {
              setArgs(event.currentTarget.value);
              setParted(false);
              changed();
            }}
          />
        </label>
        {parted ? (
          <p className="own-agent-parted" id={`${ids}-parted`} role="status">
            The line was a command and its arguments: each stands in its own field.
          </p>
        ) : null}
        <Fold
          summary={count === 0 ? "Variables it starts with" : `Variables it starts with (${count})`}
          rows
        >
          <VariableRows
            drafts={variables ?? []}
            disabled={saving}
            onChange={(next) => {
              setVariables(next);
              changed();
            }}
          />
        </Fold>
        {trying ? (
          <div className="add-agent-step" role="status">
            <span>Starting it and asking what it can do</span>
            <span className="g-progress" aria-hidden="true" />
          </div>
        ) : null}
        {answer ? <Answer answer={answer} /> : null}
        {silent ? (
          <Notice tone="danger" role="alert" testId="own-agent-silent">
            <p>
              <strong>That did not work.</strong>
            </p>
            <p>{silent}</p>
          </Notice>
        ) : null}
        {error ? (
          <p className="ui-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="g-dialog-actions">
          <button
            type="button"
            className="g-button g-button-outline own-agent-try"
            disabled={!ready || saving}
            data-testid="own-agent-try"
            onClick={() => (trying ? stop() : void attempt())}
          >
            {trying ? "Stop" : "Try"}
          </button>
          <button type="button" className="g-button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="g-button g-button-primary"
            disabled={!ready || name.trim() === "" || saving || trying}
            data-testid="own-agent-save"
          >
            {saving ? (agent ? "Saving…" : "Adding…") : agent ? "Save" : "Add"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
