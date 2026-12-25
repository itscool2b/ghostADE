/** Where typing goes in the open chat: its message box, or a terminal chat's terminal. */
export const TYPING =
  '[data-testid="composer-input"], [data-testid="terminal-chat"] .xterm-helper-textarea';

/** The same, and New chat's box: from any of them the keyboard goes along to the next chat's. */
const WRITTEN_IN = `${TYPING}, [data-testid="new-chat-message"]`;

/** The keyboard on where typing goes in the open chat, if it is there. */
export function focusTyping(): void {
  document.querySelector<HTMLElement>(TYPING)?.focus({ preventScroll: true });
}

/** Whether somebody is writing in the pane now. */
export function typing(): boolean {
  return document.activeElement?.matches(WRITTEN_IN) ?? false;
}

/** The keyboard is on its way from a message box that went away to the next one. */
let owed = false;

/**
 * A chat makes way for another. Whoever is writing goes on writing there: its message box takes the
 * keyboard once it can be written in, which for a chat that is slow to answer is long after its
 * view came, and until then the keyboard goes to nothing else (focusReturn.ts).
 */
export function oweTyping(): void {
  owed = typing();
  const over = () => {
    owed = false;
  };
  if (owed) document.addEventListener("focusin", over, { once: true });
}

/** Whether the keyboard waits for a message box. */
export function typingOwed(): boolean {
  return owed;
}

/**
 * A message box can be written in from now on: the keyboard that waits for one is its own, and what
 * is written next goes behind what its draft holds.
 */
export function takeTyping(box: HTMLTextAreaElement): void {
  if (!owed || document.activeElement !== document.body) return;
  box.focus({ preventScroll: true });
  box.setSelectionRange(box.value.length, box.value.length);
}
