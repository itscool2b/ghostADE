import { useState } from "react";
import type { SavedPrompt } from "../../bindings";
import { fillPrompt, promptAction, useSavedPrompts } from "../../lib/savedPrompts";
import { Modal } from "../chat/Modal";
import { Card, Row } from "../settings/SettingsRow";
import "./prompts.css";

/** Unattended work receives only a reviewed message. Its own agent, scope and access never change. */
export function PromptInsert({
  project,
  apply,
  limit,
}: {
  project: string | null;
  apply: (text: string) => void;
  limit?: number;
}) {
  const { rows, error } = useSavedPrompts(project);
  const [open, show] = useState(false);
  const [picked, pick] = useState<SavedPrompt | null>(null);
  const [values, set] = useState<Record<string, string>>({});
  const [step, go] = useState(0);
  const current = picked && rows.some((p) => p.id === picked.id) ? picked : null;
  const blanks = current ? fillPrompt(current.text).missing : [];
  const name = blanks[step];
  const result = current ? fillPrompt(current.text, values) : null;
  const tooLong = limit && result && result.filled.length > limit;
  const close = () => {
    show(false);
    pick(null);
    set({});
    go(0);
  };
  if (!rows.length && !error) return null;
  return (
    <>
      <button
        type="button"
        className="g-button g-button-ghost g-button-24"
        onClick={() => show(true)}
      >
        Saved prompts
      </button>
      {open ? (
        <Modal title={current?.name ?? "Saved prompts"} onClose={close}>
          {error ? (
            <p className="ui-error" role="alert">
              {error}
            </p>
          ) : null}
          {current && result ? (
            <>
              {name ? (
                <label key={name} className="ui-field">
                  {name}
                  <input
                    data-autofocus=""
                    className="g-input"
                    value={Object.hasOwn(values, name) ? values[name] : ""}
                    onChange={(event) => set({ ...values, [name]: event.target.value })}
                  />
                </label>
              ) : (
                <p className="prompt-preview">{result.filled}</p>
              )}
              {tooLong ? (
                <p className="ui-error" role="alert">
                  Choose a shorter message, up to {limit} characters.
                </p>
              ) : null}
              <div className="g-dialog-actions">
                <button
                  type="button"
                  className="g-button"
                  onClick={() => {
                    if (step) go(step - 1);
                    else {
                      pick(null);
                      set({});
                    }
                  }}
                >
                  Back
                </button>
                {name ? (
                  <button
                    type="button"
                    className="g-button g-button-primary"
                    disabled={result.missing.includes(name)}
                    onClick={() => go(step + 1)}
                  >
                    Next
                  </button>
                ) : (
                  <button
                    type="button"
                    className="g-button g-button-primary"
                    disabled={!!tooLong || !!result.missing.length}
                    onClick={() => {
                      apply(result.filled);
                      void promptAction({
                        type: "used",
                        id: current.id,
                        project_id: project,
                      }).catch(() => {});
                      close();
                    }}
                  >
                    Use message
                  </button>
                )}
              </div>
            </>
          ) : (
            <Card>
              {rows.map((p) => (
                <Row key={p.id} title={p.name} detail={p.text.split("\n", 1)[0]?.slice(0, 96)}>
                  <button type="button" className="g-button g-button-28" onClick={() => pick(p)}>
                    Choose
                  </button>
                </Row>
              ))}
            </Card>
          )}
        </Modal>
      ) : null}
    </>
  );
}
