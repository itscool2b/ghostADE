import { beforeEach, describe, expect, it } from "vitest";
import { ESCAPE_GRACE_MS, TurnEscape } from "./turnEscape";

type Press = Parameters<TurnEscape["free"]>[0];
type Answer = "nobody" | "prevented" | "stopped";

/** A window whose clock and frames the test turns: `frame` is the one that shows what a press did. */
let clock = 0;
let painting: (() => void)[] = [];
let turn: TurnEscape;

beforeEach(() => {
  clock = 0;
  painting = [];
  turn = new TurnEscape(
    () => clock,
    () => new Promise((done) => painting.push(done)),
  );
});

const frame = async (at: number): Promise<void> => {
  clock = at;
  for (const done of painting.splice(0)) done();
  await Promise.resolve();
};

/** One press as the window hears it: on the way down, then, if nothing stopped it, back up. */
function press(at: number, answer: Answer = "nobody", event: Partial<Press> = {}): boolean {
  clock = Math.max(clock, at);
  const down = {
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
  if (answer === "stopped") return false;
  if (answer === "prevented") down.defaultPrevented = true;
  return turn.free(down);
}

describe("Escape and the agent's turn", () => {
  it("stops the turn, and pressed again at once reaches it again", async () => {
    expect(press(0)).toBe(true);
    expect(press(60)).toBe(true);
    await frame(80);
    expect(press(120)).toBe(true);
  });

  it("leaves the turn alone when something else answered", () => {
    expect(press(0, "prevented")).toBe(false);
    expect(press(9000, "stopped")).toBe(false);
  });

  it("leaves the turn alone when it dropped an input method's word", () => {
    expect(press(0, "nobody", { isComposing: true })).toBe(false);
    // As a Mac tells of it, once the word is gone.
    expect(press(9000, "nobody", { keyCode: 229 })).toBe(false);
  });

  it.each(["prevented", "stopped"] as const)(
    "holds back the second of two quick presses when the first was %s",
    async (answer) => {
      press(1000, answer);
      await frame(1030);
      expect(press(1030 + ESCAPE_GRACE_MS - 1)).toBe(false);
    },
  );

  it("lets a later press through, and does not count the one it held back", async () => {
    press(1000, "prevented");
    await frame(1030);
    expect(press(1200)).toBe(false);
    await frame(1230);
    expect(press(1030 + ESCAPE_GRACE_MS)).toBe(true);
  });

  it("counts from when it was seen to close, however long a slow computer took over that", async () => {
    press(1000, "prevented");
    // Nothing has moved yet, so whoever pressed presses again.
    expect(press(1700)).toBe(false);
    expect(press(2900)).toBe(false);
    await frame(3000);
    expect(press(3000 + ESCAPE_GRACE_MS - 1)).toBe(false);
    expect(press(3000 + ESCAPE_GRACE_MS)).toBe(true);
  });

  it("goes by when a press was made, and not by when it was heard", async () => {
    press(1000, "prevented");
    await frame(1030);
    // Made at once, and heard two seconds later by a window that stood still.
    clock = 3200;
    expect(press(1200)).toBe(false);
  });

  it("is about a mode until that is over, which can be long after the press", async () => {
    press(1000, "stopped");
    await frame(1030);
    clock = 1900;
    turn.left();
    expect(press(1950)).toBe(false);
    await frame(2000);
    expect(press(2000 + ESCAPE_GRACE_MS - 1)).toBe(false);
    expect(press(2000 + ESCAPE_GRACE_MS)).toBe(true);
  });

  it("holds nothing back for a mode that something else ended", async () => {
    press(1000, "stopped");
    await frame(1030);
    clock = 9000;
    turn.left();
    expect(press(9010)).toBe(true);
    // Nor for one that ends after a press the turn had.
    clock = 9100;
    turn.left();
    expect(press(9110)).toBe(true);
  });

  it("holds back the one after a press that somebody took once it was free", async () => {
    // The tour asks first and then leaves: the chat behind it must not hear the next one.
    clock = 1000;
    const event = {
      key: "Escape",
      keyCode: 27,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      timeStamp: 1000,
      target: null,
    };
    turn.pressed(event);
    expect(turn.free(event)).toBe(true);
    event.defaultPrevented = true;
    expect(turn.free(event)).toBe(false);
    await frame(1030);
    expect(press(1200)).toBe(false);
  });

  it("does nothing while the key is held, however long", async () => {
    press(0, "prevented");
    await frame(20);
    for (let at = 500; at < 3000; at += 33)
      expect(press(at, "nobody", { repeat: true })).toBe(false);
    expect(press(4000)).toBe(true);
    expect(press(4500, "nobody", { repeat: true })).toBe(false);
  });

  it.each([
    ["behind", -40_000],
    ["ahead", 5_000_000],
  ])("goes by the page's own clock where a key's is far %s", async (_, apart) => {
    const at = (when: number, answer?: Answer) => press(when, answer, { timeStamp: when + apart });
    at(1000, "prevented");
    await frame(1030);
    expect(at(1200)).toBe(false);
    expect(at(1030 + ESCAPE_GRACE_MS)).toBe(true);
  });

  it("hears no other key", () => {
    expect(press(0, "prevented", { key: "Enter" })).toBe(false);
    expect(press(100)).toBe(true);
  });
});
