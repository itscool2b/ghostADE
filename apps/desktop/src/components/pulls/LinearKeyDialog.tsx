import { useId, useState } from "react";
import { errorMessage } from "../../lib/errors";
import type { PullsApi } from "../../lib/pulls";
import { Modal } from "../chat/Modal";
import "./pulls.css";

/** Where a person makes a key of their own in Linear. */
const KEYS = "https://linear.app/settings/account/security";

/**
 * Takes a key for Linear. Linear is asked with it before it is kept, it goes to the system's secure
 * storage, and nothing shows it again: the field is emptied as soon as the key was taken or refused.
 */
export function LinearKeyDialog({
  api,
  replaces,
  onAdded,
  onClose,
}: {
  readonly api: Pick<PullsApi, "linearConnect">;
  /** There is one already, which stays until this one works. */
  readonly replaces: boolean;
  readonly onAdded: () => void;
  readonly onClose: () => void;
}) {
  const hint = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.linearConnect(key.trim());
      onAdded();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={replaces ? "Use another Linear key" : "Add a Linear key"}
      closeDisabled={busy}
      onClose={onClose}
    >
      <form
        className="linear-key"
        onSubmit={(event) => {
          event.preventDefault();
          if (key.trim() && !busy) void save();
        }}
      >
        <p>
          Make a personal API key in{" "}
          <a className="g-link" href={KEYS} target="_blank" rel="noreferrer">
            Linear's settings
          </a>{" "}
          and paste it here. One that may only read is enough: Ghost changes nothing there.
        </p>
        <div className="linear-key-field">
          <label className="ui-field">
            Key
            <input
              className="g-input"
              type="password"
              value={key}
              maxLength={512}
              autoComplete="off"
              spellCheck={false}
              data-autofocus=""
              data-testid="linear-key"
              disabled={busy}
              aria-describedby={hint}
              onChange={(event) => setKey(event.currentTarget.value)}
            />
          </label>
          <small id={hint} className="ui-muted">
            Kept in this computer's secure storage and never shown again.
          </small>
          {error ? (
            <p role="alert" className="ui-error" data-testid="linear-key-error">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="g-dialog-actions">
          <button type="button" className="g-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="g-button g-button-primary"
            data-testid="linear-key-save"
            disabled={busy || !key.trim()}
          >
            {busy ? "Trying it" : "Add the key"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
