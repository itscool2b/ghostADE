import { describe, expect, it } from "vitest";
import { keep } from "../same";
import { ev, numbered } from "./testing";
import { applyEntries, emptyTranscript } from "./transcript";
import { turnChoices } from "./turnChoices";

type Told = Parameters<typeof numbered>[0];

const first: Told = [
  ["t1", ev.turnStarted("t1")],
  ["t1", ev.user("t1.u", "Fix the checkout total")],
  ["t1", ev.message("t1.m", "Done.")],
  ["t1", ev.turnEnded("t1")],
];
const second: Told = [
  ["t2", ev.turnStarted("t2")],
  ["t2", ev.user("t2.u", `Now ${"and then ".repeat(20)}rest`)],
  ["t2", ev.message("t2.m", "On")],
];
const read = (told: Told) => applyEntries(emptyTranscript(), numbered(told));

describe("the turns to choose from", () => {
  it("names each by the message that began it, the newest first", () => {
    const [newest, oldest, ...more] = turnChoices(read([...first, ...second]));
    expect(more).toEqual([]);
    expect(oldest).toEqual({
      id: "t1",
      label: "Fix the checkout total",
      text: "Fix the checkout total",
    });
    expect(newest?.id).toBe("t2");
    expect(newest?.label.length).toBeLessThanOrEqual(70);
    expect(newest?.label.startsWith("Now and then")).toBe(true);
    expect(newest?.text.endsWith("rest")).toBe(true);
  });

  it("calls a turn whose message is not loaded an earlier one", () => {
    const cut: Told = [
      ["t0", ev.message("t0.m", "The rest of an answer")],
      ["t0", ev.turnEnded("t0")],
    ];
    expect(turnChoices(read([...cut, ...first])).map(({ id, label }) => [id, label])).toEqual([
      ["t1", "Fix the checkout total"],
      ["t0", "Earlier turn"],
    ]);
  });

  it("is the same list while an answer grows, and another one with a new message", () => {
    const before = turnChoices(read([...first, ...second]));
    const grown = turnChoices(read([...first, ...second, ["t2", ev.message("t2.m", " it.")]]));
    expect(keep(before, grown)).toBe(before);
    const next: Told = [
      ["t3", ev.turnStarted("t3")],
      ["t3", ev.user("t3.u", "Thanks")],
    ];
    const longer = keep(before, turnChoices(read([...first, ...second, ...next])));
    expect(longer.map(({ id }) => id)).toEqual(["t3", "t2", "t1"]);
  });
});
