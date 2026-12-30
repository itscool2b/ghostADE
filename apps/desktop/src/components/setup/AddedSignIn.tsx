import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentSignIn } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { type MoreAgentsApi, signInWords } from "../../lib/moreAgents";
import { Modal } from "../chat/Modal";
import { type SheetOutcome, TerminalSheet } from "../TerminalSheet";
import { AgentVariablesDialog } from "./AgentVariables";
import "./more-agents.css";

/**
 * Signing in to an agent the person added, by the ways the agent itself offers: it opens the
 * browser, it asks in a terminal, or it reads a key from a variable. One way starts at once, since
 * Sign in was already pressed; of several one is chosen first. An agent never says whether somebody
 * is signed in, so how the sign-in ended is all there is to go by.
 */
export function AddedSignIn({
  agentId,
  agentName,
  ways,
  api,
  onClose,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly ways: readonly AgentSignIn[];
  readonly api: MoreAgentsApi;
  /** "passed": signed in, as far as the agent says. Absent: closed before the end. */
  readonly onClose: (outcome?: SheetOutcome) => void;
}) {
  const only = ways.length === 1 && ways[0]?.kind.type !== "unknown" ? (ways[0] ?? null) : null;
  const [way, setWay] = useState<AgentSignIn | null>(only);
  const back = ways.length > 1 ? () => setWay(null) : undefined;
  if (way?.kind.type === "terminal")
    return (
      <InTerminal
        agentId={agentId}
        agentName={agentName}
        method={way.id}
        api={api}
        onClose={onClose}
      />
    );
  if (way?.kind.type === "variables")
    return (
      <AgentVariablesDialog
        agentId={agentId}
        agentName={agentName}
        api={api}
        wanted={way.kind.names}
        onClose={() => (back ? back() : onClose())}
        onSaved={() => onClose("passed")}
      />
    );
  if (way)
    return (
      <ByItself
        agentId={agentId}
        agentName={agentName}
        method={way.id}
        api={api}
        onBack={back}
        onClose={onClose}
      />
    );
  return (
    <Modal title={`Sign in to ${agentName}`} size="md" onClose={() => onClose()}>
      {ways.length === 0 ? (
        <p className="add-agent-lead">
          {agentName} offers no way to sign in from here. Sign in with the program itself, then go
          on in the chat.
        </p>
      ) : (
        <ul className="g-card sign-in-ways" data-testid="sign-in-ways">
          {ways.map((offered, at) => (
            <li key={offered.id}>
              <button
                type="button"
                className="g-card-open"
                disabled={offered.kind.type === "unknown"}
                data-autofocus={at === 0 ? "" : undefined}
                onClick={() => setWay(offered)}
              >
                <span>
                  <span className="g-card-name">{offered.name}</span>
                  <span className="g-card-line">{signInWords(offered)}</span>
                </span>
                {offered.kind.type === "unknown" ? null : (
                  <span className="g-card-open-end">
                    <ChevronRight size={14} aria-hidden="true" />
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function InTerminal({
  agentId,
  agentName,
  method,
  api,
  onClose,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly method: string;
  readonly api: MoreAgentsApi;
  readonly onClose: (outcome?: SheetOutcome) => void;
}) {
  // One transport for as long as the sheet stands: another would start the terminal anew.
  const transport = useMemo(() => api.signInTerminal(method), [api, method]);
  return (
    <TerminalSheet
      agentId={agentId}
      agentName={agentName}
      transport={transport}
      autoStart
      onClose={onClose}
    />
  );
}

/** The agent signs in by itself, usually in the browser: this waits for it and can end it. */
function ByItself({
  agentId,
  agentName,
  method,
  api,
  onBack,
  onClose,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly method: string;
  readonly api: MoreAgentsApi;
  readonly onBack?: () => void;
  readonly onClose: (outcome?: SheetOutcome) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const closing = useRef(onClose);
  closing.current = onClose;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A round is one try.
  useEffect(() => {
    let live = true;
    let over = false;
    setError(null);
    api.signIn(agentId, method).then(
      () => {
        over = true;
        if (live) closing.current("passed");
      },
      (reason) => {
        over = true;
        if (live) setError(errorMessage(reason));
      },
    );
    return () => {
      live = false;
      if (!over) void api.stopSignIn(agentId).catch(() => {});
    };
  }, [api, agentId, method, round]);
  const again = useCallback(() => setRound((at) => at + 1), []);
  return (
    <Modal title={`Sign in to ${agentName}`} onClose={() => onClose()}>
      <div className="add-agent" data-testid="sign-in-waits">
        {error === null ? (
          <div className="add-agent-step" role="status">
            <span>{agentName} is signing you in, usually in your browser.</span>
            <span className="g-progress" aria-hidden="true" />
            <span className="ui-muted">Finish it there. Ghost notices by itself.</span>
          </div>
        ) : (
          <p className="ui-error" role="alert">
            {error}
          </p>
        )}
        <div className="g-dialog-actions">
          {error !== null && onBack ? (
            <button type="button" className="g-button" onClick={onBack}>
              Another way
            </button>
          ) : null}
          <button type="button" className="g-button" onClick={() => onClose()}>
            {error === null ? "Stop" : "Close"}
          </button>
          {error === null ? null : (
            <button type="button" className="g-button g-button-primary" onClick={again}>
              Try again
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
