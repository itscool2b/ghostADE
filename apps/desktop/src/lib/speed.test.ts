import { describe, expect, it } from "vitest";
import type { ConfigOption, ConfigValue } from "../bindings";
import {
  currentValue,
  fasterSpeed,
  isSpeedKey,
  otherSpeed,
  speedKey,
  speedLine,
  speedOption,
  speedView,
  standardSpeed,
} from "./speed";

const option = (kind: ConfigOption["kind"], more: Partial<ConfigOption> = {}): ConfigOption => ({
  id: "speed",
  name: "Speed",
  description: null,
  category: "speed",
  kind,
  pending: null,
  ...more,
});

const list = (
  current: string,
  choices: readonly (readonly [string, string])[],
  more: Partial<ConfigOption> = {},
): ConfigOption =>
  option(
    {
      type: "select",
      current,
      choices: choices.map(([value, name]) => ({ value, name, description: null, group: null })),
    },
    more,
  );

const choice = (value: string): ConfigValue => ({ type: "choice", value });
const toggle = (value: boolean): ConfigValue => ({ type: "toggle", value });

const TWO = [
  ["standard", "Standard"],
  ["fast", "Fast"],
] as const;
const THREE = [
  ["default", "Standard"],
  ["priority", "Fast"],
  ["ultra", "Ultrafast"],
  ["flex", "Flex"],
] as const;

// The cases of ghost-protocol/src/speed.rs: the window reads a maker's words as Rust does.
describe("the words of a speed, read as Rust reads them", () => {
  it("finds the ordinary speed by its word wherever it stands", () => {
    for (const [choices, expected] of [
      [TWO, "standard"],
      [
        [
          ["priority", "Fast"],
          ["t0", "Standard (1x)"],
        ],
        "t0",
      ],
      [
        [
          ["on", "On"],
          ["off", "Off"],
        ],
        "off",
      ],
      [
        [
          ["auto", "Auto"],
          ["default", "Default"],
          ["priority", "Priority"],
        ],
        "default",
      ],
      [
        [
          ["priority", "Priority"],
          ["auto", "Auto"],
        ],
        "auto",
      ],
      // Nothing in the words: the list starts with it.
      [
        [
          ["one", "One"],
          ["two", "Two"],
        ],
        "one",
      ],
    ] as const)
      expect(standardSpeed(list("", choices)), JSON.stringify(choices)).toEqual(choice(expected));
    expect(standardSpeed(list("", []))).toBeNull();
    expect(standardSpeed(option({ type: "toggle", current: true }))).toEqual(toggle(false));
  });

  it("names only what is faster than ordinary", () => {
    const three = list("priority", THREE);
    expect(fasterSpeed(three, currentValue(three))).toBe("Fast");
    expect(fasterSpeed(three, choice("ultra"))).toBe("Ultrafast");
    // Slower and cheaper: nothing Ghost would have to take back.
    expect(fasterSpeed(three, choice("flex"))).toBeNull();
    expect(fasterSpeed(three, choice("default"))).toBeNull();
    expect(fasterSpeed(three, choice("gone"))).toBeNull();
    expect(fasterSpeed(three, toggle(true))).toBeNull();
    const flick = option({ type: "toggle", current: true });
    expect(fasterSpeed(flick, currentValue(flick))).toBe("Fast");
    expect(fasterSpeed(flick, toggle(false))).toBeNull();
    // A list that is really a switch.
    const listed = list("true", [
      ["false", "Off"],
      ["true", "On"],
    ]);
    expect(fasterSpeed(listed, currentValue(listed))).toBe("Fast");
    expect(fasterSpeed(listed, choice("false"))).toBeNull();
  });
});

describe("a chat's speeds as its controls show them", () => {
  it("shows nothing where there is nothing to choose", () => {
    expect(speedView(undefined)).toBeNull();
    expect(speedView([])).toBeNull();
    expect(speedView([list("a", TWO, { category: "model_config" })])).toBeNull();
    expect(speedView([list("standard", [["standard", "Standard"]])])).toBeNull();
    expect(speedOption([list("standard", [["standard", "Standard"]])])).toBeNull();
  });

  it("calls a switch's two Standard and Fast, whatever its own words are", () => {
    const flick = speedView([option({ type: "toggle", current: false }, { name: "Fast mode" })]);
    expect(flick?.choices.map(({ name }) => name)).toEqual(["Standard", "Fast"]);
    expect(flick?.chosen.name).toBe("Standard");
    const listed = speedView([
      list("true", [
        ["false", "Off"],
        ["true", "On"],
      ]),
    ]);
    expect(listed?.choices.map(({ name }) => name)).toEqual(["Standard", "Fast"]);
    expect(listed?.fast).toBe(true);
  });

  it("shows the change on its way, then what the agent has pending, then what is set", () => {
    const at = (saving?: ReadonlyMap<string, ConfigValue>, more?: Partial<ConfigOption>) =>
      speedView([list("standard", TWO, more)], saving);
    expect(at()?.chosen.key).toBe("standard");
    expect(at(undefined, { pending: choice("fast") })?.chosen.key).toBe("fast");
    const going = at(new Map([["speed", choice("fast")]]));
    expect(going?.chosen.key).toBe("fast");
    expect(going?.saving?.key).toBe("fast");
    expect(going?.fast).toBe(true);
    // Another option's change is not the speed's.
    expect(at(new Map([["model", choice("fast")]]))?.saving).toBeNull();
  });

  it("reads a value the agent does not list as its ordinary speed", () => {
    expect(speedView([list("gone", THREE)])?.chosen.key).toBe("default");
  });

  it("has another speed for one press only where there are two", () => {
    const two = speedView([list("standard", TWO)]);
    expect(two && otherSpeed(two)?.key).toBe("fast");
    const on = speedView([list("fast", TWO)]);
    expect(on && otherSpeed(on)?.key).toBe("standard");
    const three = speedView([list("default", THREE)]);
    expect(three && otherSpeed(three)).toBeNull();
  });

  it("says why it cannot be had before it says what it costs", () => {
    const line = (more: Partial<ConfigOption>) => {
      const view = speedView([list("standard", TWO, more)]);
      return view && speedLine(view);
    };
    expect(line({})).toBeNull();
    expect(line({ note: "Uses more." })).toBe("Uses more.");
    expect(line({ note: "Uses more.", unavailable: "Not on this plan." })).toBe(
      "Not on this plan.",
    );
  });

  it("saves a switch as on and off, and a list as its own value", () => {
    expect(speedKey(toggle(true))).toBe("on");
    expect(speedKey(toggle(false))).toBe("off");
    expect(speedKey(choice("priority"))).toBe("priority");
  });
});

describe("the keys", () => {
  const press = (over: Partial<Parameters<typeof isSpeedKey>[0]> = {}) => ({
    code: "Period",
    ctrlKey: true,
    metaKey: false,
    shiftKey: true,
    altKey: false,
    ...over,
  });
  it("are Ctrl or Cmd with Shift and the period, by where the key stands", () => {
    expect(isSpeedKey(press())).toBe(true);
    expect(isSpeedKey(press({ ctrlKey: false, metaKey: true }))).toBe(true);
    // Without Shift they are the model's.
    expect(isSpeedKey(press({ shiftKey: false }))).toBe(false);
    expect(isSpeedKey(press({ ctrlKey: false }))).toBe(false);
    expect(isSpeedKey(press({ altKey: true }))).toBe(false);
    expect(isSpeedKey(press({ code: "Comma" }))).toBe(false);
  });
});
