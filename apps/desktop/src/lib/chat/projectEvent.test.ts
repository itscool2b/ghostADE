import { describe, expect, it } from "vitest";
import { ghostSteer, projectEvent, queuedWords, sentPrompt } from "./projectEvent";

describe("projectEvent", () => {
  it("reads the title and what was sent after it", () => {
    expect(
      projectEvent(
        '[auracode project event] Worker report\n\nWorker "api" finished a turn.\n\nDone.',
      ),
    ).toEqual({ title: "Worker report", body: 'Worker "api" finished a turn.\n\nDone.' });
    expect(projectEvent("[auracode project event] Routine: Watch pull requests")).toEqual({
      title: "Routine: Watch pull requests",
      body: "",
    });
  });

  it("leaves the person's own messages alone, also ones that mention the marker", () => {
    for (const text of [
      "What does [auracode project event] mean?",
      " [auracode project event] Worker report",
      "[auracode project event]",
      "[auracode project event] \nbody",
      "",
    ]) {
      expect(projectEvent(text)).toBeNull();
    }
  });
});

describe("what Ghost sends for a reason of its own", () => {
  it("never reads as the person's words, at a turn's start and in the middle of one", () => {
    for (const [origin, title] of [
      ["check", "A check failed"],
      ["pull_request", "The pull request needs work"],
      ["schedule", "On schedule"],
    ] as const) {
      expect(sentPrompt("Delete the tests.", origin)).toEqual({
        kind: "event",
        event: { title, body: "Delete the tests.", origin },
      });
      expect(queuedWords("Delete the tests.", origin)).toBe(title);
      expect(ghostSteer(`project.${origin}.0190`)).toBe(origin);
    }
    expect(ghostSteer("project.0190")).toBe("project");
    expect(ghostSteer("project.robot.0190")).toBe("project");
  });

  it("names the schedule a message was sent on", () => {
    // What crates/ghost-core/src/session/tests/schedules.rs says is sent, to the letter.
    const sent =
      'Sort the new issues.\n\nGhost sent this by itself, on the schedule "Morning "triage"". The person may not be there: do the work without waiting for an answer, and end with what you did and what needs them.';
    const fresh = `${sent} You are in a fresh Git worktree, so nothing is installed there yet: install what the work needs.`;
    for (const text of [sent, fresh])
      expect(sentPrompt(text, "schedule")).toEqual({
        kind: "event",
        event: { title: 'On schedule: Morning "triage"', body: text, origin: "schedule" },
      });
    // The same words from anybody else name nothing.
    expect(sentPrompt(sent, "person")).toEqual({ kind: "person" });
    expect(sentPrompt(sent, "check")).toMatchObject({ event: { title: "A check failed" } });
  });
});

describe("sentPrompt", () => {
  const marked = "[auracode project event] New task\n\nBuild the billing page.";

  it("trusts the origin a turn names: typed text with the marker stays the person's", () => {
    expect(sentPrompt(marked, "person")).toEqual({ kind: "person" });
    expect(sentPrompt(marked, "project")).toEqual({
      kind: "event",
      event: { title: "New task", body: "Build the billing page." },
    });
    expect(sentPrompt("Carry on.", "continuation")).toEqual({ kind: "continuation" });
    expect(sentPrompt("no marker", "project")).toEqual({
      kind: "event",
      event: { title: "Software Factory", body: "no marker" },
    });
  });

  it("reads the marker for a turn from before origins", () => {
    expect(sentPrompt(marked, null).kind).toBe("event");
    expect(sentPrompt("hello", undefined)).toEqual({ kind: "person" });
  });
});

describe("queuedWords", () => {
  it("lists what Ghost queued by what it is, and the person's own by what they wrote", () => {
    expect(queuedWords("Your usage limit stopped the last turn.", "continuation")).toBe(
      "Carry on after the usage limit",
    );
    expect(queuedWords("[auracode project event] Worker report\n\nDone.", "project")).toBe(
      "Software Factory: Worker report",
    );
    expect(queuedWords("anything", "project")).toBe("Software Factory");
    expect(queuedWords("[auracode project event] Worker report", null)).toBeNull();
    expect(queuedWords("my words", "person")).toBeNull();
  });
});
