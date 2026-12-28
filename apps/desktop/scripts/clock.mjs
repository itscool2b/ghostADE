/**
 * Takes a page's clock, for a check that lets it stand or steps it by hand (`page.clock`).
 *
 * Playwright gives the clock to the page's whole context: every page opened there afterwards has it
 * too, and draws its frames when a timer says so and not when the screen does. So whoever takes it has
 * a context of its own and closes it. On 27 December 2026 the film of a long chat dropped frames, four
 * checks behind the one that had taken the clock of the context they all shared.
 */
export async function takeClock(page, options) {
  const context = page.context();
  const shared = () => {
    throw new Error(
      "A page shares a context whose clock was taken: give it one of its own (clock.mjs)",
    );
  };
  if (context.pages().length > 1) shared();
  context.on("page", shared);
  await page.clock.install(options);
}
