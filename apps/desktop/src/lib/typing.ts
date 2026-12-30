/** Where typing goes in the open chat: its message box, or a terminal chat's terminal. */
export const TYPING =
  '[data-testid="composer-input"], [data-testid="terminal-chat"] .xterm-helper-textarea';

/** The field the keyboard waits in between two message boxes (TypingAhead.tsx). */
const AHEAD = "[data-typing-ahead]";

/** A button that asks for a message box again where none could come (TypingAgain.tsx). */
const AGAIN = "[data-typing-again]";

/** From any of these the keyboard goes along to the next chat's message box. */
const WRITTEN_IN = `${TYPING}, [data-testid="new-chat-message"], ${AGAIN}, ${AHEAD}`;

/** What a paste holds beside the words a text field takes by itself. */
export interface Pasted {
  readonly text: string;
  readonly files: readonly File[];
}

/** The message box in the pane, while it can be written in, and the chat it is of. */
let box: { readonly chat: string; readonly place: HTMLTextAreaElement } | null = null;

/** What the keyboard left as it went to wait. */
let left: Element | null = null;

/** What was pasted for a chat that had no message box yet. */
const pasted = new Map<string, Pasted[]>();

const waiting = (): HTMLTextAreaElement | null => document.querySelector(AHEAD);

/** The keyboard on where typing goes in the open chat, if it is there. */
export function focusTyping(): void {
  const frame = document.querySelector<HTMLElement>('.chat-view[data-focused="true"]');
  (frame ?? document).querySelector<HTMLElement>(TYPING)?.focus({ preventScroll: true });
}

/**
 * `chat` is asked for, or a page without one. Whoever is writing goes on writing there: its message
 * box takes the keyboard once it can be written in, which for a chat that is slow to answer is long
 * after its view came. Until then the keyboard waits in a field nobody sees.
 */
export function oweTyping(chat: string | null, terminal = false): void {
  const field = waiting();
  if (!field) return;
  // The field is there without the keyboard while a dialog has it, which gives it back.
  if (!document.activeElement?.matches(WRITTEN_IN) && field.hidden) return;
  if (chat !== null) wait(field, chat, terminal);
  else {
    field.blur();
    field.hidden = true;
  }
}

/** Whether `place` is one that somebody writes in, and goes on from in the next chat. */
export function isWrittenIn(place: EventTarget | null): boolean {
  return place instanceof Element && place.matches(WRITTEN_IN);
}

/** Somebody pressed what asks for a chat's message box, or its terminal, and goes on in it. */
export function askForTyping(chat: string, terminal: boolean): void {
  const field = waiting();
  if (field) wait(field, chat, terminal);
}

function wait(field: HTMLTextAreaElement, chat: string, terminal: boolean): void {
  const here = document.activeElement;
  if (here !== field) left = here;
  // What it holds was written for the chat before this one.
  else if (field.dataset.typingAhead !== chat || field.readOnly !== terminal) field.blur();
  field.dataset.typingAhead = chat;
  // In a terminal a letter can be the answer to what stands there, which nobody sees yet.
  field.readOnly = terminal;
  field.hidden = false;
  field.focus({ preventScroll: true });
  giveTyping();
}

/**
 * A chat's message box can be written in from now on, until what this answers is called. `paste`
 * deals with what was pasted for it before.
 */
export function takeTyping(
  chat: string,
  place: HTMLTextAreaElement,
  paste: (pasted: Pasted) => void,
): () => void {
  box = { chat, place };
  giveTyping();
  for (const one of pasted.get(chat) ?? []) paste(one);
  pasted.delete(chat);
  return () => {
    if (box?.place === place) box = null;
  };
}

/** The keyboard goes on to the message box it waits for, unless a word is half composed. */
export function giveTyping(): void {
  const field = waiting();
  if (!field || field !== document.activeElement || field.dataset.composing !== undefined) return;
  if (box === null || box.chat !== field.dataset.typingAhead) return;
  const { place } = box;
  place.focus({ preventScroll: true });
  field.hidden = true;
  // Behind what its draft holds. One that was only left for a moment goes on where it was.
  if (place !== left) place.setSelectionRange(place.value.length, place.value.length);
}

/** Something was pasted for a chat that has no message box yet. */
export function pasteAhead(chat: string, paste: Pasted): void {
  pasted.set(chat, [...(pasted.get(chat) ?? []), paste]);
}

/** What asks for a chat's message box again, while none could come. */
export function askingAgain(chat: string | undefined): HTMLElement | null {
  const buttons = document.querySelectorAll<HTMLElement>(AGAIN);
  return [...buttons].find((button) => button.dataset.typingAgain === chat) ?? null;
}
