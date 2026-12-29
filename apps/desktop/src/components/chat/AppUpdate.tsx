import { ArrowDownToLine } from "lucide-react";
import { useState } from "react";
import type { UpdateStatus } from "../../bindings";
import {
  RESTARTS_ONCE,
  shownPhase,
  type UpdatesApi,
  updateBusy,
  updateOffered,
  useAppUpdate,
  useStops,
} from "../../lib/updates";
import { Paragraphs } from "../Paragraphs";
import { Popover } from "./Popover";

const MB = 1_048_576;

/**
 * A newer Ghost, offered at the foot of the sidebar (owner, 18 November 2026: "an update button
 * pops up for every merge, and if u click it updates"). Nothing shows while the app is current.
 * When Rust's own check has found a newer version, an Update pill appears beside the bell; it
 * opens the version, what changed and one button, Update and restart, which downloads the
 * package, checks its signature and installs it. The button reads the release feed again first,
 * so it installs the newest version there is, even one released after the pill appeared (the
 * heading then names that one). The panel says first what the restart ends, by name, and follows
 * the download, what Ghost waits for before it restarts, and the installation as they run.
 */
export function AppUpdate({ api }: { readonly api: UpdatesApi }) {
  const { status, error, busy, update, restart } = useAppUpdate(api);
  const [open, setOpen] = useState(false);
  const offered = updateOffered(status);
  const phase = status ? shownPhase(status) : "idle";
  /** The button is still to be pressed, or what it asked for has stopped nothing yet. */
  const ahead = !["waiting_for_idle", "installing", "restart_required"].includes(phase);
  const { stops, read } = useStops(api, offered && ahead, open);
  if (!status || !offered) return null;
  const running = busy || updateBusy(phase);
  const word = WORD[phase] ?? "Update";
  const version = status.version ? `Ghost ${status.version}` : "A newer Ghost";
  return (
    <Popover
      className="app-update"
      label="Update Ghost"
      triggerLabel={`${word}: ${version} is available`}
      tip="Update Ghost"
      onOpenChange={setOpen}
      trigger={
        <span
          className="app-update-pill"
          data-testid="app-update"
          data-phase={phase}
          onPointerEnter={() => {
            // Whoever comes to press it finds the words as they are now.
            if (ahead) void read();
          }}
        >
          <ArrowDownToLine size={14} aria-hidden="true" />
          <span className="app-update-word">{word}</span>
        </span>
      }
    >
      <div className="app-update-head">
        <h2 className="app-update-title">{version}</h2>
        <p className="app-update-meta">
          You have {status.current_version || "an older version"}
          {status.channel === "staging" ? " · staging" : ""}
        </p>
      </div>
      {status.notes ? <p className="app-update-notes">{status.notes}</p> : null}
      {phase === "downloading" ? (
        <div className="app-update-progress">
          <progress
            aria-label="Update download"
            value={status.total_bytes ? status.downloaded_bytes : undefined}
            max={status.total_bytes ?? undefined}
          />
          <span>
            {(status.downloaded_bytes / MB).toFixed(1)} MB
            {status.total_bytes ? ` of ${(status.total_bytes / MB).toFixed(1)} MB` : ""}
          </span>
        </div>
      ) : null}
      {phase === "installing" ? (
        <p className="app-update-note" role="status">
          Installing. Ghost restarts by itself.
        </p>
      ) : null}
      {/* A failure comes as the status's message and as the error: it is said once, as the alert. */}
      {status.message && status.message !== error ? (
        <div className="app-update-said" role="status">
          <Paragraphs text={status.message} className="app-update-note" />
        </div>
      ) : null}
      {error ? (
        <p className="app-update-note ui-error" role="alert">
          {error}
        </p>
      ) : null}
      {ahead ? (
        <div className="app-update-said" data-testid="app-update-stops">
          <Paragraphs text={stops ?? RESTARTS_ONCE} className="app-update-note" />
        </div>
      ) : null}
      {phase === "installing" ? null : (
        <button
          type="button"
          className="g-button g-button-primary g-button-28 app-update-action"
          data-testid="app-update-start"
          disabled={running}
          onClick={() => void (phase === "restart_required" ? restart() : update())}
        >
          {BUTTON[phase] ?? "Update and restart"}
        </button>
      )}
    </Popover>
  );
}

/** The pill's word, while it is not "Update". */
const WORD: Partial<Record<UpdateStatus["phase"], string>> = {
  downloading: "Downloading",
  waiting_for_idle: "Waiting",
  installing: "Installing",
  restart_required: "Restart",
};

/** The button's words, while they are not "Update and restart". */
const BUTTON: Partial<Record<UpdateStatus["phase"], string>> = {
  checking: "Checking…",
  downloading: "Downloading…",
  ready: "Install and restart",
  waiting_for_idle: "Waiting…",
  restart_required: "Restart Ghost",
  failed: "Try again",
};
