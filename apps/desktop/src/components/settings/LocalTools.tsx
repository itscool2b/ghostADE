import { useEffect, useState } from "react";
import { commands, type Fullness, type TerminalLink, type Weight } from "../../bindings";
import { formatBytes } from "../../lib/dataCleanup";
import { errorMessage } from "../../lib/errors";
import { inTauri, settle } from "../../lib/ipc";
import { Modal } from "../chat/Modal";
import { Card, Notice, Row, Section, Switch } from "./SettingsRow";

export function CommandSettings() {
  const [link, show] = useState<TerminalLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    void settle(commands.terminalLink()).then(
      (data) => {
        if (live) show(data);
      },
      (err) => {
        if (live) fail(errorMessage(err));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  async function change(kind: "terminal" | "agents", on: boolean) {
    if (busy) return;
    setBusy(true);
    fail("");
    try {
      show(
        await settle(
          kind === "agents" ? commands.terminalAgents(on) : commands.setTerminalLink(on),
        ),
      );
    } catch (err) {
      fail(errorMessage(err));
      void settle(commands.terminalLink()).then(show, () => {});
    } finally {
      setBusy(false);
    }
  }
  const on = link?.enabled === true;
  return (
    <Section title="Command line">
      <Card>
        <Row
          title="Use ghost in a terminal"
          detail={
            link?.paused
              ? "Paused. Turn off and back on to renew the link."
              : link?.isolated
                ? "Programs can control chats in this profile. This copy leaves your search path alone."
                : inTauri() && navigator.platform.startsWith("Win")
                  ? "Programs can control chats in this profile. Adds Ghost’s bin folder to your user Path. Open a new terminal after switching on."
                  : "Programs can control chats in this profile. On Mac and AppImage, adds a link in ~/.local/bin."
          }
        >
          <Switch
            label="Use ghost in a terminal"
            disabled={!link || busy}
            checked={on}
            testId="terminal-command"
            onChange={(next) => void change("terminal", next)}
          />
        </Row>
        {on ? (
          <Row
            title="Agents in a chat may use it"
            detail="Agents can work in other chats. Only you can approve their requests."
          >
            <Switch
              label="Agents in a chat may use it"
              disabled={busy}
              checked={link?.agents === true}
              onChange={(next) => void change("agents", next)}
            />
          </Row>
        ) : null}
        {on ? (
          <Row
            title="Command location"
            detail={link?.executable ?? "The command is missing from this installation."}
          >
            {link?.executable ? (
              <button
                type="button"
                className="g-button g-button-outline g-button-28"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(link.executable ?? "")
                    .catch((err) => fail(errorMessage(err)));
                }}
              >
                Copy path
              </button>
            ) : null}
          </Row>
        ) : null}
        {on && link?.path_hint ? (
          <Row title="Add the command to your shell" detail={link.path_hint}>
            <button
              type="button"
              className="g-button g-button-outline g-button-28"
              onClick={() =>
                void navigator.clipboard
                  .writeText(link.path_hint ?? "")
                  .catch((err) => fail(errorMessage(err)))
              }
            >
              Copy line
            </button>
          </Row>
        ) : null}
        {link?.found && link.found !== link.executable ? (
          <Row title="Another command comes first" detail={link.found} />
        ) : null}
      </Card>
      {error ? <Notice tone="warning">{error}</Notice> : null}
    </Section>
  );
}

export function DiskSettings() {
  const [full, setFull] = useState<Fullness | null>(null);
  const [weight, setWeight] = useState<Weight | null>(null);
  const [review, setReview] = useState<"logs" | "database" | null>(null);
  const [working, setWorking] = useState(false);
  const [measuring, measure] = useState(false);
  const [status, say] = useState("");
  const [error, fail] = useState("");
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    void settle(commands.chatsFullness()).then(
      (result) => {
        if (live) setFull(result);
      },
      (err) => {
        if (live) fail(errorMessage(err));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  async function weigh() {
    measure(true);
    fail("");
    try {
      setWeight(await settle(commands.weighChats()));
    } catch (err) {
      fail(errorMessage(err));
    } finally {
      measure(false);
    }
  }
  async function apply() {
    if (!review || working) return;
    setWorking(true);
    say("");
    fail("");
    try {
      if (review === "logs") {
        const cleared = await settle(commands.clearLogs());
        say(`Cleared ${formatBytes(cleared.bytes)} of logs.`);
      } else {
        const result = await settle(commands.shrinkChats());
        say(`Freed ${formatBytes(Math.max(0, result.before - result.after))}.`);
        setFull(await settle(commands.chatsFullness()));
      }
    } catch (err) {
      fail(errorMessage(err));
    } finally {
      setWorking(false);
      setReview(null);
    }
  }
  const database = review === "database";
  return (
    <Section title="Disk space">
      <Card>
        <Row
          title="Chat storage"
          detail={
            weight
              ? formatBytes(weight.written) +
                " of messages and " +
                formatBytes(weight.tools) +
                " of tool output."
              : "Measure this profile’s messages and tool output."
          }
        >
          <button
            type="button"
            className="g-button g-button-outline g-button-28"
            disabled={measuring || working}
            onClick={() => void weigh()}
          >
            {measuring ? "Measuring…" : "Measure"}
          </button>
        </Row>
        <Row
          title="Space from deleted chats"
          detail={
            full
              ? `${formatBytes(full.empty)} unused in a ${formatBytes(full.bytes)} database.`
              : "Ghost can return unused space to this computer."
          }
        >
          <button
            type="button"
            className="g-button g-button-outline g-button-28"
            disabled={!full?.worth || working}
            onClick={() => setReview("database")}
          >
            Make room
          </button>
        </Row>
        <Row title="Agent logs" detail="Clear old logs without changing any conversations.">
          <button
            type="button"
            className="g-button g-button-outline g-button-28"
            disabled={working}
            onClick={() => setReview("logs")}
          >
            Clear logs
          </button>
        </Row>
      </Card>
      {error ? (
        <Notice tone="warning">{error}</Notice>
      ) : status ? (
        <Notice tone="done">{status}</Notice>
      ) : null}
      {review ? (
        <Modal
          title={database ? "Make room on this computer?" : "Clear agent logs?"}
          onClose={() => {
            if (!working) setReview(null);
          }}
        >
          <p>
            {database && full
              ? "Ghost needs " +
                formatBytes(full.needed) +
                " of temporary space for about " +
                full.seconds +
                " seconds. Your remaining chats stay intact."
              : "Ghost will permanently delete old diagnostic logs. Agents at work keep their current logs."}
          </p>
          <div className="g-dialog-actions">
            {working && database ? (
              <button
                className="g-button"
                type="button"
                onClick={() =>
                  void commands.stopShrinking().catch((err) => fail(errorMessage(err)))
                }
              >
                Stop
              </button>
            ) : (
              <button
                className="g-button"
                type="button"
                disabled={working}
                onClick={() => setReview(null)}
              >
                Cancel
              </button>
            )}
            <button
              className="g-button g-button-primary"
              type="button"
              disabled={working}
              onClick={() => void apply()}
            >
              {working ? "Working…" : database ? "Make room" : "Clear logs"}
            </button>
          </div>
        </Modal>
      ) : null}
    </Section>
  );
}
