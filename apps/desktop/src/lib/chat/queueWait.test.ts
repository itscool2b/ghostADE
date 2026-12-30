import { describe, expect, it } from "vitest";
import type { QueueWait } from "../../bindings";
import {
  composerPlaceholder,
  type QueueWaitContext,
  queueWaitView,
  type SendWay,
  sendWay,
  sendWords,
} from "./queueWait";

/** An agent that reads a message in its running turn, as Claude Code does. */
const CAN: QueueWaitContext = { sends: "into_turn", canRecreate: false };

function said(wait: QueueWait, context = CAN) {
  const view = queueWaitView(wait, "Claude Code", context);
  return view && { text: view.text, action: view.action, failed: view.failed };
}

describe("why queued messages wait, in words", () => {
  it("explains setup admission and gives a concrete retry after failure", () => {
    expect(said({ reason: "setup", state: "running", detail: null })).toEqual({
      text: "Setup is running",
      action: null,
      failed: false,
    });
    expect(said({ reason: "setup", state: "failed", detail: "Setup exited with code 2." })).toEqual(
      { text: "Setup exited with code 2.", action: "setup", failed: true },
    );
    expect(said({ reason: "setup", state: "interrupted", detail: null })?.action).toBe("setup");
  });
  it("names every reason plainly with the one action that helps", () => {
    expect(said({ reason: "starting" })).toEqual({
      text: "Starting Claude Code",
      action: null,
      failed: false,
    });
    // A continue on another account names it while the agent starts on it.
    expect(said({ reason: "starting", account: "Work" })?.text).toBe(
      "Starting Claude Code on Work",
    );
    expect(said({ reason: "working" })).toEqual({
      text: "Claude Code is still working",
      action: "send_now",
      failed: false,
    });
    expect(said({ reason: "finishing_turn", since: 1, sends_at: 15_001 })).toEqual({
      text: "Waiting for Claude Code to finish its turn",
      action: "send_now",
      failed: false,
    });
    expect(said({ reason: "needs_answer", question: false })?.text).toBe(
      "Answer the permission request first",
    );
    expect(said({ reason: "needs_answer", question: true })?.text).toBe(
      "Answer Claude Code's question first",
    );
    expect(said({ reason: "saving_checkpoint" })?.text).toBe("Saving a checkpoint before sending");
    expect(said({ reason: "stopping" })?.text).toBe("Stopping the current turn");
    expect(said({ reason: "chat_changing" })?.text).toBe(
      "Waiting for a change to this chat to finish",
    );
    expect(said({ reason: "start_failed" })).toEqual({
      text: "Claude Code could not start",
      action: "start",
      failed: true,
    });
    expect(said({ reason: "sign_in" })).toEqual({
      text: "Sign in to Claude Code first",
      action: null,
      failed: true,
    });
    expect(said({ reason: "stopped" })).toEqual({
      text: "Claude Code is stopped",
      action: "start",
      failed: false,
    });
    expect(said({ reason: "workspace_removed" })?.text).toBe("This project or folder was removed");
  });

  it("says what held the messages, and offers to send them", () => {
    const held = (after: Extract<QueueWait, { reason: "held" }>["after"]) =>
      said({ reason: "held", after });
    expect(held("restart")).toEqual({
      text: "Held after a restart",
      action: "send_held",
      failed: false,
    });
    expect(held("stop")?.text).toBe("Held after you stopped Claude Code");
    expect(held("error")?.text).toBe("Held after an error");
    expect(held("sign_in")?.text).toBe("Held until you sign in to Claude Code");
    expect(held("workspace_removed")?.text).toBe("Held while this project or folder is removed");
    expect(held("usage_limit")).toEqual({
      text: "Held at Claude Code's usage limit",
      action: "send_held",
      failed: false,
    });
  });

  it("says why a message the agent may have read is not sent again by itself", () => {
    const view = queueWaitView({ reason: "held", after: "unconfirmed" }, "Claude Code", CAN);
    expect(view?.text).toBe("Held because Claude Code may have read it already");
    expect(view?.action).toBe("send_held");
    expect(view?.detail).toContain("Ghost does not send it twice by itself");
    // What another cause says about held messages would be wrong here.
    const other = queueWaitView({ reason: "held", after: "stop" }, "Claude Code", CAN);
    expect(other?.detail).not.toBe(view?.detail);
    // Sent once more it could be read twice, so the button says that it sends it again.
    expect([view?.again, other?.again]).toEqual([true, false]);
  });

  it("offers Send now only where it does something, Recreate only for its own worktree", () => {
    expect(said({ reason: "working" }, { sends: "next", canRecreate: false })?.action).toBe(null);
    expect(said({ reason: "folder_missing" })).toEqual({
      text: "This chat's folder is missing",
      action: null,
      failed: true,
    });
    expect(said({ reason: "folder_missing" }, { ...CAN, canRecreate: true })).toEqual({
      text: "This worktree's folder is missing",
      action: "recreate",
      failed: true,
    });
    expect(queueWaitView(null, "Claude Code", CAN)).toBeNull();
    expect(queueWaitView(undefined, "Claude Code", CAN)).toBeNull();
  });

  it("never uses an em dash", () => {
    const reasons: QueueWait[] = [
      { reason: "starting" },
      { reason: "working" },
      { reason: "finishing_turn", since: null, sends_at: null },
      { reason: "needs_answer", question: true },
      { reason: "saving_checkpoint" },
      { reason: "stopping" },
      { reason: "chat_changing" },
      { reason: "start_failed" },
      { reason: "sign_in" },
      { reason: "stopped" },
      { reason: "folder_missing" },
      { reason: "workspace_removed" },
      { reason: "held", after: "stop" },
      { reason: "held", after: "unconfirmed" },
    ];
    const emDash = String.fromCharCode(0x2014);
    for (const wait of reasons)
      for (const sends of ["next", "into_turn", "stops_turn"] as const) {
        const view = queueWaitView(wait, "Grok Build", { sends, canRecreate: false });
        const words = [view?.text, view?.detail, view?.sendTip, view?.sendLine].join(" ");
        expect(words.includes(emDash)).toBe(false);
      }
  });

  it("stays the same to look at while the agent works on, so the queue is not drawn again", () => {
    // `steady` compares one level deep: a view with an object in it would never be the same.
    const view = queueWaitView({ reason: "working" }, "Claude Code", CAN);
    const nested = Object.values(view ?? {}).filter((value) => value !== null);
    expect(nested.some((value) => typeof value === "object")).toBe(false);
  });

  it("tells the composer a message sent while the agent starts goes once it has started", () => {
    expect(composerPlaceholder("starting", "Grok Build")).toBe(
      "Message Grok Build. It goes once Grok Build has started",
    );
    expect(composerPlaceholder("running", "Grok Build")).toBe("Queue a message for Grok Build");
    expect(composerPlaceholder("ready", "Grok Build")).toBe("Message Grok Build");
  });
});

