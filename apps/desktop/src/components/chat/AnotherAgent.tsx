import { X } from "lucide-react";
import type { AgentEntry, SeveralAgent } from "../../bindings";
import type { NewChatDraft } from "../../lib/chat/appStore";
import { useNewChatStart } from "../../lib/chat/newChatStart";
import { AgentPill } from "./AgentPill";
import { Pickers } from "./Pickers";
import "./several.css";

export interface OtherAgent extends SeveralAgent {
  key: string;
}

export function AnotherAgent({
  draft,
  agents,
  folder,
  loose,
  other,
  onChange,
  onRemove,
}: {
  readonly draft: NewChatDraft;
  readonly agents: readonly AgentEntry[];
  readonly folder: string | null;
  readonly loose: boolean;
  readonly other: OtherAgent;
  readonly onChange: (value: OtherAgent) => void;
  readonly onRemove: () => void;
}) {
  const agent = agents.find((a) => a.id === other.agent_id) ?? null;
  const start = useNewChatStart({
    api: draft.api,
    agentId: other.agent_id,
    folderId: folder,
    loose,
    choices: other.start ?? {},
    answers: agent?.availability.state === "ready",
    onChoose: (choices) => onChange({ ...other, start: choices }),
  });
  return (
    <div className="chat-composer-controls several-picker">
      <Pickers
        compact
        lists={start.lists}
        autonomy={start.lists?.autonomy.requested ?? "ask"}
        status="stopped"
        error={start.error}
        scope={other.key}
        fresh={{ asking: start.asking }}
        onSetAutonomy={() => {}}
        onSetOption={start.onSetOption}
        onSetControl={start.onSetControl}
        agentControl={
          <AgentPill
            agentId={other.agent_id}
            agentName={agent?.name ?? other.agent_id}
            agent={agent}
            signedOut={false}
            agents={agents}
            fresh={{ agents }}
            onChoose={(agent_id) => onChange({ key: other.key, agent_id, start: {} })}
          />
        }
      />
      <button
        type="button"
        className="g-button g-button-ghost g-button-icon g-button-28"
        aria-label="Remove agent"
        onClick={onRemove}
      >
        <X size={14} />
      </button>
    </div>
  );
}
