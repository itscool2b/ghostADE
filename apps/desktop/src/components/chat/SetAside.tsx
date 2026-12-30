import { useEffect, useRef, useState } from "react";
import type { ChatSummary, Snooze } from "../../bindings";
import { useClock } from "../../lib/hooks";
import { asideText, fieldTime, snoozeChoices, timeOfField } from "../../lib/snooze";
import { Modal } from "./Modal";
import { movePickerFocus } from "./PickerChoices";
import "./set-aside.css";

const MINUTE = 60_000;
const YEAR = 365 * 24 * 60 * MINUTE;

/** Whether this engine has a field for a day and a time, and does not show plain text in its place. */
function picksTimes(): boolean {
  const field = document.createElement("input");
  field.type = "datetime-local";
  return field.type === "datetime-local";
}

/** Sets a chat aside until a time, or until it needs somebody. Answers with why it was refused. */
export type SetAside = (until: number | null) => Promise<string | null>;

/**
 * When a chat that is set aside comes back: a few times by name, which act at one press and say what
 * they come to in the person's own clock, and a time of one's own. Rust refuses what cannot be
 * (lib/snooze.ts, crates/ghost-core/src/session/snooze.rs).
 */
export function SetAsideDialog({
  chat,
  refused = null,
  onSet,
  onClose,
}: {
  readonly chat: ChatSummary;
  /** Why it was just refused elsewhere (a command of the palette), which this opened for. */
  readonly refused?: string | null;
  readonly onSet: SetAside;
  readonly onClose: () => void;
}) {
  // The times stand still while somebody reads them. A refusal reads the clock again.
  const [now, setNow] = useState(() => Date.now());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(refused);
  // A time of one's own, as its field holds it; none until it is asked for.
  const [own, setOwn] = useState<string | null>(null);
  const [picks] = useState(picksTimes);
  const asked = own !== null;
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (asked) field.current?.focus();
  }, [asked]);
  const time = own === null ? null : timeOfField(own);
  const choices = snoozeChoices(now);
  const set = (until: number | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    void onSet(until).then((reason) => {
      setSaving(false);
      if (reason === null) return onClose();
      setNow(Date.now());
      setError(reason);
    });
  };
  return (
    <Modal title="Set aside" onClose={onClose}>
      <div className="set-aside">
        <p>
          {chat.snoozed
            ? `${asideText(chat.snoozed, now)}. What you choose here takes its place.`
            : "It leaves your lists until then, and its agent goes on working."}
        </p>
        <fieldset
          className="set-aside-choices"
          aria-label="When it comes back"
          onKeyDown={movePickerFocus}
        >
          {choices.map((choice, index) => (
            <button
              key={choice.id}
              type="button"
              className="g-menu-item"
              data-autofocus={index === 0 ? "" : undefined}
              data-testid={`set-aside-${choice.id}`}
              disabled={saving}
              onClick={() => set(choice.until)}
            >
              {choice.label}
              <span className="set-aside-when">{choice.when}</span>
            </button>
          ))}
          <button
            type="button"
            className="g-menu-item"
            aria-expanded={asked}
            data-testid="set-aside-own"
            disabled={saving}
            onClick={() =>
              setOwn((current) =>
                current === null
                  ? fieldTime(
                      choices.find((choice) => choice.id === "tomorrow")?.until ??
                        now + 60 * MINUTE,
                    )
                  : null,
              )
            }
          >
            Choose a time…
          </button>
        </fieldset>
        {own !== null ? (
          <form
            // The refusal is Rust's, in its words, and not the browser's.
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (time !== null) set(time);
            }}
          >
            <div className="dialog-inline-field">
              <label className="ui-field">
                {picks ? "Bring it back" : "Bring it back (year-month-day hour:minute)"}
                <input
                  ref={field}
                  type="datetime-local"
                  className="g-input"
                  data-testid="set-aside-time"
                  value={picks ? own : own.replace("T", " ")}
                  min={fieldTime(now + MINUTE)}
                  max={fieldTime(now + YEAR)}
                  onChange={(event) => setOwn(event.currentTarget.value)}
                />
              </label>
              <button
                type="submit"
                className="g-button g-button-primary"
                disabled={saving || time === null}
              >
                Set aside
              </button>
            </div>
          </form>
        ) : null}
        {error !== null ? (
          <p role="alert" className="ui-error">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * Over the message box of a chat that is set aside: until when, and the way back. It is also the
 * undo of what was just chosen.
 */
export function SetAsideNotice({
  snooze,
  error,
  onBack,
}: {
  readonly snooze: Snooze;
  /** Why it could not be brought back just now. */
  readonly error: string | null;
  readonly onBack: () => void;
}) {
  // "tomorrow" is a word of today's.
  const now = useClock(true, MINUTE);
  return (
    <p
      className="conversation-notice"
      role={error === null ? "status" : "alert"}
      data-testid="chat-set-aside"
    >
      {error === null ? `${asideText(snooze, now)}.` : `It could not be brought back. ${error}`}
      <button type="button" className="g-button g-button-ghost g-button-24" onClick={onBack}>
        Bring back
      </button>
    </p>
  );
}
