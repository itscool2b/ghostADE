import { Check } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { OtherComputer } from "../../bindings";
import type { ComputersStore } from "../../lib/computers";
import { ComputersDrawing } from "../art/Drawings";
import { Modal } from "../chat/Modal";
import { message, StepDots } from "../settings/RemoteParts";
import { Notice } from "../settings/SettingsRow";
import "../settings/settings.css";
import "../settings/remote.css";

const STEPS = ["Its pairing link", "Connected"] as const;

/**
 * Adding another computer: where its pairing link comes from and the field that takes it, then the
 * computer that answered, by name. The link goes once to that computer's own page, which pairs by
 * itself as it does in any browser: nothing of it is kept or shown again here. `again` names a
 * computer that lost its pairing; a new link of the same one takes its old row.
 */
export function AddComputer({
  store,
  again = null,
  onOpen,
  onClose,
}: {
  readonly store: ComputersStore;
  readonly again?: string | null;
  /** Opens the computer that was added. */
  readonly onOpen?: (id: string) => void;
  readonly onClose: () => void;
}) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<OtherComputer | null>(null);
  const field = useId();
  const input = useRef<HTMLInputElement>(null);
  const goes = useRef<HTMLButtonElement>(null);
  // Closed while it is still being added: nothing of it is to stay.
  const waits = useRef(false);
  useEffect(() => {
    if (added) goes.current?.focus();
  }, [added]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !link.trim()) return;
    setBusy(true);
    setError(null);
    waits.current = true;
    try {
      const computer = await store.add(link);
      if (waits.current) setAdded(computer);
    } catch (failure) {
      if (!waits.current) return;
      setError(message(failure));
      requestAnimationFrame(() => input.current?.select());
    } finally {
      waits.current = false;
      setBusy(false);
    }
  };
  const close = () => {
    if (waits.current) {
      waits.current = false;
      void store.api.cancelAdd().catch(() => {});
    }
    onClose();
  };

  // A page from before it could tell this window how it stands asks the person itself.
  const asks = added?.state === "quiet";
  return (
    <Modal
      title={again ? `Pair ${again} again` : "Add a computer"}
      size="md"
      className="g-dialog-stepped"
      onClose={close}
    >
      {added ? (
        <>
          <div className="remote-step">
            <div className="remote-paired">
              <ComputersDrawing />
            </div>
            {asks ? (
              <Notice role="status">
                Open it to finish. Its page asks before it pairs: press Pair this browser there.
              </Notice>
            ) : (
              <Notice tone="done" role="status" icon={<Check size={16} aria-hidden="true" />}>
                Connected to {added.name}. It is in the sidebar, under your projects, and what needs
                you there shows in your notifications here.
              </Notice>
            )}
          </div>
          <div className="g-dialog-actions">
            <StepDots steps={STEPS} at={1} />
            <button
              className={onOpen ? "g-button" : "g-button g-button-primary"}
              type="button"
              onClick={close}
            >
              Done
            </button>
            {onOpen ? (
              <button
                ref={goes}
                className="g-button g-button-primary"
                type="button"
                data-testid="computers-open-added"
                onClick={() => {
                  onClose();
                  onOpen(added.id);
                }}
              >
                Open {asks ? "it" : added.name}
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <form className="remote-form" onSubmit={(event) => void submit(event)}>
          <ol className="g-numbered remote-steps">
            <li>On the other computer, open Ghost and go to Settings, Remote access.</li>
            <li>Press Pair a device, then Copy beside the link.</li>
            <li>Bring the link here, in a message to yourself for example, and paste it.</li>
          </ol>
          <label className="settings-field" htmlFor={field}>
            <span>Pairing link</span>
            <input
              id={field}
              ref={input}
              data-autofocus=""
              data-testid="computers-link"
              className="g-input remote-secret"
              value={link}
              readOnly={busy}
              placeholder="https://onghost.dev/remote#…"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setLink(event.currentTarget.value);
                setError(null);
              }}
            />
          </label>
          {error ? (
            <p className="ui-error" role="alert">
              {error}
            </p>
          ) : (
            <p className="remote-fine" role="status">
              {busy
                ? "Connecting to it. This takes a few seconds."
                : "It opens once, within ten minutes. Ghost hands it to that computer's page and keeps nothing of it."}
            </p>
          )}
          <div className="g-dialog-actions">
            <StepDots steps={STEPS} at={0} />
            <button className="g-button" type="button" onClick={close}>
              Cancel
            </button>
            <button
              className="g-button g-button-primary"
              type="submit"
              data-testid="computers-connect"
              disabled={busy || !link.trim()}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
