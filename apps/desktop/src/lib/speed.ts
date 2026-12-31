import type { ConfigChoice, ConfigOption, ConfigValue } from "../bindings";

/**
 * How fast an agent answers, for every control that shows or changes it: the bolt beside the model,
 * the row in the model's menu, New chat's controls and the default in Settings.
 *
 * Makers name their speeds in their own words, a switch called "Fast mode" or a list with
 * "Standard" and "Fast". Which one is the ordinary speed is read as Rust reads it
 * (`ghost-protocol/src/speed.rs`), whose cases are this file's cases too.
 */

/** The words for the ordinary speed, the plainest first. */
const STANDARD = ["standard", "default", "normal", "regular", "off", "none", "false", "auto"];

/** The words for a speed below the ordinary one, which costs less. */
const SLOWER = ["flex", "slow", "slower", "economy", "relaxed", "batch"];

/** The words of a list that is really a switch: its faster choice is called Fast. */
const ON = ["on", "true", "yes", "enabled"];
const OFF = ["off", "false", "no", "none", "disabled"];

/** `text` as one lower-case word. */
const whole = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const firstWord = (text: string) => /[\p{L}\p{N}]+/u.exec(text.toLowerCase())?.[0] ?? "";

/** Whether `choice` is called `word`, by its value or by its name. */
const isCalled = (choice: ConfigChoice, word: string) =>
  whole(choice.value) === word || whole(choice.name) === word || firstWord(choice.name) === word;

/** The choice that is the maker's ordinary speed. A list whose words say nothing starts with it. */
function standardChoice(choices: readonly ConfigChoice[]): ConfigChoice | undefined {
  for (const word of STANDARD) {
    const found = choices.find((choice) => isCalled(choice, word));
    if (found) return found;
  }
  return choices[0];
}

export const sameValue = (a: ConfigValue, b: ConfigValue): boolean =>
  a.type === b.type && a.value === b.value;

/** What an option stands at. */
export function currentValue(option: ConfigOption): ConfigValue {
  return option.kind.type === "toggle"
    ? { type: "toggle", value: option.kind.current }
    : { type: "choice", value: option.kind.current };
}

/** Of a speed: the value that stands for the maker's ordinary speed. */
export function standardSpeed(option: ConfigOption): ConfigValue | null {
  if (option.kind.type === "toggle") return { type: "toggle", value: false };
  const choice = standardChoice(option.kind.choices);
  return choice ? { type: "choice", value: choice.value } : null;
}

/** Of a speed: the name of `value`, when it is faster than the ordinary speed. */
export function fasterSpeed(option: ConfigOption, value: ConfigValue): string | null {
  if (option.kind.type === "toggle") return value.type === "toggle" && value.value ? "Fast" : null;
  if (value.type !== "choice") return null;
  const choice = option.kind.choices.find((entry) => entry.value === value.value);
  if (!choice || standardChoice(option.kind.choices) === choice) return null;
  if (SLOWER.some((word) => isCalled(choice, word))) return null;
  return ON.includes(whole(choice.name)) ? "Fast" : choice.name;
}

/** One speed as a control lists it. */
export interface SpeedChoice {
  /** The value in words, for a list's key and a control's value. */
  readonly key: string;
  readonly value: ConfigValue;
  readonly name: string;
  readonly description: string | null;
  readonly faster: boolean;
}

/** A speed option as every control shows it. */
export interface SpeedView {
  readonly option: ConfigOption;
  readonly choices: readonly SpeedChoice[];
  /** What is chosen, or on its way to be. */
  readonly chosen: SpeedChoice;
  /** The choice on its way to the agent. */
  readonly saving: SpeedChoice | null;
  /** The chat is set to a speed above the ordinary one. */
  readonly fast: boolean;
  /** Why a faster speed cannot be had now, in the maker's words. */
  readonly unavailable: string | null;
  /** What a faster speed costs, in the maker's facts. */
  readonly cost: string | null;
}

/** The speed an agent offers with the model that is chosen, or nothing. */
export function speedOption(options: readonly ConfigOption[] | undefined): ConfigOption | null {
  return (
    options?.find(
      (option) =>
        option.category === "speed" &&
        (option.kind.type === "toggle" || option.kind.choices.length > 1),
    ) ?? null
  );
}

/** A speed's name: a switch's two are Standard and Fast, and a list's are its maker's. */
function speedName(choice: ConfigChoice): string {
  const word = whole(choice.name);
  if (ON.includes(word)) return "Fast";
  return OFF.includes(word) ? "Standard" : choice.name;
}

const keyOf = (value: ConfigValue): string =>
  value.type === "toggle" ? (value.value ? "on" : "off") : value.value;

function choicesOf(option: ConfigOption): SpeedChoice[] {
  if (option.kind.type === "toggle")
    return [false, true].map((on) => {
      const value: ConfigValue = { type: "toggle", value: on };
      return {
        key: keyOf(value),
        value,
        name: on ? "Fast" : "Standard",
        description: null,
        faster: on,
      };
    });
  return option.kind.choices.map((choice) => {
    const value: ConfigValue = { type: "choice", value: choice.value };
    return {
      key: choice.value,
      value,
      name: speedName(choice),
      description: choice.description,
      faster: fasterSpeed(option, value) !== null,
    };
  });
}

/** The speeds of a chat as its controls show them, or nothing where its model has a single one. */
export function speedView(
  options: readonly ConfigOption[] | undefined,
  saving?: ReadonlyMap<string, ConfigValue>,
): SpeedView | null {
  const option = speedOption(options);
  if (!option) return null;
  const choices = choicesOf(option);
  const at = (value: ConfigValue | null | undefined) =>
    value ? (choices.find((choice) => sameValue(choice.value, value)) ?? null) : null;
  const wanted = at(saving?.get(option.id));
  // A value the agent does not list is its ordinary speed: nothing here says otherwise.
  const chosen =
    wanted ??
    at(option.pending) ??
    at(currentValue(option)) ??
    at(standardSpeed(option)) ??
    choices[0];
  if (!chosen) return null;
  return {
    option,
    choices,
    chosen,
    saving: wanted,
    fast: chosen.faster,
    unavailable: option.unavailable ?? null,
    cost: option.note ?? null,
  };
}

/**
 * What one press on the bolt sets where there are two speeds: the other one. With more of them
 * there is no "other", and the press opens the list.
 */
export function otherSpeed(view: SpeedView): SpeedChoice | null {
  if (view.choices.length !== 2) return null;
  return view.choices.find((choice) => choice !== view.chosen) ?? null;
}

/** The line under the speeds: why the faster one cannot be had, or else what it costs. */
export function speedLine(view: SpeedView): string | null {
  return view.unavailable ?? view.cost;
}

/** What a speed is saved as, as somebody's default for new chats. */
export const speedKey = keyOf;

/** Whether the keys are Speed's: Ctrl+Shift+Period, on a Mac Cmd+Shift+Period. The key as it
    stands on the board, since with Shift it types another sign on every layout. */
export function isSpeedKey(
  event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
): boolean {
  return (
    event.code === "Period" && event.shiftKey && !event.altKey && (event.ctrlKey || event.metaKey)
  );
}
