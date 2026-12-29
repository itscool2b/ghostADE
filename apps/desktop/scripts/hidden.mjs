/**
 * Has a page believe that its window is out of sight, or back: a browser under test always shows its
 * pages. Both of what a page can ask change, as they do in a real one: with `document.hidden` alone,
 * whatever asks `visibilityState` went on as if it were seen.
 */
export const hideWindow = (page, hidden) =>
  page.evaluate((hidden) => {
    const says = { hidden, visibilityState: hidden ? "hidden" : "visible" };
    for (const [name, value] of Object.entries(says))
      Object.defineProperty(document, name, { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
