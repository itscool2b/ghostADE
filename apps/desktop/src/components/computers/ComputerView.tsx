import { ArrowLeft, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ComputerState, OtherComputer } from "../../bindings";
import { type ComputersStore, halted, type Remedy, showsPage, standing } from "../../lib/computers";
import { errorMessage } from "../../lib/errors";
import { useLasting } from "../../lib/hooks";
import { isDone, markDone } from "../../lib/once";
import { AddComputer } from "./AddComputer";
import type { PageRequest } from "./useOpenComputer";
import { usePagePlace } from "./usePagePlace";
import "./computers.css";

/** While its page is up a computer that is ready says nothing here; one of these says how it is. */
const SAID: ReadonlySet<ComputerState> = new Set(["connecting", "away", "signed_out", "paused"]);

/** The time now, for as long as something says how long ago a thing was. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

/**
 * Another computer in the place of a chat (docs/remote-sessions.md, "From another computer"): its
 * name and how it stands in the band of a chat's header, with the way back, and under it that
 * computer's own remote page, which Rust lays over the pane (usePagePlace.ts). It asks for that page
 * itself, as it opens and whenever the page was put to sleep meanwhile. Where the page cannot be,
 * the pane says why and what helps.
 */
export function ComputerView({
  store,
  computer,
  request,
  unavailable,
  onBack,
  onManage,
}: {
  readonly store: ComputersStore;
  readonly computer: OtherComputer;
  /** What its page is to show, as it was opened: a chat there, or whatever it showed last. */
  readonly request: PageRequest;
  /** Why this system cannot show a computer's page, when it cannot. */
  readonly unavailable: string | null;
  /** Back to what was here before. */
  readonly onBack: () => void;
  /** Goes to the computers in Settings. */
  readonly onManage?: () => void;
}) {
  const { id, name, state } = computer;
  const area = useRef<HTMLDivElement>(null);
  const shows = showsPage(computer);
  const { picture, onFocus } = usePagePlace({ api: store.api, id, area, shows });
  const now = useNow(state === "away");
  const [pairing, setPairing] = useState(false);
  const [busy, setBusy] = useState<Remedy | null>(null);
  const [error, setError] = useState<string | null>(null);
  // It is there after all: why it was not is past.
  useEffect(() => {
    if (shows) setError(null);
  }, [shows]);

  const asleep = state === "asleep";
  useEffect(() => {
    const asked = !isDone(request);
    markDone(request);
    if (unavailable || !(asked || asleep)) return;
    store.api
      .show(id, asked ? request.chat : null, false)
      .catch((failure) => setError(errorMessage(failure)));
  }, [store, id, request, asleep, unavailable]);

  const known = halted(computer);
  const trouble: ReturnType<typeof halted> = unavailable
    ? { title: "Other computers cannot be shown here", help: unavailable, remedies: [] }
    : (known ??
      (error
        ? {
            title: `${name} could not be opened`,
            help: error,
            remedies: [{ label: "Try again", does: "again" }],
          }
        : null));
  const slow = useLasting(!shows && !trouble);

  const does = async (remedy: Remedy) => {
    if (remedy === "pair") {
      setPairing(true);
      return;
    }
    setBusy(remedy);
    setError(null);
    try {
      if (remedy === "again") await store.api.show(id, null, true);
      else await store.remove(id);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="computer-view" data-testid="computer-view" data-state={state}>
      <header className="chat-header computer-header">
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          aria-label="Back to chats"
          title="Back to chats"
          data-testid="computer-back"
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <div className="chat-header-who">
          <span className="chat-header-title" title={name}>
            {name}
          </span>
          <span className="computer-standing" role="status">
            {SAID.has(state) ? (
              <span className={state === "connecting" ? "chat-status g-slow" : "chat-status"}>
                {standing(computer, now).words}
              </span>
            ) : null}
          </span>
        </div>
        {onManage ? (
          <div className="chat-header-controls">
            <button
              type="button"
              className="g-button g-button-ghost g-button-icon g-button-28"
              aria-label="Manage computers"
              title="Manage computers"
              data-testid="computer-manage"
              onClick={onManage}
            >
              <Settings2 size={16} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </header>
      {shows ? (
        // The page is a window of the system's own over this place. The keyboard goes to it from
        // here: the focus this place holds is the page's.
        // biome-ignore lint/a11y/useSemanticElements: no element is a page of another process.
        <div
          ref={area}
          className="computer-page"
          role="group"
          aria-label={`Ghost on ${name}`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it hands the keyboard to the page.
          tabIndex={0}
          data-testid="computer-page"
          onFocus={onFocus}
        >
          {picture ? <img src={picture} alt="" draggable={false} /> : null}
        </div>
      ) : (
        <div className="computer-page">
          {trouble ? (
            <div className="ui-pane-message" role="status" data-testid="computer-halted">
              <h2>{trouble.title}</h2>
              <p>{trouble.help}</p>
              <div className="g-actions">
                {trouble.remedies.map(({ label, does: remedy }, index) => (
                  <button
                    key={remedy}
                    type="button"
                    className={`g-button g-button-28 ${index === 0 ? "g-button-primary" : "g-button-ghost"}`}
                    disabled={busy !== null}
                    onClick={() => void does(remedy)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {error && known ? (
                <p className="ui-error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          ) : slow ? (
            <div className="ui-pane-message" role="status" data-testid="computer-opening">
              <span className="g-progress" aria-hidden="true" />
              <p>Opening {name}…</p>
            </div>
          ) : null}
        </div>
      )}
      {pairing ? (
        <AddComputer store={store} again={name} onClose={() => setPairing(false)} />
      ) : null}
    </div>
  );
}
