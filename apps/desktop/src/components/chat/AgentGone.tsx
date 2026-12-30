/**
 * The chat's agent was one the person added, and they took it away again. What was said stays to
 * read; it goes on with another agent, or with this one once it is added again.
 */
export function AgentGone({
  agentName,
  other,
  busy = false,
  onOther,
  onOpenAgents,
}: {
  readonly agentName: string;
  /** The first other agent that is ready here. */
  readonly other: { readonly id: string; readonly name: string } | null;
  /** The chat is being handed over. */
  readonly busy?: boolean;
  readonly onOther?: (agentId: string) => void;
  readonly onOpenAgents?: () => void;
}) {
  const hands = other !== null && onOther !== undefined;
  return (
    <div className="chat-block" data-kind="gone" data-testid="agent-gone" role="status">
      <div className="chat-block-head">
        <span className="chat-block-title">{agentName} is not among your agents any more.</span>
      </div>
      <p className="chat-auth-lead">
        This chat stays to read.{" "}
        {hands
          ? `${other.name} can go on with it from a summary of what was said, or add ${agentName} again.`
          : `Add ${agentName} again to go on with it.`}
      </p>
      <div className="ui-row chat-auth-actions">
        {hands ? (
          <button
            type="button"
            className="g-button g-button-primary"
            disabled={busy}
            onClick={() => onOther(other.id)}
          >
            Continue with {other.name}
          </button>
        ) : null}
        {onOpenAgents ? (
          <button
            type="button"
            className={hands ? "g-button" : "g-button g-button-primary"}
            disabled={busy}
            onClick={onOpenAgents}
          >
            Open Agents
          </button>
        ) : null}
      </div>
    </div>
  );
}
