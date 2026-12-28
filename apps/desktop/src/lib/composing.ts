/**
 * Whether a key is an input method's, which writes Japanese, Chinese or Korean: its Enter takes the
 * word on offer and sends nothing, its Escape drops the word and stops nothing. WebKit reports that
 * key once the word is over, and only its number says whose it was (webkit.org/b/165004).
 */
export function composing(event: {
  readonly isComposing: boolean;
  readonly keyCode?: number;
}): boolean {
  return event.isComposing || event.keyCode === 229;
}
