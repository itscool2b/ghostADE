/**
 * Lists that wait for an answer: what stands in one while the words just typed are looked up.
 *
 * What was found for the words before is no answer to the ones now typed, and the next key may be
 * Enter. But a list that empties itself at every letter blinks. So until the answer is there, a row
 * of the one before stands only where it shows every word that is typed.
 */

/** Whether a text shows every word that is typed, in any order, ignoring case. */
export function holdsWords(text: string, typed: string): boolean {
  const shown = text.toLowerCase();
  return typed
    .toLowerCase()
    .split(/\s+/)
    .every((word) => shown.includes(word));
}
