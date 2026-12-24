/** What WebKit says of a ResizeObserver whose answer gives another part a new size in its frame. */
const NOTICE = "ResizeObserver loop completed with undelivered notifications.";

/**
 * Collects what a page throws into `errors`. Only one line is left out, WebKit's notice above, which
 * Playwright takes for a page error. The rows of a chat are placed in the very step that measured
 * them (VirtualRows.tsx), and a row that comes in then is told of a frame later, though it has been
 * measured by then. The standard asks for that notice, and nothing is lost: every other error counts.
 */
export function uncaught(page, errors) {
  page.on("pageerror", ({ message }) => {
    if (message !== NOTICE) errors.push(message);
  });
}
