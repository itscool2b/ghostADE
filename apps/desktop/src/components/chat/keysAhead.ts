/**
 * A key pressed while a chat is on its way to the pane (useOpenChat.ts) is for that chat: the one
 * that still stands there hears nothing of it. Until 25 December 2026 Enter, straight after Ctrl+2,
 * sent the half-written message of the chat that was leaving, and Escape stopped its turn.
 *
 * Whoever was writing writes in a field out of sight by then (TypingAhead.tsx), and what writes or
 * takes away is that field's. A shortcut brings the chat at once and is then its own. Enter and
 * Escape do nothing: what they would send or stop is not in sight yet.
 */
import { composing } from "../../lib/composing";
import { chatShortcutIndex } from "./ChatList";

/** The keys that are only held down with others. */
const HELD = new Set(["Control", "Shift", "Alt", "AltGraph", "Meta", "CapsLock", "NumLock"]);

/** What a text field does with Ctrl, or Cmd: select, copy, cut, paste, undo, a word or a line. */
const EDITS = /^(?:[acvxyz]|Backspace|Delete|Insert|Home|End|Arrow\w+)$/i;

type Key = Pick<
  KeyboardEvent,
  | "key"
  | "code"
  | "keyCode"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
  | "isComposing"
  | "target"
>;

/** Whether a key is what a text field is for, and not a shortcut, or a way out of it. */
function edits(event: Key, command: boolean): boolean {
  if (composing(event)) return true;
  if (event.key === "Enter") return event.shiftKey && !command;
  return command ? EDITS.test(event.key) : event.key !== "Tab";
}

/** Whether a key goes its own way, brings the chat at once, or waits for it. */
export function keyAhead(event: Key): "passes" | "brings" | "waits" {
  // Another chat's number is asked for as this one was: the last one asked for is what opens.
  if (event.key === "Escape" || HELD.has(event.key) || chatShortcutIndex(event) !== null)
    return "passes";
  // AltGr writes, and is Ctrl with Alt on Windows.
  const command = event.metaKey || (event.ctrlKey && !event.altKey);
  const place = event.target as Partial<Element> | null;
  const ahead = place?.closest?.("[data-typing-ahead]") != null;
  if (ahead && edits(event, command)) return "passes";
  if (command && event.key !== "Enter") return "brings";
  return ahead || place?.closest?.(".chat-main") ? "waits" : "passes";
}
