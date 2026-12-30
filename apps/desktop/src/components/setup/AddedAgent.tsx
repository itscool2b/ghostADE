import { type ReactNode, useEffect, useState } from "react";
import type { AddedAgent, AgentEntry } from "../../bindings";
import { formatBytes } from "../../lib/dataCleanup";
import { errorMessage } from "../../lib/errors";
import {
  answeredAs,
  answerWords,
  licenseWords,
  listWords,
  type MoreAgentsApi,
  originWords,
} from "../../lib/moreAgents";
import { Modal } from "../chat/Modal";
import type { RowMenuItem } from "../RowMenu";
import { Notice, Row, Switch } from "../settings/SettingsRow";
import { useCheck } from "./AddAgentDialog";
import { AddedSignIn } from "./AddedSignIn";
import { AgentVariablesDialog } from "./AgentVariables";
import { OwnAgentDialog } from "./OwnAgentDialog";
import "./more-agents.css";

/**
 * An agent the person added, on the Agents page: its facts and settings in place of what Ghost
 * knows of its own agents, the entries it brings to the row's menu, and the dialogs they open.
 * Null for every other agent.
 */
export function useAddedAgent({
  agent,
  api,
}: {
  readonly agent: AgentEntry;
  readonly api: MoreAgentsApi | undefined;
}): {
  readonly items: readonly RowMenuItem[];
  readonly detail: ReactNode;
  readonly dialogs: ReactNode;
} | null {
  const [open, setOpen] = useState<"variables" | "command" | "sign-in" | "remove" | null>(null);
  const { asking, check } = useCheck(async () => {
    await api?.check(agent.id);
  });
  const added = agent.added;
  if (!added || !api) return null;
  // What a dialog changed comes back with the agents, as every change of theirs does.
  const close = () => setOpen(null);
  const ways = added.answer?.sign_in ?? [];
  const items: RowMenuItem[] = [];
  if (ways.length > 0) items.push({ label: "Sign in…", onSelect: () => setOpen("sign-in") });
  if (added.command) items.push({ label: "Change…", onSelect: () => setOpen("command") });
  items.push(
    { label: asking ? "Checking…" : "Check again", disabled: asking, onSelect: check },
    ...(added.website ? [{ label: "Its page", href: added.website }] : []),
    { label: "remove", separator: true },
    {
      label: "Remove…",
      danger: true,
      testId: "agent-remove",
      onSelect: () => setOpen("remove"),
    },
  );
  const dialogs =
    open === "variables" ? (
      <AgentVariablesDialog
        agentId={agent.id}
        agentName={agent.name}
        api={api}
        onSaved={close}
        onClose={close}
      />
    ) : open === "command" ? (
      <OwnAgentDialog api={api} agent={agent} onSaved={close} onClose={close} />
    ) : open === "sign-in" ? (
      <AddedSignIn
        agentId={agent.id}
        agentName={agent.name}
        ways={ways}
        api={api}
        onClose={close}
      />
    ) : open === "remove" ? (
      <RemoveAgentDialog agent={agent} added={added} api={api} onRemoved={close} onClose={close} />
    ) : null;
  return {
    items,
    dialogs,
    detail: (
      <Detail
        agent={agent}
        added={added}
        api={api}
        asking={asking}
        onCheck={check}
        onVariables={() => setOpen("variables")}
        onSignIn={() => setOpen("sign-in")}
        onCommand={() => setOpen("command")}
      />
    ),
  };
}

