import type { Capabilities, HoldCause, QueueWait } from "../../bindings";

/** The one thing a person can do about a wait, when there is one. */
export type QueueAction =
  /** Sends the next message now, in the way `QueueWaitView.sends` says. */
  | "send_now"
  /**
   * The held message everything waits behind: Send it now, or Discard (and Send all when more
   * than one is held). A held message never goes on its own.
   */
  | "send_held"
  /** Starts the agent again after a failed start, or starts a stopped one. */
  | "start"
  /** Recreates this chat's missing worktree folder. */
  | "recreate"
  | "setup";

/** What sending a waiting message at once does to the turn that runs (`send_now` in the core). */
export type SendWay =
  /** No turn is in its way, or none that may be stopped for it: it goes next, and nothing stops. */
  | "next"
  /** The agent reads it in the turn that runs, and nothing stops. */
  | "into_turn"
  /** The turn is stopped for it, and with it what the agent runs in the background. */
  | "stops_turn";

export function sendWay(turn: {
  /** A turn runs, and nobody is stopping it. */
  readonly running: boolean;
  /** The agent waits for the person's answer. */
  readonly asks: boolean;
  /** What the agent can do; `null` until its lists arrive. */
  readonly capabilities: Pick<Capabilities, "steer" | "interrupt"> | null | undefined;
}): SendWay {
  if (!turn.running) return "next";
  if (turn.capabilities?.steer) return "into_turn";
  if (turn.asks || turn.capabilities?.interrupt === false) return "next";
  // Not known yet is said as the worse of the two: a button never stops more than it says.
  return "stops_turn";
}

/** The words of a button that sends a message at once: `words`, unless that stops the turn. */
export function sendWords(way: SendWay, words: string): string {
  return way === "stops_turn" ? "Stop and send" : words;
}

/** Flat, so that `steady` sees that it says the same as before while the agent works on. */
export interface QueueWaitView {
  readonly reason: QueueWait["reason"];
  /** Why the next message waits, in plain words. */
  readonly text: string;
  /** More about it, for the head's tooltip. */
  readonly detail: string | null;
  readonly action: QueueAction | null;
  /** The next message may have been read already: sent once more, it could be read twice. */
  readonly again: boolean;
  /** What sending a waiting message at once does to the turn that runs. */
  readonly sends: SendWay;
  /** The same in words, for the tooltip of a button that does it. */
  readonly sendTip: string | null;
  /** The same in the line beside the button. */
  readonly sendLine: string | null;
  /** A failure the person has to clear (drawn red), rather than a wait that passes. */
  readonly failed: boolean;
}

export interface QueueWaitContext {
  /** What sending a waiting message at once does (`sendWay`). */
  readonly sends: SendWay;
  /** The missing folder is this chat's own worktree, which Recreate folder can bring back. */
  readonly canRecreate: boolean;
}

function heldText(after: HoldCause, agent: string): string {
  switch (after) {
    case "restart":
      return "Held after a restart";
    case "stop":
      return `Held after you stopped ${agent}`;
    case "error":
      return "Held after an error";
    case "sign_in":
      return `Held until you sign in to ${agent}`;
    case "workspace_removed":
      return "Held while this project or folder is removed";
    case "usage_limit":
      return `Held at ${agent}'s usage limit`;
    case "bot":
      return "Held by a bot";
    case "unconfirmed":
      return `Held because ${agent} may have read it already`;
  }
}

/** What sending at once does, and above all whether it stops anything: the tooltip, then the line. */
type SendDoes = readonly [tip: string | null, line: string | null];
const NOTHING_TO_SAY: SendDoes = [null, null];

function sendDoes(way: SendWay, agent: string): SendDoes {
  switch (way) {
    case "next":
      return NOTHING_TO_SAY;
    case "into_turn":
      return [
        "Goes into the running turn. Nothing stops.",
        "Sent now, it goes into the running turn. Nothing stops.",
      ];
    case "stops_turn":
      return [
        `Stops the turn and what ${agent} runs in the background, then sends this message`,
        `Stop and send ends the turn and what ${agent} runs in the background.`,
      ];
  }
}

