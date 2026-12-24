/**
 * How much of its width a scroller keeps for its bar (`scrollbar-gutter: stable`), as `--ui-bar` on
 * the root: 12px on Windows; on a Mac nothing, or the bar's own room for as long as the person has
 * it always shown or a mouse plugged in. What scrolls keeps that room from the start and takes it
 * out of its own padding, so its content does not move aside when a bar comes, and stands level with
 * what is outside the scroller: a chat's words over their message box.
 *
 * The room is measured, not the bar: an engine that keeps none (WebKit before 18.2) has a `--ui-bar`
 * of nothing, and its content gives way to a bar as it always did.
 */
export function keepBarRoom(): void {
  const probe = document.createElement("div");
  probe.className = "ui-bar-probe";
  probe.ariaHidden = "true";
  const inside = probe.appendChild(document.createElement("div"));
  document.body.append(probe);
  const wide = (node: Element) => node.getBoundingClientRect().width;
  const measure = () => {
    const room = `${wide(probe) - wide(inside)}px`;
    const { style } = document.documentElement;
    if (style.getPropertyValue("--ui-bar") !== room) style.setProperty("--ui-bar", room);
  };
  // Now, before the first paint, and whenever the system's own setting changes while Ghost is open.
  measure();
  new ResizeObserver(measure).observe(inside);
}
