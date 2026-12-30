import { useCallback, useEffect, useRef, useState } from "react";
import type { AddingAgent, AgentAnswer, AgentEntry, OfferedAgent } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import {
  answeredAs,
  answerWords,
  licenseWords,
  listWords,
  type MoreAgentsApi,
  originWords,
  sizeWords,
  stepWords,
} from "../../lib/moreAgents";
import { Modal } from "../chat/Modal";
import { Notice } from "../settings/SettingsRow";
import { Progress } from "./MoreAgents";
import "./more-agents.css";

/**
 * The one sheet between an agent of the public list and this computer: who made the program, where
 * it comes from, what it may be used under and how large it is, and that it runs with the person's
 * rights. Add is pressed here and nowhere else. It goes on when the sheet is closed; the row of the
 * list then says how far it is.
 */
export function AddAgentDialog({
  agent,
  entry,
  adding,
  api,
  onRead,
  onSignIn,
  onDone,
  onClose,
}: {
  readonly agent: OfferedAgent;
  /** It stands among the person's agents: what it answered is in there. */
  readonly entry: AgentEntry | null;
  readonly adding: AddingAgent | null;
  readonly api: MoreAgentsApi;
  /** Reads the list again: it names another version than this sheet does. */
  readonly onRead: () => void;
  readonly onSignIn: () => void;
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const [size, setSize] = useState<{ bytes: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [asked, setAsked] = useState(false);
  const step = adding?.step ?? null;
  const failed = step?.step === "failed" ? step.message : error;
  const { id, version } = agent;
  const added = entry?.added ?? null;
  // Between the press and the first word about it, and between the last one and the agent itself.
  const busy = failed === null && (step !== null || (asked && added === null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: Another version is another file.
  useEffect(() => {
    let live = true;
    setSize(null);
    api.size(id).then(
      (bytes) => live && setSize({ bytes }),
      () => live && setSize({ bytes: null }),
    );
    return () => {
      live = false;
    };
  }, [api, id, version]);
  const add = () => {
    setAsked(true);
    setError(null);
    setStopped(false);
    api.add(id, version).then(
      (kept) => {
        if (kept) return;
        setAsked(false);
        setStopped(true);
      },
      (reason) => {
        setAsked(false);
        setError(errorMessage(reason));
        onRead();
      },
    );
  };
  // Closed over a failure, the row of the list has nothing left to say about it.
  const leave = () => {
    if (step?.step === "failed") void api.stopAdding(id).catch(() => {});
    onClose();
  };
  if (added && !busy)
    return (
      <Added
        name={agent.name}
        answer={added.answer}
        trouble={added.trouble}
        onCheck={() => api.check(id)}
        onSignIn={onSignIn}
        onDone={onDone}
      />
    );
  const license = licenseWords(agent.license);
  const site = agent.website ?? agent.repository;
  return (
    <Modal title={`Add ${agent.name}`} size="md" onClose={leave}>
      <div className="add-agent" data-testid="add-agent">
        <p className="add-agent-lead">{agent.description}</p>
        <dl className="g-facts">
          <dt>Made by</dt>
          <dd>{agent.maker ?? "The list does not say"}</dd>
          <dt>License</dt>
          <dd>
            {license && agent.license_url ? (
              <a className="g-link" href={agent.license_url} target="_blank" rel="noreferrer">
                {license}
              </a>
            ) : (
              (license ?? "The list does not say")
            )}
          </dd>
          <dt>Comes from</dt>
          <dd>{originWords(agent.origin)}</dd>
          {site ? (
            <>
              <dt>Its page</dt>
              <dd>
                <a className="g-link" href={site} target="_blank" rel="noreferrer">
                  {address(site)}
                </a>
              </dd>
            </>
          ) : null}
          <dt>Download</dt>
          <dd data-testid="add-agent-size">
            {size === null ? "Asking its server" : sizeWords(size.bytes, agent.origin)}
          </dd>
        </dl>
        <Notice role="note">
          <p>
            It runs with your rights on this computer: it can read and change whatever you can.
            Ghost did not make it and has not checked it.
          </p>
          <p>Its chats start at Ask. The agent itself decides what it asks about before it acts.</p>
        </Notice>
        {busy ? (
          <div className="add-agent-step" role="status">
            <span>{step === null ? "Starting" : stepWords(step)}</span>
            <Progress
              step={step ?? { step: "downloading", received: 0, total: null }}
              label={`Adding ${agent.name}`}
            />
            <span className="ui-muted">You can close this. Ghost goes on adding it.</span>
          </div>
        ) : null}
        {failed !== null ? (
          <p className="ui-error" role="alert">
            {failed}
          </p>
        ) : stopped ? (
          <p className="add-agent-lead" role="status">
            Stopped. Nothing was added.
          </p>
        ) : null}
        <div className="g-dialog-actions">
          {busy ? (
            <button
              type="button"
              className="g-button"
              onClick={() => void api.stopAdding(id).catch(() => {})}
            >
              Stop
            </button>
          ) : (
            <>
              <button type="button" className="g-button" onClick={leave}>
                Cancel
              </button>
              <button
                type="button"
                className="g-button g-button-primary"
                data-autofocus=""
                data-testid="add-agent-add"
                onClick={add}
              >
                {failed === null ? "Add" : "Try again"}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** "github.com/block/goose": an address as people read it. */
function address(url: string): string {
  return url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");
}

/**
 * It is here: what it said when Ghost asked it, and how to sign in where it offers that. One that
 * did not answer is added all the same, and says why it did not.
 */
function Added({
  name,
  answer,
  trouble,
  onCheck,
  onSignIn,
  onDone,
}: {
  readonly name: string;
  readonly answer: AgentAnswer | null;
  readonly trouble: string | null;
  readonly onCheck: () => Promise<unknown>;
  readonly onSignIn: () => void;
  readonly onDone: () => void;
}) {
  const { asking, check } = useCheck(onCheck);
  const ways = answer?.sign_in ?? [];
  const done = useRef<HTMLButtonElement>(null);
  // What was pressed is gone: the keyboard stands on the answer.
  useEffect(() => done.current?.focus({ preventScroll: true }), []);
  return (
    <Modal title={`${name} is added`} size="md" onClose={onDone}>
      <div className="add-agent" data-testid="agent-added">
        {trouble ? (
          <Notice
            tone="warning"
            role="status"
            action={
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                disabled={asking}
                onClick={check}
              >
                {asking ? "Checking…" : "Check again"}
              </button>
            }
          >
            Ghost started it once to ask what it can do, and that did not work. {trouble}
          </Notice>
        ) : answer ? (
          <Answer answer={answer} />
        ) : (
          <p className="add-agent-lead g-slow" role="status">
            Asking it what it can do.
          </p>
        )}
        {ways.length > 0 ? (
          <p className="add-agent-lead">
            {ways.length === 1
              ? "It can sign you in. Do that now, or when a chat asks for it."
              : `It can sign you in with ${listWords(ways.map((way) => way.name))}. Do that now, or when a chat asks for it.`}
          </p>
        ) : null}
        <div className="g-dialog-actions">
          {ways.length > 0 ? (
            <>
              <button type="button" className="g-button" onClick={onDone}>
                Later
              </button>
              <button
                type="button"
                ref={done}
                className="g-button g-button-primary"
                onClick={onSignIn}
              >
                Sign in
              </button>
            </>
          ) : (
            <button type="button" ref={done} className="g-button g-button-primary" onClick={onDone}>
              Done
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Asks an agent again what it is, one question at a time. Its own entry says how that ended. */
export function useCheck(ask: () => Promise<unknown>): {
  readonly asking: boolean;
  readonly check: () => void;
} {
  const [asking, setAsking] = useState(false);
  const latest = useRef(ask);
  latest.current = ask;
  const check = useCallback(() => {
    setAsking(true);
    const over = () => setAsking(false);
    latest.current().then(over, over);
  }, []);
  return { asking, check };
}

/** What an agent said about itself, in plain words. */
export function Answer({ answer }: { readonly answer: AgentAnswer }) {
  const called = answeredAs(answer);
  return (
    <Notice tone="done" role="status" testId="agent-answer">
      <p>
        <strong>{called ? `It answered as ${called}.` : "It answered."}</strong>
      </p>
      <p>{answerWords(answer).join(" ")}</p>
    </Notice>
  );
}
