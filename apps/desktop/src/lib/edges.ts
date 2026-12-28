/**
 * Says of a scroller which of its edges has more of it behind (`data-above`, `data-below`), for a
 * hairline there, and keeps what the keyboard brings into view above `foot`, the row held at its
 * lower edge, instead of under it.
 */
export function markEdges(node: HTMLElement, foot: HTMLElement | null): void {
  node.style.scrollPaddingBottom = foot ? `${foot.offsetHeight}px` : "";
  node.toggleAttribute("data-above", node.scrollTop > 0);
  node.toggleAttribute("data-below", node.scrollHeight - node.scrollTop - node.clientHeight > 1);
}
