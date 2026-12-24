/**
 * A focus ring is for the keyboard. WebKit (macOS, Linux) also draws one on what the page gives the
 * focus to by itself: a dialog's first control, a page over the window, and what either hands the
 * focus back to as it goes. Opened with the mouse, the Dashboard lit the line under its head and a
 * dialog the ring of its close button. Chromium asks what the hand did last, and so does this: after
 * a press, such a focus is given once more without its ring.
 *
 * A WebKit from before Safari 18.4 does not know `focusVisible`, and keeps its ring.
 */

/** What is typed in or shows a value to change: it says where the typing goes, however it was reached. */
const FIELDS = [
  "input:not([type=button], [type=checkbox], [type=file], [type=radio], [type=range], [type=submit])",
  "select",
  "textarea",
  "[contenteditable]",
].join();

/** Watches the window for as long as it lives. */
export function keepRingsForKeys(page: Window = window): void {
  let pressed = false;
  let again = false;
  const watched = { capture: true, passive: true };
  page.addEventListener("pointerdown", () => (pressed = true), watched);
  page.addEventListener("keydown", () => (pressed = false), watched);
  // The second time is nobody's business: a menu would take it for the focus going away.
  for (const type of ["blur", "focusout", "focus", "focusin"])
    page.addEventListener(
      type,
      (event) => {
        if (again) event.stopImmediatePropagation();
      },
      watched,
    );
  page.addEventListener(
    "focusin",
    (event) => {
      const to = event.target as HTMLElement;
      if (!pressed || to.matches(FIELDS) || !to.matches(":focus-visible")) return;
      again = true;
      to.blur();
      to.focus({ preventScroll: true, focusVisible: false });
      again = false;
    },
    watched,
  );
}
