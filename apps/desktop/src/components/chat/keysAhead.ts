/**
 * A key pressed while a chat is on its way to the pane (useOpenChat.ts) is for that chat: the one
 * that still stands there hears nothing of it. Until 25 December 2026 Enter, straight after Ctrl+2,
 * sent the half-written message of the chat that was leaving, and Escape stopped its turn.
 *
 * What whoever was writing types waits, and goes into the message box that comes. A shortcut brings
 * the chat at once and is then its own. Enter and Escape do nothing: what they would send or stop is
 * not in sight yet.
 */
import { chatShortcutIndex } from "./ChatList";

/** The keys that are only held down with others. */
const HELD = new Set(["Control", "Shift", "Alt", "AltGraph", "Meta", "CapsLock", "NumLock"]);

type Key = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "isComposing" | "target"
>;

/** What a key writes by itself. AltGr writes too, and is Ctrl with Alt on Windows. */
function written({ key, metaKey, ctrlKey, altKey }: Key): string | null {
  return /^.$/su.test(key) && !metaKey && ctrlKey === altKey ? key : null;
}

/** Whether a key goes its own way, brings the chat at once, or waits for it. */
export function keyAhead(event: Key): "passes" | "brings" | "waits" {
  // Another chat's number is asked for as this one was: the last one asked for is what opens.
  if (event.key === "Escape" || HELD.has(event.key) || chatShortcutIndex(event) !== null)
    return "passes";
  // An input method writes where the keyboard is.
  if (event.isComposing || event.key === "Process") return "brings";
  if ((event.ctrlKey || event.metaKey) && event.key !== "Enter" && written(event) === null)
    return "brings";
  const target = event.target as Partial<Element> | null;
  return target?.closest?.(".chat-main") ? "waits" : "passes";
}

/** What was typed on the way, with one more key. */
export function typedAhead(typed: string, event: Key): string {
  if (event.key === "Backspace") return [...typed].slice(0, -1).join("");
  return typed + (written(event) ?? "");
}
