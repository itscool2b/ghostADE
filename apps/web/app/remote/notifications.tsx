import { type ReactNode, useId, useState } from "react";
import { useHome, usePush } from "./around";
import type { State } from "./client";
import type { HomeState } from "./home";
import { HomeSteps } from "./install";
import type { Prefs } from "./kept";
import { Notice } from "./notice";
import { Sheet } from "./sheet";

/** What a person can hear of, in the iPhone app's words (`Prefs` in kept.ts). */
const KINDS: readonly (readonly [keyof Omit<Prefs, "scope">, string, string?])[] = [
  ["asking", "Needs you"],
  ["finished", "Finished"],
  ["failed", "Failed"],
  ["tasks", "Tasks", "Reviews, pull requests and queued work"],
];

/** Where a person undoes a no. Only they can: a page may not ask again. */
function howToAllow({ installed, device }: HomeState): string {
  if (!installed)
    return "Your browser blocks this page’s notifications. Allow them behind the icon beside the address, or in the browser’s settings. A private window allows none.";
  return `This device blocks Ghost’s notifications. Allow them in its settings, under ${device === "apple" ? "Notifications" : "Apps"}, Ghost.`;
}

/** Where the question is that a person has not answered yet. A browser may hide it. */
const whereAsked = ({ installed }: HomeState): string =>
  installed
    ? "This device is asking you now. Allow notifications there."
    : "Your browser is asking you now. Its question may be behind an icon beside the address.";

/** The menu's row: what stands, and the way to change it. Nothing where nothing is offered. */
export function NotificationsRow({ state }: { readonly state: State }) {
  const [{ offer, on, blocked }] = usePush();
  const [open, setOpen] = useState(false);
  if (!offer) return null;
  return (
    <>
      <button
        type="button"
        className="g-button remote-button remote-host remote-quiet"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Notifications
        <span className="remote-host-end">{blocked ? "Blocked" : on ? "On" : "Off"}</span>
      </button>
      {open ? <Notifications state={state} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Notifications of the computer the page is with: on or off, what of, and one to try. */
export function Notifications({
  state,
  onClose,
}: {
  readonly state: State;
  readonly onClose: () => void;
}) {
  const [{ offer, on, blocked, prefs, busy, waiting, error }, push] = usePush();
  const [home] = useHome();
  const [said, setSaid] = useState("");
  const ids = useId();
  const computer = state.host?.name || "your computer";
  const away = state.phase.name !== "ready";
  const locked = busy || away;
  return (
    <Sheet onClose={onClose}>
      {(titleId, leave) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            leave();
          }}
        >
          <h2 id={titleId}>Notifications</h2>
          <p className="remote-hint">
            Know when an agent needs you, finishes or fails. What a notification says is sealed for
            this browser: nobody on the way can read it.
          </p>
          {offer === "home" ? (
            <HomeSteps />
          ) : (
            <>
              <div className="g-card remote-switches">
                <SwitchRow
                  name={`Notifications from ${computer}`}
                  on={on}
                  disabled={locked || blocked}
                  onChange={(next) => {
                    setSaid("");
                    void (next ? push.turnOn() : push.turnOff());
                  }}
                />
              </div>
              {blocked ? <Notice tone="warning">{howToAllow(home)}</Notice> : null}
              {waiting ? (
                <p className="remote-hint" role="status">
                  {whereAsked(home)}
                </p>
              ) : null}
              {on ? (
                <div className="g-card remote-switches">
                  {KINDS.map(([kind, name, line]) => (
                    <SwitchRow
                      key={kind}
                      name={name}
                      line={line}
                      on={prefs[kind]}
                      disabled={away}
                      onChange={(next) => void push.choose({ [kind]: next })}
                    />
                  ))}
                  <div className="g-card-row remote-picker-row">
                    <label htmlFor={`${ids}-scope`}>Chats</label>
                    <select
                      id={`${ids}-scope`}
                      className="g-select"
                      value={prefs.scope}
                      disabled={away}
                      onChange={(event) =>
                        void push.choose({ scope: event.currentTarget.value as Prefs["scope"] })
                      }
                    >
                      <option value="all">Every chat</option>
                      <option value="mine">Chats from this browser</option>
                    </select>
                  </div>
                </div>
              ) : null}
              {on && prefs.scope === "mine" ? (
                <p className="remote-hint">
                  Those you started, sent to or answered here, and every task.
                </p>
              ) : null}
            </>
          )}
          {error ? (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          ) : null}
          {offer === "here" && (on || away) ? (
            <div className="remote-try">
              {on ? (
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-44"
                  disabled={locked}
                  onClick={() => {
                    setSaid("");
                    void push
                      .test()
                      .then((sent) => sent && setSaid("Sent. It arrives in a few seconds."));
                  }}
                >
                  Send a test notification
                </button>
              ) : null}
              <p className="remote-hint" role="status">
                {away ? `Waiting for ${computer}.` : said}
              </p>
            </div>
          ) : null}
          <div className="remote-dialog-actions">
            <button type="submit" className="g-button g-button-primary remote-button">
              Done
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

/** A row whose whole width is its switch. */
function SwitchRow({
  name,
  line,
  on,
  disabled,
  onChange,
}: {
  readonly name: string;
  readonly line?: string;
  readonly on: boolean;
  readonly disabled: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  return (
    <label className="g-card-row">
      <span>
        <span className="g-card-name">{name}</span>
        {line ? <span className="g-card-line">{line}</span> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-checked={on}
        className="g-switch"
        checked={on}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}

/**
 * The one question, over the message box once a person has written to an agent from here, and what
 * came of it.
 */
export function NotificationsQuestion({ state }: { readonly state: State }) {
  const [{ asking, on, blocked, busy, waiting, error }, push] = usePush();
  const [home] = useHome();
  const [choosing, setChoosing] = useState(false);
  const id = useId();
  if (!asking) return null;
  const close = () => void push.close();
  const [title, words, act]: [string, string, ReactNode] = blocked
    ? ["Notifications stay off.", howToAllow(home), null]
    : on
      ? [
          "Notifications are on.",
          `Choose what ${state.host?.name || "your computer"} tells you here, or later in its menu.`,
          <button
            key="choose"
            type="button"
            className="g-button remote-button remote-quiet"
            aria-haspopup="dialog"
            onClick={() => setChoosing(true)}
          >
            Choose
          </button>,
        ]
      : [
          "Know when an agent needs you?",
          waiting
            ? whereAsked(home)
            : error ||
              "Get a notification here when it asks for something, finishes or fails, also while this page is closed.",
          <button
            key="on"
            type="button"
            className="g-button remote-button remote-quiet"
            disabled={busy || state.phase.name !== "ready"}
            onClick={() => void push.turnOn()}
          >
            {busy ? "Turning on" : "Turn on notifications"}
          </button>,
        ];
  return (
    <section className="remote-offer remote-question" aria-labelledby={id}>
      <div role="status">
        <strong id={id}>{title}</strong>
        <p>{words}</p>
      </div>
      <div className="remote-card-actions">
        {act}
        <button
          type="button"
          className={`g-button remote-button ${blocked ? "remote-quiet" : "g-button-ghost"}`}
          onClick={close}
        >
          {on || blocked ? "Done" : "Not now"}
        </button>
      </div>
      {choosing ? <Notifications state={state} onClose={() => setChoosing(false)} /> : null}
    </section>
  );
}
