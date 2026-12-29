import { describe, expect, it } from "vitest";
import type { UpdateStatus } from "../bindings";
import { shownPhase, updateBusy, updateOffered } from "./updates";

const status = (phase: UpdateStatus["phase"], version: string | null = null): UpdateStatus => ({
  channel: "stable",
  phase,
  current_version: "0.1.1570",
  automatic: true,
  version,
  notes: null,
  downloaded_bytes: 0,
  total_bytes: null,
  message: null,
});

describe("the Update pill", () => {
  it("shows nothing while the app is current, checking, or cannot update itself", () => {
    expect(updateOffered(null)).toBe(false);
    for (const phase of ["disabled", "idle", "checking"] as const)
      expect(updateOffered(status(phase))).toBe(false);
  });

  it("shows from the moment a newer version is found until the restart", () => {
    for (const phase of [
      "available",
      "downloading",
      "ready",
      "waiting_for_idle",
      "installing",
      "restart_required",
    ] as const)
      expect(updateOffered(status(phase, "0.1.1571"))).toBe(true);
  });

  it("stays while a press reads the release feed again for an update it offered", () => {
    // Download and Install read the feed first: the pill must not vanish under the person's hand.
    expect(updateOffered(status("checking", "0.1.1571"))).toBe(true);
  });

  it("keeps a failure in view only when a version is known", () => {
    // A check that could not reach the network is not news.
    expect(updateOffered(status("failed"))).toBe(false);
    // A download that failed is: the person asked for it.
    expect(updateOffered(status("failed", "0.1.1571"))).toBe(true);
  });

  it("is busy only while something runs", () => {
    for (const phase of ["checking", "downloading", "waiting_for_idle", "installing"] as const)
      expect(updateBusy(phase)).toBe(true);
    for (const phase of ["available", "ready", "failed", "idle", "restart_required"] as const)
      expect(updateBusy(phase)).toBe(false);
  });

  it("says that it waits only once there is something to say", () => {
    // Most updates wait for nothing: they go from the press to installing in one step.
    const waiting = status("waiting_for_idle", "0.1.1571");
    expect(shownPhase(waiting)).toBe("installing");
    expect(shownPhase({ ...waiting, message: "Finishing a commit." })).toBe("waiting_for_idle");
    expect(shownPhase(status("ready", "0.1.1571"))).toBe("ready");
  });
});
