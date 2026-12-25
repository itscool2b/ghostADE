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
