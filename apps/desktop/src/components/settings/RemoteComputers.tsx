import { Monitor } from "lucide-react";
import { useState } from "react";
import type { OtherComputer } from "../../bindings";
import { advice, type ComputersStore, type ComputersView, standing } from "../../lib/computers";
import { ComputersDrawing } from "../art/Drawings";
import { AddComputer } from "../computers/AddComputer";
import { OpenRow } from "./RemotePanel";
import { message } from "./RemoteParts";
import { Empty, Notice, State } from "./SettingsRow";

/** A computer needs pairing again: that is the first thing to do about it. */
const UNPAIRED: ReadonlySet<OtherComputer["state"]> = new Set(["removed", "unpaired", "elsewhere"]);

/**
 * Remote access's Computers tab (docs/remote-sessions.md, "From another computer"): the Ghost on the
 * person's other computers, used from this window. A row says whether the computer is there or when
 * it last was; opened, what to do when it is not, and Open and Remove by name. Removing one tells it
 * to forget this computer; where it could not be told, the list says so.
 */
export function RemoteComputers({
  store,
  view,
  listedAs,
  now,
  opened,
  onToggle,
  adding,
  onAdding,
  onOpen,
}: {
  readonly store: ComputersStore;
  readonly view: ComputersView;
  /** What the other computers call this one, in their own list of devices. */
  readonly listedAs: string | null;
  readonly now: number;
  /** The rows that are open, by id. */
  readonly opened: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  /** The dialog, for a new computer or for one that lost its pairing. */
  readonly adding: { readonly again: string | null } | null;
  readonly onAdding: (adding: { readonly again: string | null } | null) => void;
  readonly onOpen?: (id: string) => void;
}) {
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  /** Taken off the list here, and not told. */
  const [untold, setUntold] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const computers = view.computers ?? [];

  const remove = async ({ id, name }: OtherComputer) => {
    setError(null);
    setUntold(null);
    setRemoving((current) => new Set([...current, id]));
    try {
      if (!(await store.remove(id))) setUntold(name);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setRemoving((current) => new Set([...current].filter((other) => other !== id)));
    }
  };

  return (
    <div
      role="tabpanel"
      id="remote-panel-computers"
      aria-labelledby="remote-tab-computers"
      data-setting="Computers"
    >
      <p className="settings-lead">
        Use the Ghost on your other computers from this one. Each opens in the place of a chat, from
        the sidebar.
      </p>
      {view.unavailable ? <Notice tone="warning">{view.unavailable}</Notice> : null}
      {(error ?? view.failed) ? (
        <Notice tone="danger" role="alert">
          {error ?? view.failed}
        </Notice>
      ) : null}
      {computers.length ? (
        <div className="g-card settings-group">
          {computers.map((computer) => {
            const { id, name } = computer;
            const stands = standing(computer, now);
            const help = advice(computer);
            const leaving = removing.has(id);
            return (
              <OpenRow
                key={id}
                id={`computer:${id}`}
                name={name}
                mark={<Monitor size={18} />}
                state={<State tone={stands.tone}>{stands.words}</State>}
                open={opened.has(id)}
                onToggle={() => onToggle(id)}
              >
                <dl className="g-facts">
                  {help ? (
                    <>
                      <dt>What to do</dt>
                      <dd>{help}</dd>
                    </>
                  ) : null}
                  <dt>Its session</dt>
                  <dd>
                    Encrypted end to end: the relay cannot read it. Its chats and files stay there.
                  </dd>
                  <dt>There</dt>
                  <dd>
                    This computer is on its list of devices
                    {listedAs ? `, as ${listedAs}` : ""}. Removing it on either side ends it.
                  </dd>
                </dl>
                <div className="g-actions">
                  {UNPAIRED.has(computer.state) ? (
                    <button
                      className="g-button g-button-outline g-button-28"
                      type="button"
                      aria-label={`Pair ${name} again`}
                      disabled={leaving || view.unavailable !== null}
                      onClick={() => onAdding({ again: name })}
                    >
                      Pair again
                    </button>
                  ) : onOpen ? (
                    <button
                      className="g-button g-button-outline g-button-28"
                      type="button"
                      aria-label={`Open ${name}`}
                      disabled={leaving || view.unavailable !== null}
                      onClick={() => onOpen(id)}
                    >
                      Open
                    </button>
                  ) : null}
                  <button
                    className="g-button g-button-ghost g-button-28 remote-remove"
                    type="button"
                    aria-label={leaving ? `Removing ${name}` : `Remove ${name}`}
                    disabled={leaving}
                    onClick={() => void remove(computer)}
                  >
                    {leaving ? "Removing…" : "Remove"}
                  </button>
                </div>
              </OpenRow>
            );
          })}
        </div>
      ) : (
        <Empty title="No other computers yet" art={<ComputersDrawing />}>
          Add the one that runs the long jobs, and work on it from here.
        </Empty>
      )}
      {untold ? (
        <Notice tone="warning" role="status" testId="computers-untold">
          {untold} is gone from here. It could not be reached, so it still lists this computer.
          Remove it there too, in Settings, Remote access.
        </Notice>
      ) : null}
      {adding ? (
        <AddComputer
          store={store}
          again={adding.again}
          onOpen={onOpen}
          onClose={() => onAdding(null)}
        />
      ) : null}
    </div>
  );
}
