import { useState } from "react";
import type { SavedPrompt } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import {
  fillPrompt,
  type PromptScope,
  promptAction,
  type SavePrompt,
} from "../../lib/savedPrompts";
import { Modal } from "../chat/Modal";
import { Card, Row, Switch } from "../settings/SettingsRow";
import "./prompts.css";

export type Editing = Pick<SavedPrompt, "name" | "text"> & {
  original?: SavedPrompt;
  duplicate?: boolean;
  imported?: boolean;
};

/** A switch for ordinary settings and an explicit, separate opt-in for access. */
export function PromptEditor({
  draft,
  scope,
  close,
}: {
  draft: Editing;
  scope?: PromptScope;
  close: () => void;
}) {
  const source = draft.original;
  const [name, setName] = useState(draft.name);
  const [text, setText] = useState(draft.text);
  const [withAgent, chooseAgent] = useState(!!source?.agent_id);
  const [withAccess, chooseAccess] = useState(!!source?.choices.access && !draft.duplicate);
  const [local, chooseLocal] = useState(!!source?.project_id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agent = source?.agent_id ?? scope?.agent;
  const [choices] = useState(() => source?.choices ?? scope?.capture?.() ?? scope?.choices ?? {});
  const project = source?.project_id ?? scope?.project;
  const tooLong = new TextEncoder().encode(text).length > 32768;
  const blanks = fillPrompt(text).missing;
  const send = async () => {
    if (busy || !name.trim() || !text.trim() || tooLong) return;
    setBusy(true);
    setError(null);
    const save: SavePrompt = {
      type: "save",
      id: draft.duplicate ? null : (source?.id ?? null),
      name: name.trim(),
      text,
      project_id: local ? (project ?? null) : null,
      agent_id: withAgent ? (agent ?? null) : null,
      choices: withAgent
        ? { options: choices.options, access: withAccess ? choices.access : null }
        : {},
    };
    try {
      await promptAction(save);
      close();
    } catch (cause) {
      setBusy(false);
      setError(errorMessage(cause));
    }
  };
  return (
    <Modal
      title={
        draft.imported
          ? "Import prompt"
          : draft.duplicate
            ? "Duplicate prompt"
            : source
              ? "Edit prompt"
              : "Save as a prompt"
      }
      onClose={close}
      closeDisabled={busy}
    >
      <form
        className="prompt-editor"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void send();
        }}
      >
        <label className="ui-field">
          Name
          <input
            className="g-input"
            data-autofocus=""
            value={name}
            maxLength={60}
            required
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="ui-field">
          Message
          <textarea
            className="g-textarea"
            value={text}
            rows={5}
            required
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {tooLong ? (
          <p role="alert" className="ui-error">
            Shorten the message to 32 KB.
          </p>
        ) : (
          <div className="prompt-blanks ui-muted">
            {blanks.length ? (
              <>
                Blanks{" "}
                {blanks.map((blank) => (
                  <span key={blank}>{blank}</span>
                ))}
              </>
            ) : (
              "Use {file} to leave a blank."
            )}
          </div>
        )}
        {agent || project ? (
          <Card>
            {agent ? (
              <Row title="Include agent and settings" detail={agent}>
                <Switch
                  label="Include agent and settings"
                  disabled={busy}
                  checked={withAgent}
                  onChange={(yes) => {
                    chooseAgent(yes);
                    if (!yes) chooseAccess(false);
                  }}
                />
              </Row>
            ) : null}
            {agent && withAgent && choices.access ? (
              <Row
                title="Include access"
                detail={choices.access.replace(/^legacy:/, "").replaceAll("_", " ")}
              >
                <Switch
                  label="Include access"
                  disabled={busy}
                  checked={withAccess}
                  onChange={chooseAccess}
                />
              </Row>
            ) : null}
            {project ? (
              <Row
                title="Only in this project"
                detail={
                  scope?.projectName ?? "Available here only. No file is written to the project."
                }
              >
                <Switch
                  label="Only in this project"
                  disabled={busy}
                  checked={local}
                  onChange={chooseLocal}
                />
              </Row>
            ) : null}
          </Card>
        ) : null}
        {draft.imported ? (
          <p className="ui-muted">
            Check these words before saving. Only the name and message come from the file.
          </p>
        ) : null}
        {error ? (
          <p className="ui-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="g-dialog-actions">
          <button type="button" className="g-button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className="g-button g-button-primary"
            disabled={busy || !name.trim() || !text.trim() || tooLong}
          >
            Save prompt
          </button>
        </div>
      </form>
    </Modal>
  );
}
