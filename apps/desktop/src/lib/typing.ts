/** Where typing goes in the open chat: its message box, or a terminal chat's terminal. */
export const TYPING =
  '[data-testid="composer-input"], [data-testid="terminal-chat"] .xterm-helper-textarea';

/** A button that asks for one again where none could come (TypingAgain.tsx). */
const AGAIN = "[data-typing-again]";

/** From any of these the keyboard goes along to the next chat's message box. */
const WRITTEN_IN = `${TYPING}, [data-testid="new-chat-message"], ${AGAIN}`;

/** The keyboard on where typing goes in the open chat, if it is there. */
export function focusTyping(): void {
  document.querySelector<HTMLElement>(TYPING)?.focus({ preventScroll: true });
}

/** The keyboard is on its way from a message box that went away to the next one. */
let owed = false;

/** Whether somebody is writing in the pane now, or was as its message box went away. */
export function writing(): boolean {
  return owed || (document.activeElement?.matches(WRITTEN_IN) ?? false);
}

/**
 * What is in the pane makes way for `chat`, or for a page without one. Whoever is writing goes on
 * writing there: its message box takes the keyboard once it can be written in, which for a chat that
 * is slow to answer is long after its view came. Until then the keyboard goes to nothing else
 * (focusReturn.ts), and what is typed goes into the chat's draft (useOpenChat.ts).
 */
export function oweTyping(chat: string | null): void {
  owe(chat !== null && writing());
}

/** Somebody pressed a button that asks for a message box, and goes on in it. */
export function askForTyping(): void {
  owe(true);
}

function owe(waits: boolean): void {
  owed = waits;
  const over = () => {
    owed = false;
  };
  if (owed) document.addEventListener("focusin", over, { once: true });
}

/** Whether the keyboard waits for a message box, on nothing. */
export function typingOwed(): boolean {
  return owed && !document.activeElement?.matches(AGAIN);
}

/**
 * A message box can be written in from now on: the keyboard that waits for one is its own, and what
 * is written next goes behind what its draft holds. Where none can come, `place` is what asks for
 * it again.
 */
export function takeTyping(place: HTMLTextAreaElement | HTMLButtonElement): void {
  if (!owed || document.activeElement !== document.body) return;
  place.focus({ preventScroll: true });
  if (place instanceof HTMLTextAreaElement)
    place.setSelectionRange(place.value.length, place.value.length);
}
