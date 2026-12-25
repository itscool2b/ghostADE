/** What WebKit says of a ResizeObserver whose answer gives another part a new size in its frame. */
const NOTICE = "ResizeObserver loop completed with undelivered notifications.";

/** What it says of a part of the app whose module never came. */
const MISSED = "Importing a module script failed.";

/**
 * Collects what a page throws into `errors`. Two lines are left out, and every other error counts.
 *
 * - WebKit's notice above, which Playwright takes for a page error. The rows of a chat are placed in
 *   the very step that measured them (VirtualRows.tsx), and a row that comes in then is told of a
 *   frame later, though it has been measured by then. The standard asks for that notice.
 * - A module the development server did not hand over. Under load it refuses one of a page's hundreds
 *   now and then. That is no fault of the page, and a check that needs the part waits for it in vain.
 */
export function uncaught(page, errors) {
  let refused = false;
  page.on("requestfailed", (request) => {
    refused ||= request.resourceType() === "script";
  });
  page.on("pageerror", ({ message }) => {
    if (message === NOTICE || (refused && message.includes(MISSED))) return;
    errors.push(message);
  });
}