describe("what sending a waiting message at once does to the running turn", () => {
  const steers = { steer: true, interrupt: true };
  const stops = { steer: false, interrupt: true };
  const neither = { steer: false, interrupt: false };
  const way = (capabilities: typeof steers | null | undefined, running = true, asks = false) =>
    sendWay({ running, asks, capabilities });

  it("goes into the turn of an agent that reads it there, whatever else is true of the turn", () => {
    expect(way(steers)).toBe("into_turn");
    // A request that waits for the person is not in its way: nothing has to stop for it.
    expect(way(steers, true, true)).toBe("into_turn");
    expect(way({ steer: true, interrupt: false })).toBe("into_turn");
  });

  it("stops the turn only of an agent that reads nothing there and can be stopped", () => {
    expect(way(stops)).toBe("stops_turn");
    expect(way(neither)).toBe("next");
    // A turn that waits for the person's answer is never stopped for a message.
    expect(way(stops, true, true)).toBe("next");
  });

  it("says that it stops the turn until the agent has said what it can do", () => {
    expect(way(null)).toBe("stops_turn");
    expect(way(undefined)).toBe("stops_turn");
  });

  it("stops nothing when no turn runs", () => {
    for (const capabilities of [steers, stops, neither, null])
      expect(way(capabilities, false)).toBe("next");
  });

  it("says Stop and send only on a button that stops the turn", () => {
    expect(sendWords("into_turn", "Send now")).toBe("Send now");
    expect(sendWords("next", "Send it now")).toBe("Send it now");
    expect(sendWords("stops_turn", "Send now")).toBe("Stop and send");
    expect(sendWords("stops_turn", "Send")).toBe("Stop and send");
  });

  it("says beside the button and in its tooltip whether anything stops", () => {
    const does = (wait: QueueWait, sends: SendWay) => {
      const view = queueWaitView(wait, "Grok Build", { sends, canRecreate: false });
      return [view?.sendTip, view?.sendLine];
    };
    for (const wait of [{ reason: "working" }, { reason: "held", after: "stop" }] as const) {
      for (const words of does(wait, "into_turn")) {
        expect(words).toMatch(/goes into the running turn/i);
        expect(words).toContain("Nothing stops.");
      }
      for (const words of does(wait, "stops_turn"))
        expect(words).toMatch(/the turn and what Grok Build runs in the background/);
      expect(does(wait, "next")).toEqual([null, null]);
    }
    // After its turn an agent only finishes what it started: the message stops none of it.
    for (const sends of ["next", "into_turn", "stops_turn"] as const)
      for (const words of does({ reason: "finishing_turn", since: 1, sends_at: 2 }, sends)) {
        expect(words).toMatch(/goes at once/i);
        expect(words).toContain("Nothing stops.");
      }
    // Where there is no button that sends, nothing is said about one.
    expect(does({ reason: "starting" }, "stops_turn")).toEqual([null, null]);
    expect(does({ reason: "needs_answer", question: false }, "into_turn")).toEqual([null, null]);
  });
});