/**
 * Why the queued messages wait, in the words the queue and the composer show, with the one action
 * that helps. `null` when nothing waits (or the session has not said why yet).
 */
export function queueWaitView(
  wait: QueueWait | null | undefined,
  agent: string,
  context: QueueWaitContext,
): QueueWaitView | null {
  if (!wait) return null;
  const { sends } = context;
  const view = (
    text: string,
    action: QueueAction | null = null,
    detail: string | null = null,
    failed = false,
    [sendTip, sendLine]: SendDoes = NOTHING_TO_SAY,
  ): QueueWaitView => ({
    reason: wait.reason,
    text,
    detail,
    action,
    again: wait.reason === "held" && wait.after === "unconfirmed",
    sends,
    sendTip,
    sendLine,
    failed,
  });
  switch (wait.reason) {
    case "setup": {
      const failed = wait.state === "failed" || wait.state === "interrupted";
      return view(
        failed
          ? (wait.detail ?? "Setup failed. Retry setup above.")
          : wait.state === "running"
            ? "Setup is running"
            : "Waiting for setup review",
        failed ? "setup" : null,
        "Your messages stay queued until setup succeeds.",
        failed,
      );
    }
    case "starting":
      return view(
        wait.account ? `Starting ${agent} on ${wait.account}` : `Starting ${agent}`,
        null,
        "Your message goes as soon as it is ready.",
      );
    case "working":
      return view(
        `${agent} is still working`,
        sends === "next" ? null : "send_now",
        "The next message goes when this turn ends.",
        false,
        sendDoes(sends, agent),
      );
    case "finishing_turn":
      return view(
        `Waiting for ${agent} to finish its turn`,
        "send_now",
        `${agent} still reports work after its reply (a hook or a background task). The next message goes on its own within a few seconds, or now with Send now.`,
        false,
        ["Goes at once. Nothing stops.", "Sent now, it goes at once. Nothing stops."],
      );
    case "needs_answer":
      return view(
        wait.question ? `Answer ${agent}'s question first` : "Answer the permission request first",
      );
    case "saving_checkpoint":
      return view("Saving a checkpoint before sending", null, "Your message goes right after.");
    case "stopping":
      return view("Stopping the current turn", null, "The next message goes once it has stopped.");
    case "chat_changing":
      return view("Waiting for a change to this chat to finish");
    case "start_failed":
      return view(`${agent} could not start`, "start", "The error above says why.", true);
    case "sign_in":
      return view(`Sign in to ${agent} first`, null, null, true);
    case "stopped":
      return view(`${agent} is stopped`, "start");
    case "folder_missing":
      return view(
        context.canRecreate ? "This worktree's folder is missing" : "This chat's folder is missing",
        context.canRecreate ? "recreate" : null,
        context.canRecreate
          ? "Recreate folder brings the worktree back on its branch."
          : "Put the folder back to continue.",
        true,
      );
    case "workspace_removed":
      return view(
        "This project or folder was removed",
        null,
        "Restore it from Removed projects and folders to continue.",
        true,
      );
    case "held":
      return view(
        heldText(wait.after, agent),
        "send_held",
        wait.after === "unconfirmed"
          ? `${agent} did not say whether it read this message, so Ghost does not send it twice by itself. Read its answer, then send the message again or discard it.`
          : "A held message waits for you, and every message after it waits behind it. Send it now, or discard it.",
        false,
        sendDoes(sends, agent),
      );
  }
}

/** The composer's placeholder: what Enter does now, in words. */
export function composerPlaceholder(status: string, agent: string): string {
  if (status === "starting") return `Message ${agent}. It goes once ${agent} has started`;
  if (status === "running") return `Queue a message for ${agent}`;
  return `Message ${agent}`;
}
