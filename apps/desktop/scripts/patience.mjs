/**
 * How long a check waits: `ms` for anything on its page, and a minute for a page to open. The
 * first page from a new dev server compiles the app, which takes over ten seconds on CI's macOS
 * and now and then more than thirty. That limit is there only to end an open that hangs.
 *
 * A check names a shorter time so that a fault shows soon on a computer of one's own. CI's Macs draw
 * without a graphics card, six pages at once, and what takes a second here took one of them over
 * twelve, so there no wait is shorter than half a minute.
 */
export function patience(page, ms = 30000) {
  page.setDefaultTimeout(process.env.CI ? Math.max(ms, 30000) : ms);
  page.setDefaultNavigationTimeout(60000);
}