function Detail({
  agent,
  added,
  api,
  asking,
  onCheck,
  onVariables,
  onSignIn,
  onCommand,
}: {
  readonly agent: AgentEntry;
  readonly added: AddedAgent;
  readonly api: MoreAgentsApi;
  readonly asking: boolean;
  readonly onCheck: () => void;
  readonly onVariables: () => void;
  readonly onSignIn: () => void;
  readonly onCommand: () => void;
}) {
  // What was pressed shows at once, until the agent's own entry says the same.
  const [allows, setAllows] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setAllows((pressed) => (pressed === added.unattended ? null : pressed)), [added]);
  const reason =
    agent.availability.state === "missing" || agent.availability.state === "broken"
      ? agent.availability.reason
      : null;
  const { answer, command, trouble } = added;
  const ways = answer?.sign_in ?? [];
  const called = answer ? answeredAs(answer) : null;
  const license = licenseWords(added.license);
  const change = (label: string, onSelect: () => void) => (
    <button
      type="button"
      className="g-button g-button-outline g-button-28"
      aria-label={label}
      onClick={onSelect}
    >
      Change
    </button>
  );
  return (
    <div className="agent-detail added-agent" data-testid="added-agent">
      <p className="agent-detail-lead">{agent.description}</p>
      {reason ? (
        <p className="agent-detail-reason">{reason}</p>
      ) : trouble ? (
        <Notice
          tone="warning"
          role="status"
          className="added-agent-trouble"
          action={
            <button
              type="button"
              className="g-button g-button-outline g-button-28"
              disabled={asking}
              onClick={onCheck}
            >
              {asking ? "Checking…" : "Check again"}
            </button>
          }
        >
          Ghost started it to ask what it can do, and that did not work. {trouble}
        </Notice>
      ) : null}
      <dl className="agent-facts">
        {added.maker ? <Fact label="Made by">{added.maker}</Fact> : null}
        {license ? <Fact label="License">{license}</Fact> : null}
        {command ? null : <Fact label="Comes from">{originWords(added.origin)}</Fact>}
        {answer ? (
          <Fact label="Can do">
            {called ? (
              <span className="agent-fact-line">{`It calls itself ${called}.`}</span>
            ) : null}
            {answerWords(answer).map((line) => (
              <span className="agent-fact-line" key={line}>
                {line}
              </span>
            ))}
          </Fact>
        ) : null}
        {added.size === null ? null : <Fact label="Size">{formatBytes(added.size)}</Fact>}
      </dl>
      <div className="added-agent-rows">
        {command ? (
          <Row
            title="Command"
            setting={`${agent.id} command`}
            detail={
              <code className="own-agent-mono">
                {[command.program, command.arguments].filter(Boolean).join(" ")}
              </code>
            }
          >
            {change(`Change the command of ${agent.name}`, onCommand)}
          </Row>
        ) : null}
        {ways.length > 0 ? (
          <Row
            title="Sign-in"
            setting={`${agent.id} sign-in`}
            detail={`It offers ${listWords(ways.map((way) => way.name))}. It does not say who is signed in.`}
          >
            <button
              type="button"
              className="g-button g-button-outline g-button-28"
              aria-label={`Sign in to ${agent.name}`}
              onClick={onSignIn}
            >
              Sign in
            </button>
          </Row>
        ) : null}
        <Row
          title="Variables"
          setting={`${agent.id} variables`}
          detail={
            added.variables.length > 0
              ? `It starts with ${listWords(added.variables)}.`
              : "What it reads from its surroundings, such as a key."
          }
        >
          {change(`Change the variables of ${agent.name}`, onVariables)}
        </Row>
        <Row
          title="Bots and Software Factory may start it"
          setting={`${agent.id} unattended`}
          detail="While this is off, only you start its chats."
        >
          <Switch
            label={`Bots and Software Factory may start ${agent.name}`}
            checked={allows ?? added.unattended}
            disabled={allows !== null}
            testId="agent-unattended"
            onChange={(allowed) => {
              setAllows(allowed);
              setError(null);
              api.setUnattended(agent.id, allowed).catch((failure) => {
                setAllows(null);
                setError(errorMessage(failure));
              });
            }}
          />
        </Row>
      </div>
      {error ? (
        <p className="ui-error added-agent-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="agent-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Removing an added agent: what goes, and what stays. */
function RemoveAgentDialog({
  agent,
  added,
  api,
  onRemoved,
  onClose,
}: {
  readonly agent: AgentEntry;
  readonly added: AddedAgent;
  readonly api: MoreAgentsApi;
  readonly onRemoved: () => void;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const goes = [
    added.command
      ? "Ghost forgets its command. The program itself stays on this computer."
      : added.size === null
        ? "Its program goes from this computer."
        : `Its program goes from this computer (${formatBytes(added.size)}).`,
    added.variables.length > 0 ? "The variables you gave it go with it." : null,
    "What it saved in places of its own, such as a sign-in, stays.",
  ].filter(Boolean);
  return (
    <Modal title={`Remove ${agent.name}?`} closeDisabled={busy} onClose={onClose}>
      <div className="add-agent" data-testid="remove-agent">
        <p className="add-agent-lead">{goes.join(" ")}</p>
        <p className="add-agent-lead">
          Its chats stay to read, and another agent can take them over.
        </p>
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
            type="button"
            className="g-button g-button-danger"
            disabled={busy}
            data-testid="remove-agent-confirm"
            onClick={() => {
              setBusy(true);
              setError(null);
              api.remove(agent.id).then(onRemoved, (reason) => {
                setBusy(false);
                setError(errorMessage(reason));
              });
            }}
          >
            {busy ? "Removing…" : "Remove"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
