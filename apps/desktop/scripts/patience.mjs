/**
 * How long a check waits: `ms` for anything on its page, and a minute for a page to open. The
 * first page from a new dev server compiles the app, which takes over ten seconds on CI's macOS
 * and now and then more than thirty. That limit is there only to end an open that hangs.
 */
export function patience(page, ms = 30000) {
  page.setDefaultTimeout(ms);
  page.setDefaultNavigationTimeout(60000);
}
