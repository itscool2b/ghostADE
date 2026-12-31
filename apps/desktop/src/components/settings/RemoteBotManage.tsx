import { useEffect, useState } from "react";
import type { RemoteBot, RemoteBotLog, RemoteStatus } from "../../bindings";
import { calledLink } from "../../lib/botCard";
import { coherent, rightsOf } from "../../lib/botRights";
import type { RemoteApi, RemoteProject } from "../../lib/remote";
import { Modal } from "../chat/Modal";
import { Select } from "../Select";
import { message, StepDots } from "./RemoteParts";
import { RemoteRights, RightRow } from "./RemoteRights";

import { Switch } from "./SettingsRow";

interface DialogProps {
  readonly api: RemoteApi;
  readonly onStatus: (status: RemoteStatus) => void;
  readonly onClose: () => void;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const steps = ["Access", "Limits"];

/** Changes belong to one link, even when the bot was linked more than once. */
export function RemoteBotManage({
  bot,
  api,
  projects,
  onStatus,
  onClose,
}: DialogProps & {
  readonly bot: RemoteBot;
  readonly projects: readonly RemoteProject[];
}) {
  const [rights, setRights] = useState(() => rightsOf(bot));
  const [limit, setLimit] = useState(String(rights.day_limit ?? 0));
  const [limits, setLimits] = useState(false);
  const [log, setLog] = useState<RemoteBotLog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\d{1,3}$/.test(limit);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  const activity = () =>
    run(async () => {
      const older = await api.botLog(bot.id, log?.acts.at(-1)?.id ?? null);
      setLog({ ...older, acts: [...(log?.acts ?? []), ...older.acts] });
    });
  const save = () =>
    run(async () => {
      onStatus(await api.setBotRights(bot.id, coherent({ ...rights, day_limit: Number(limit) })));
      onClose();
    });
  const back = () => {
    setLog(null);
    setLimits(false);
    setError(null);
  };

  return (
    <Modal
      title={log ? `Activity for ${calledLink(bot)}` : calledLink(bot)}
      size="md"
      className="g-dialog-stepped"
      closeDisabled={busy}
      onClose={onClose}
    >
      <div className="remote-step" aria-busy={busy}>
        {log ? (
          log.acts.length === 0 ? (
            <p>This bot hasn’t called Ghost yet.</p>
          ) : (
            <div className="g-card">
              {log.acts.map((act) => (
                <RightRow
                  key={act.id}
                  name={act.what + (act.times && act.times > 1 ? ` × ${act.times}` : "")}
                  line={
                    new Date(act.at).toLocaleString() +
                    (act.ok ? "" : ` · ${act.detail ?? "Failed"}`)
                  }
                />
              ))}
            </div>
          )
        ) : limits ? (
          <>
            <RemoteRights
              rights={rights}
              projects={[]}
              ids={
                bot.client?.proven && !rights.full_access
                  ? ["ship_unasked", "full_access", "forms"]
                  : ["ship_unasked", "full_access"]
              }
              onChange={setRights}
            >
              <RightRow
                name="Agents may ask it"
                line={
                  rights.read_only
                    ? "Needs chat access."
                    : !bot.callback
                      ? "Set up Call back first."
                      : "Five questions a day per chat it follows."
                }
              >
                <Switch
                  label="Agents may ask it"
                  checked={!!rights.ask_assistant && !rights.read_only}
                  disabled={busy || rights.read_only || (!bot.callback && !rights.ask_assistant)}
                  testId="bot-right-ask-assistant"
                  onChange={(on) => setRights({ ...rights, ask_assistant: on })}
                />
              </RightRow>
              <RightRow name="Daily brief" line="Summarize the chats this bot follows.">
                <Select
                  aria-label="Daily brief"
                  data-testid="bot-brief"
                  className="g-button g-button-28"
                  value={String(rights.brief_hour ?? "")}
                  disabled={busy}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setRights({ ...rights, brief_hour: value === "" ? null : Number(value) });
                  }}
                >
                  <option value="">Off</option>
                  {HOURS.map((hour) => (
                    <option key={hour} value={String(hour)}>
                      {new Date(2025, 0, 1, hour).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </option>
                  ))}
                </Select>
              </RightRow>
            </RemoteRights>
            <label className="settings-field">
              Starts per day
              <input
                type="number"
                className="g-input"
                min={0}
                max={999}
                step={1}
                inputMode="numeric"
                aria-invalid={!valid}
                data-testid="bot-day-limit"
                value={limit}
                disabled={busy}
                onChange={(event) => setLimit(event.currentTarget.value)}
              />
            </label>
            <p className="remote-fine">
              {valid
                ? `${bot.started_today ?? 0} starts today. Each new chat or turn counts. Set 0 for no limit.`
                : "Enter a whole number from 0 through 999."}
            </p>
          </>
        ) : (
          <>
            <RemoteRights rights={rights} projects={projects} onChange={setRights} />
            <p className="remote-fine">
              {bot.paused
                ? "This bot is paused. Resume it to allow new requests and send the updates it missed."
                : "Pause to block new requests. Work already in progress keeps going."}
            </p>
          </>
        )}
      </div>
      {error ? (
        <p role="alert" className="ui-error">
          {error}
        </p>
      ) : null}
      <div className="g-dialog-actions">
        {log ? (
          <>
            {log.more ? (
              <button
                type="button"
                className="g-button"
                disabled={busy}
                onClick={() => void activity()}
              >
                Show older
              </button>
            ) : null}
            <button
              type="button"
              className="g-button g-button-primary"
              disabled={busy}
              onClick={back}
            >
              Back
            </button>
          </>
        ) : (
          <>
            <StepDots steps={steps} at={limits ? 1 : 0} />
            {limits ? (
              <>
                <button className="g-button" type="button" disabled={busy} onClick={back}>
                  Back
                </button>
                <button
                  className="g-button g-button-primary"
                  type="button"
                  data-testid="bot-rights-save"
                  disabled={busy || !valid}
                  onClick={() => void save()}
                >
                  Save
                </button>
              </>
            ) : (
              <>
                <button
                  className="g-button"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => onStatus(await api.pauseBots(bot.id, !bot.paused)))
                  }
                >
                  {bot.paused ? "Resume" : "Pause"}
                </button>
                <button
                  type="button"
                  className="g-button"
                  disabled={busy}
                  onClick={() => void activity()}
                >
                  Activity
                </button>
                <button
                  type="button"
                  className="g-button g-button-primary"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setLimits(true);
                  }}
                >
                  Next
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

/** A pause across the workspace also stops bot turns, so show the scope before acting. */
export function PauseBots({
  pause,
  api,
  onStatus,
  onClose,
}: DialogProps & { readonly pause: boolean }) {
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!pause) return;
    let closed = false;
    void api.botsWorking().then(
      (number) => {
        if (!closed) setCount(number);
      },
      (failure) => {
        if (!closed) setError(message(failure));
      },
    );
    return () => {
      closed = true;
    };
  }, [api, pause]);

  async function change() {
    setBusy(true);
    try {
      onStatus(await api.pauseBots(null, pause));
      onClose();
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  }
  return (
    <Modal
      title={pause ? "Pause all bots?" : "Resume all bots?"}
      closeDisabled={busy}
      onClose={onClose}
    >
      <p className="remote-step">
        {pause
          ? "Ghost blocks bot requests, stops their turns and clears their queued messages. Your work keeps going."
          : "Every linked bot can make requests again and gets the updates it missed."}
      </p>
      {pause && count !== null ? (
        <p className="remote-fine">
          {count === 1 ? "One chat has bot work." : `${count} chats have bot work.`}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="ui-error">
          {error}
        </p>
      ) : null}
      <div className="g-dialog-actions">
        <button type="button" className="g-button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="g-button g-button-primary"
          disabled={busy || (pause && count === null && !error)}
          onClick={() => void change()}
        >
          {pause ? "Pause all" : "Resume all"}
        </button>
      </div>
    </Modal>
  );
}
