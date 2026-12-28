/**
 * How far to scroll so that words from `from` to `to` stand in the middle of what shows from
 * `start` to `end`: not at all, when they are at least `room` away from both its edges.
 */
function toMiddle(from: number, to: number, start: number, end: number, room: number): number {
  if (from >= start + room && to <= end - room) return 0;
  return from - start - Math.max(room, (end - start - (to - from)) / 2);
}

const scrolls = (overflow: string): boolean => overflow === "auto" || overflow === "scroll";

/**
 * The button that opens a long prompt, when a match of Find is under its fold: nothing could show
 * it there.
 */
export function foldOver(range: Range): HTMLButtonElement | null {
  const prompt = range.startContainer.parentElement?.closest(".chat-user[data-folded='true']");
  const fold = prompt?.querySelector(".chat-user-text")?.getBoundingClientRect();
  if (!prompt || !fold || range.getBoundingClientRect().bottom <= fold.bottom) return null;
  return prompt.querySelector<HTMLButtonElement>(".chat-user-expand");
}

/**
 * Brings a match of Find into the part of its code block that shows. The answer is how far the
 * transcript has to scroll for it, 0 when it stands in its view already.
 */
export function bringIntoSight(range: Range, view: HTMLElement): number {
  const holds = range.startContainer.parentElement;
  for (let part = holds; part && part !== view; part = part.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(part);
    const words = range.getBoundingClientRect();
    const seen = part.getBoundingClientRect();
    if (scrolls(overflowX) && part.scrollWidth > part.clientWidth)
      part.scrollLeft += toMiddle(words.left, words.right, seen.left, seen.right, 24);
    if (scrolls(overflowY) && part.scrollHeight > part.clientHeight)
      part.scrollTop += toMiddle(words.top, words.bottom, seen.top, seen.bottom, 24);
  }
  const words = range.getBoundingClientRect();
  const seen = view.getBoundingClientRect();
  return toMiddle(words.top, words.bottom, seen.top, seen.bottom, 48);
}
