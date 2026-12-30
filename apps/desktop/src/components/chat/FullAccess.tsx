import { type ReactNode, useCallback, useState } from "react";
import type { AgentEntry, SessionControlChange, SessionLists } from "../../bindings";
import { Modal } from "./Modal";

/** Whether a change of a chat's access lets the agent work without asking. */
export function givesFullAccess(change: SessionControlChange, lists: SessionLists | null): boolean {
  if (change.type !== "access") return false;
  const choice = lists?.controls?.access?.choices?.find(({ value }) => value === change.value);
  return (choice?.legacy_autonomy ?? change.value.replace(/^legacy:/, "")) === "full_auto";
}

/**
 * The question before an agent the person added gets full access. Ghost knows its own agents and
 * what their rules hold back; of a stranger's program it knows only what that asks, and with full
 * access Ghost says yes to all of it. Every other agent's change goes through at once.
 */
export function useFullAccess(agent: AgentEntry | null): {
  /** Makes the change, after the question where there is one. */
  readonly change: (full: boolean, go: () => void) => void;
  readonly question: ReactNode;
} {
  const added = agent?.added != null;
  const name = agent?.name ?? "";
  const [asked, setAsked] = useState<{ readonly go: () => void } | null>(null);
  const change = useCallback(
    (full: boolean, go: () => void) => {
      if (full && added) setAsked({ go });
      else go();
    },
    [added],
  );
  const close = () => setAsked(null);
  return {
    change,
    question: asked ? (
      <Modal title={`Give ${name} full access?`} onClose={close} className="switch-agent-dialog">
        <p className="switch-agent-lead" data-testid="full-access">
          Ghost then says yes to everything it asks for in this chat.
        </p>
        <p className="switch-agent-note">
          It runs with your rights on this computer, and Ghost did not make it and has not checked
          it.
        </p>
        <div className="g-dialog-actions">
          <button type="button" className="g-button" data-autofocus="" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="g-button g-button-primary"
            data-testid="full-access-give"
            onClick={() => {
              close();
              asked.go();
            }}
          >
            Give full access
          </button>
        </div>
      </Modal>
    ) : null,
  };
}
