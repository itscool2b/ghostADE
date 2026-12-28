import { CircleAlert, RotateCcw, ScrollText } from "lucide-react";
import type { ErrorActions } from "../../lib/chat/present";
import { diagnosticText } from "../../lib/chat/stepText";
import type { ErrorItem } from "../../lib/chat/transcript";
import { cutAt } from "../../lib/format";

function recoveryHint(kind: ErrorItem["errorKind"], actions: ErrorActions) {
  if (actions.recreate) return "Recreate the worktree folder before retrying.";
  switch (kind) {
    case "agent_unavailable":
      return "Check that the agent is installed and enabled in Settings.";
    case "folder_missing":
      return "Restore the chat folder or start a chat in another folder.";
    case "folder_not_allowed":
      return "Check that Ghost has permission to open the chat folder.";
    case "protocol_mismatch":
      return "Check for updates to Ghost and the agent.";
    case "start_timeout":
      return "Check that the agent can start from a terminal, then retry.";
    default:
      return actions.startFresh
        ? "Retry keeps the session. Start fresh opens a new session in this chat."
        : null;
  }
}

/**
 * An error: its message, the redacted detail, and what can be done. Start failures offer Retry
 * (and Start fresh when continuing the earlier session may be what failed); a start that failed
 * because the chat's own worktree folder was deleted also offers Recreate folder; turn errors, where
 * the session stays ready, offer nothing but resending; every card can show the protocol log.
 */
export function ErrorCard({
  item,
  actions,
  onRetry,
  onStartFresh,
  onRecreate,
  onShowLog,
}: {
  readonly item: ErrorItem;
  readonly actions: ErrorActions;
  readonly onRetry: () => void;
  readonly onStartFresh: () => void;
  readonly onRecreate?: () => void;
  readonly onShowLog: () => void;
}) {
  const message = diagnosticText(item.message).trim();
  const firstLine = message.split("\n", 1)[0] ?? "";
  const title = firstLine.length > 180 ? `${cutAt(firstLine, 179)}…` : firstLine;
  const hint = recoveryHint(item.errorKind, actions);
  const extra = diagnosticText(item.detail ?? "").trim();
  const detail = [title !== message ? message : "", extra !== message ? extra : ""]
    .filter(Boolean)
    .join("\n\n");
  return (
    <div
      className="chat-block"
      data-kind="error"
      data-testid="item"
      data-test-kind="error"
      data-test-error-kind={item.errorKind}
    >
      <div className="chat-block-head">
        <CircleAlert size={16} aria-hidden="true" />
        <span className="chat-block-title" data-testid="error-message">
          {title || "The agent could not finish."}
        </span>
      </div>
      {hint ? <p className="chat-error-hint">{hint}</p> : null}
      {detail ? (
        <details className="g-fold">
          <summary>Show details</summary>
          <div className="g-fold-body">
            <pre className="ui-pre" data-testid="error-detail">
              {detail}
            </pre>
          </div>
        </details>
      ) : null}
      <div className="ui-row">
        {actions.recreate && onRecreate ? (
          <button
            type="button"
            className="g-button g-button-primary"
            data-testid="error-recreate-folder"
            onClick={onRecreate}
          >
            Recreate folder
          </button>
        ) : null}
        {actions.retry ? (
          <button
            type="button"
            // One primary: with the folder gone, bringing it back comes before a retry.
            className={actions.recreate && onRecreate ? "g-button" : "g-button g-button-primary"}
            data-testid="error-retry"
            onClick={onRetry}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Retry
          </button>
        ) : null}
        {actions.startFresh ? (
          <button
            type="button"
            className="g-button"
            data-testid="error-start-fresh"
            onClick={onStartFresh}
          >
            Start fresh
          </button>
        ) : null}
        <button
          type="button"
          className="g-button g-button-ghost"
          data-testid="error-show-log"
          onClick={onShowLog}
        >
          <ScrollText size={14} aria-hidden="true" />
          Show log
        </button>
      </div>
    </div>
  );
}
