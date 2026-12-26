import { describe, expect, it } from "vitest";
import { ESCAPE_GRACE_MS, TurnEscape } from "./turnEscape";

type Press = Parameters<TurnEscape["stops"]>[0];

/** One press as the window hears it: first on the way down, then, if nothing stopped it, back up. */
function press(
  turn: TurnEscape,
  at: number,
  { taken = "none", ...event }: Partial<Press> & { taken?: "none" | "prevented" | "stopped" } = {},
): boolean {
  const down: Press = {
    key: "Escape",
    keyCode: 27,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    timeStamp: at,
    target: null,
    ...event,
  };
  turn.pressed(down);
  if (taken === "stopped") return false;
  return turn.stops({ ...down, defaultPrevented: taken === "prevented" });
}

describe("Escape and the agent's turn", () => {
  it("stops the turn, and pressed again at once reaches it again", () => {
    const turn = new TurnEscape();
    expect(press(turn, 0)).toBe(true);
    expect(press(turn, 120)).toBe(true);
  });

  it("leaves the turn alone when something else answered", () => {
    expect(press(new TurnEscape(), 0, { taken: "prevented" })).toBe(false);
    expect(press(new TurnEscape(), 0, { taken: "stopped" })).toBe(false);
  });

  it("leaves the turn alone when it dropped an input method's word", () => {
    expect(press(new TurnEscape(), 0, { isComposing: true })).toBe(false);
    // As a Mac tells of it, once the word is gone.
    expect(press(new TurnEscape(), 0, { keyCode: 229 })).toBe(false);
  });

  it.each(["prevented", "stopped"] as const)(
    "holds back the second of two quick presses when the first was %s",
    (taken) => {
      const turn = new TurnEscape();
      press(turn, 1000, { taken });
      expect(press(turn, 1000 + ESCAPE_GRACE_MS - 1)).toBe(false);
    },
  );

  it("lets a later press through, and does not count the one it held back", () => {
    const turn = new TurnEscape();
    press(turn, 1000, { taken: "prevented" });
    expect(press(turn, 1200)).toBe(false);
    expect(press(turn, 1000 + ESCAPE_GRACE_MS)).toBe(true);
  });

  it("does nothing while the key is held, however long", () => {
    const turn = new TurnEscape();
    press(turn, 0, { taken: "prevented" });
    for (let at = 500; at < 3000; at += 33) expect(press(turn, at, { repeat: true })).toBe(false);
    const fresh = new TurnEscape();
    expect(press(fresh, 0)).toBe(true);
    expect(press(fresh, 500, { repeat: true })).toBe(false);
  });

  it("belongs to the words being composed first", () => {
    expect(press(new TurnEscape(), 0, { isComposing: true })).toBe(false);
  });

  it("hears no other key", () => {
    const turn = new TurnEscape();
    expect(press(turn, 0, { key: "Enter", taken: "prevented" })).toBe(false);
    expect(press(turn, 100)).toBe(true);
  });
});
