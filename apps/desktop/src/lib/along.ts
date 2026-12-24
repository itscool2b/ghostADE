/** On a part for as long as it is on its way (chat/dialogPlace.ts, PaneRoom.tsx). */
const GLIDING = "data-gliding";

/** Whether `part` moves by itself just now: what holds it glides, and may scroll it meanwhile. */
export const onItsWay = (part: Element): boolean => part.closest(`[${GLIDING}]`) !== null;

/**
 * A menu or a list stands in the window where its button was when it was measured. While what holds
 * the button is on its way, `follow` is called for every frame of it, and once more where it
 * arrives, so the menu goes along with its button. Returns what ends that.
 */
export function along(button: Element, follow: () => void): () => void {
  let frame = 0;
  let over = false;
  const next = () => {
    if (!frame && !over && onItsWay(button)) frame = requestAnimationFrame(go);
  };
  const go = () => {
    frame = 0;
    follow();
    next();
  };
  // It can set off while the menu is open, too.
  const setsOff = new MutationObserver(next);
  setsOff.observe(document, { subtree: true, attributeFilter: [GLIDING] });
  next();
  return () => {
    over = true;
    setsOff.disconnect();
    cancelAnimationFrame(frame);
  };
}
