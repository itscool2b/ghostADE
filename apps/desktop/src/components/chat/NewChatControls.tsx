import { type ReactNode, type RefObject, useLayoutEffect } from "react";
import type { AgentEntry, SessionLists } from "../../bindings";
import type { NewChatDraft, NewChatState } from "../../lib/chat/appStore";
import { NO_CHOICES, terminalLists, useNewChatStart } from "../../lib/chat/newChatStart";
import { Pickers } from "./Pickers";

/** The same controls a chat uses, reading the catalog until an agent starts. */
export function NewChatControls({
  agent,
  draft,
  state,
  folderId,
  loose,
  terminal,
  reported,
  compact = false,
  children,
}: {
  readonly agent: AgentEntry | null;
  readonly draft: NewChatDraft;
  readonly state: NewChatState;
  readonly folderId: string | null;
  readonly loose: boolean;
  readonly terminal: boolean;
  readonly compact?: boolean;
  readonly reported?: RefObject<SessionLists | null>;
  readonly children: ReactNode;
}) {
  const start = useNewChatStart({
    api: draft.api,
    agentId: agent?.id ?? null,
    folderId,
    loose,
    choices: (agent && state.choices[agent.id]) ?? NO_CHOICES,
    answers: agent?.availability.state === "ready" && state.auth?.state !== "sign_in_required",
    onChoose: (choices) => {
      if (agent) draft.choose(agent.id, choices);
    },
  });
  const lists = terminal && start.lists ? terminalLists(start.lists) : start.lists;
  useLayoutEffect(() => {
    if (reported) reported.current = lists;
  }, [reported, lists]);
  return (
    <Pickers
      compact={compact}
      lists={lists}
      agentControl={children}
      autonomy={lists?.autonomy.requested ?? "ask"}
      status="stopped"
      error={null}
      optionError={start.error}
      onSetAutonomy={(level) => start.onSetControl({ type: "access", value: `legacy:${level}` })}
      onSetOption={start.onSetOption}
      onSetControl={start.onSetControl}
      fresh={{ asking: start.asking }}
      scope={agent?.id}
    />
  );
}
