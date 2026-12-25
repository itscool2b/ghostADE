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
 * Brings a match of Find to where it can be read: into the part of its code block that shows, and
 * into the transcript's view. Under the fold of a long prompt nothing could show it, so there the
 * prompt opens, as "Show all" opens it, and the answer is false: where the words are then is known
 * a frame later.
 */
export function bringIntoSight(range: Range, view: HTMLElement): boolean {
  const holds = range.startContainer.parentElement;
  const prompt = holds?.closest(".chat-user[data-folded='true']");
  const fold = prompt?.querySelector(".chat-user-text")?.getBoundingClientRect();
  if (prompt && fold && range.getBoundingClientRect().bottom > fold.bottom) {
    prompt.querySelector<HTMLButtonElement>(".chat-user-expand")?.click();
    return false;
  }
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
  view.scrollTop += toMiddle(words.top, words.bottom, seen.top, seen.bottom, 48);
  return true;
}
