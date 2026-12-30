import type {
  ConfigChoice,
  ConfigOption,
  ConfigValue,
  GhostEvent,
  SessionLists,
} from "../bindings";
import { currentValue, fasterSpeed } from "../lib/speed";

/**
 * Speeds for the previews (`&speed=`), in the words the drivers send:
 *
 * - `two` and `fast`: Claude Code's Standard and Fast, at the ordinary speed and already on
 * - `three`: Codex's three, with the longest names it uses
 * - `switch`: an agent whose own word for it is a switch called "Fast mode"
 * - `held`: Fast cannot be had on this account
 * - `paused`: Fast is on and rests, its own limit reached
 *
 * Only the models that have speeds show them, so changing the model takes the choice away and
 * brings it back.
 */
export const SPEED_CASE = new URLSearchParams(location.search).get("speed");

/** The models of the preview's list that can go faster. */
const FASTER_MODELS = ["claude-opus-5-5", "claude-opus-5", "fable"];

/** The model a chat with speeds opens on. */
export const SPEED_MODEL = "claude-opus-5-5";

const choice = (value: string, name: string, description: string): ConfigChoice => ({
  value,
  name,
  description,
  group: null,
});

const CLAUDE = [
  choice("standard", "Standard", "The model's ordinary speed"),
  choice("fast", "Fast", "The same model, up to 2.5 times faster"),
];
const CLAUDE_NOTE =
  "Up to 2.5 times faster, paid from usage credits instead of your plan. Each switch reads the whole chat again.";

const CODEX = [
  choice("standard", "Standard", "The model's ordinary speed"),
  choice("priority", "Fast", "2x speed, increased usage"),
  choice("ultrafast", "Ultrafast", "Up to 4.5x speed, for the most demanding work"),
];

/** The speed option of a case, or nothing. */
export function speedCase(name: string | null = SPEED_CASE): ConfigOption | null {
  const base = {
    id: "speed",
    name: "Speed",
    category: "speed" as const,
    description: "How fast it answers, from the next turn.",
    pending: null,
  };
  switch (name) {
    case "two":
      return {
        ...base,
        kind: { type: "select", current: "standard", choices: CLAUDE },
        note: CLAUDE_NOTE,
      };
    case "fast":
      return {
        ...base,
        kind: { type: "select", current: "fast", choices: CLAUDE },
        note: CLAUDE_NOTE,
      };
    case "three":
      return {
        ...base,
        kind: { type: "select", current: "standard", choices: CODEX },
        note: "Faster answers can use more of your plan's allowance or credits.",
      };
    case "switch":
      return {
        ...base,
        id: "fast",
        name: "Fast mode",
        description: null,
        kind: { type: "toggle", current: false },
      };
    case "held":
      return {
        ...base,
        kind: { type: "select", current: "standard", choices: CLAUDE },
        note: CLAUDE_NOTE,
        unavailable: "This account has no paid plan or usage credits, which Fast needs.",
      };
    case "paused":
      return {
        ...base,
        kind: { type: "select", current: "fast", choices: CLAUDE },
        note: CLAUDE_NOTE,
        unavailable:
          "Fast is paused: its own limit was reached. Claude turns it on again by itself.",
      };
    default:
      return null;
  }
}

/** What a chat last chose, kept while its model has no speeds. */
let kept: ConfigOption | null = speedCase();

/** `lists` with the speeds of its model, where it has any. */
export function withSpeed(lists: SessionLists): SessionLists {
  if (!kept) return lists;
  const others = lists.options.filter((option) => option.category !== "speed");
  const model = others.find((option) => option.category === "model");
  const named = model?.kind.type === "select" ? model.kind.current : null;
  return {
    ...lists,
    options: named !== null && FASTER_MODELS.includes(named) ? [...others, kept] : others,
  };
}

/** `lists` after `value` was chosen for option `id`, or the refusal an agent would give. */
export function chosen(lists: SessionLists, id: string, value: ConfigValue): SessionLists {
  const option = lists.options.find((entry) => entry.id === id);
  if (!option || (option.kind.type === "toggle") !== (value.type === "toggle"))
    throw new Error(`This agent has no option "${id}".`);
  if (
    option.kind.type === "select" &&
    !option.kind.choices.some((entry) => entry.value === value.value)
  )
    throw new Error(`"${value.value}" isn't one of the choices for ${option.name}.`);
  const options = lists.options.map((entry): ConfigOption => {
    if (entry.id !== id) return entry;
    if (entry.kind.type === "toggle" && value.type === "toggle")
      return { ...entry, kind: { ...entry.kind, current: value.value } };
    if (entry.kind.type === "select" && value.type === "choice")
      return { ...entry, kind: { ...entry.kind, current: value.value } };
    return entry;
  });
  const speed = options.find((entry) => entry.category === "speed");
  if (speed) kept = speed;
  return withSpeed({ ...lists, revision: lists.revision + 1, options });
}

/** A chat's saved turns, which ran fast where the chat opens with it on. */
export function ranAt(events: readonly GhostEvent[]): GhostEvent[] {
  return events.map((event) =>
    SPEED_CASE === "fast" && event.type === "turn_ended" ? { ...event, speed: "Fast" } : event,
  );
}

/** The speed a turn of this chat runs at, when it is above the ordinary one. */
export function speedNow(lists: SessionLists): string | null {
  const option = lists.options.find((entry) => entry.category === "speed");
  if (!option || option.unavailable) return null;
  return fasterSpeed(option, currentValue(option));
}
