/** What an engine says of a request that a page gave up as it was left, or that a check refused. */
const GIVEN_UP = /ABORTED|ERR_FAILED|cancell?ed|blocked/i;

/**
 * How long a check waits: `ms` for anything on its page, and a minute for a page to open. The
 * first page from a new dev server compiles the app, which takes over ten seconds on CI's macOS
 * and now and then more than thirty. That limit is there only to end an open that hangs.
 *
 * A check names a shorter time so that a fault shows soon on a computer of one's own. CI's Macs draw
 * without a graphics card, six pages at once, and what takes a second here took one of them over
 * twelve, so there no wait is shorter than half a minute.
 *
 * A page that is short of one file can stay blank, and all its check would tell is that it waited in
 * vain. So the log names a file that never came.
 */
export function patience(page, ms = 30000) {
  page.setDefaultTimeout(process.env.CI ? Math.max(ms, 30000) : ms);
  page.setDefaultNavigationTimeout(60000);
  page.on("requestfailed", (request) => {
    const why = request.failure()?.errorText ?? "it is not said why";
    if (GIVEN_UP.test(why) || new URL(request.url()).hostname !== "127.0.0.1") return;
    console.log(`Error: ${request.url()} never came: ${why}`);
  });
}

/**
 * Escape as a press by itself. One that comes straight after a press that closed something still
 * belongs to that one (src/lib/chat/turnEscape.ts), and "straight after" is counted from when the
 * closing could be seen. A computer that draws slowly shows it long after the press, so the wait
 * begins there too: half a second counted from the press was too short for one of CI's Macs.
 */
export async function escapeByItself(page) {
  await page.evaluate(
    () => new Promise((seen) => requestAnimationFrame(() => requestAnimationFrame(seen))),
  );
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
}
