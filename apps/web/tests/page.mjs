// What every check of an open page needs: asking until the answer is yes, going to a part of it, and
// seeing whether anything in it moves.
import assert from "node:assert/strict";

/** How long something that has begun may take on a slow machine, in ms. */
export const PATIENT = 8000;
/** A living ghost is drawn at least twelve times a second, so this long without one is rest. */
export const REST = 600;

/**
 * Goes to a part, or to the page's top, at once, as soon as the page stands. What takes the keyboard is
 * glided to, and a jump made before that glide is over may not hold: now and then Chromium goes on with
 * the glide and takes the page back. Where scripts are off there are no frames to wait for.
 */
const jump = (page, selector, block) =>
  page.evaluate(
    ([selector, block]) => {
      const go = () =>
        selector
          ? document.querySelector(selector).scrollIntoView({ block, behavior: "instant" })
          : window.scrollTo({ top: 0, behavior: "instant" });
      if (!document.documentElement.hasAttribute("data-ready")) return go();
      return new Promise((done) => {
        let place = window.scrollY;
        let still = 0;
        const look = () => {
          still = window.scrollY === place ? still + 1 : 0;
          place = window.scrollY;
          if (still < 3) requestAnimationFrame(look);
          else done(go());
        };
        requestAnimationFrame(look);
      });
    },
    [selector, block],
  );
export const bring = (page, selector, block = "center") => jump(page, selector, block);
export const toTop = (page) => jump(page);
/**
 * From here on this page jumps wherever it is sent. When something is in the way of a press Playwright
 * scrolls and presses again, and on a page that glides that press may come down on what it meant and be
 * let go of beside it.
 */
export const jumps = (page) =>
  page.evaluate(() => {
    document.documentElement.style.scrollBehavior = "auto";
  });

/** Asks until the answer is yes. It asks from here, so it works where scripts are off too. */
export async function eventually(page, ask, what, patient = PATIENT) {
  const end = Date.now() + patient;
  while (!(await ask())) {
    assert.ok(Date.now() < end, what);
    await page.waitForTimeout(50);
  }
}
/** Waits until the page answers yes. */
export const until = (page, ask, argument, what, patient) =>
  eventually(page, () => page.evaluate(ask, argument), what, patient);

/** A page that answers nothing any more, not even slowly. */
export class Silence extends Error {}
const SILENT = 30_000;

/** Does something with a page for as long as the page answers at all: once a second it is asked. */
export async function listened(page, work) {
  let heard = Date.now();
  let asked = false;
  let pulse;
  const silence = new Promise((_, fail) => {
    pulse = setInterval(() => {
      if (Date.now() - heard > SILENT)
        fail(new Silence(`a page answered nothing for ${SILENT / 1000} s`));
      if (asked) return;
      asked = true;
      page
        .evaluate(() => null)
        .catch(() => undefined)
        .then(() => {
          heard = Date.now();
          asked = false;
        });
    }, 1000);
  });
  try {
    return await Promise.race([work, silence]);
  } finally {
    clearInterval(pulse);
  }
}

/**
 * Gives the keyboard to something in a fold that has just been opened. A fold opens with a motion, and
 * until its first frame WebKit still holds what is in it hidden, though Playwright calls it visible
 * there. It takes no focus yet, and a key pressed then goes to the fold's own head and shuts it again.
 */
export const reached = (control) =>
  eventually(
    control.page(),
    () =>
      control.evaluate((el) => {
        el.focus();
        return document.activeElement === el;
      }),
    "what stands in an open fold takes the keyboard",
  );

/**
 * Loaded and decoded. WebKit refuses a decode asked for before a lazy picture starts to load, and
 * gives one up when it throws the picture out of its memory meanwhile: then it is asked again. Where
 * scripts are off Playwright's Firefox never answers one: there a loaded picture will do.
 */
export async function decoded(photo) {
  const picture = await photo.elementHandle();
  await until(photo.page(), (el) => el.complete && el.naturalWidth > 0, picture, "a picture loads");
  await until(
    photo.page(),
    (el) =>
      !document.documentElement.hasAttribute("data-ready") ||
      el.decode().then(
        () => true,
        () => false,
      ),
    picture,
    "a picture is decoded",
  );
}

/**
 * Wait for transitions and two paint frames in WebKit. Only the phone's elapsed-time bar
 * runs continuously during normal playback. It has no effect on the layout. WebKit goes on
 * listing a transition that has finished while its link stood in a closed disclosure.
 */
export async function settled(page) {
  await until(
    page,
    () =>
      document
        .getAnimations()
        .every(
          (animation) =>
            !(animation instanceof CSSTransition) ||
            animation.playState === "finished" ||
            (animation.transitionProperty === "scale" &&
              animation.effect?.target?.matches("#remote .chapter-bar i")),
        ),
    null,
    "the page settles",
  );
  await page.evaluate(
    () =>
      document.documentElement.hasAttribute("data-ready") &&
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/** Whether any of these changes one of these attributes, or any at all, within the time given. */
export const changes = (page, selector, attributeFilter, within) =>
  page.evaluate(
    ([things, attributeFilter, within]) =>
      new Promise((done) => {
        const watch = new MutationObserver(() => end(true));
        const rest = setTimeout(() => end(false), within);
        const end = (changed) => {
          watch.disconnect();
          clearTimeout(rest);
          done(changed);
        };
        for (const thing of document.querySelectorAll(things))
          watch.observe(thing, attributeFilter ? { attributeFilter } : { attributes: true });
      }),
    [selector, attributeFilter, within],
  );
/** Whether any of these lines is drawn again within the time given. */
export const redrawn = (page, selector, within) => changes(page, selector, ["d"], within);

/** Puts the page out of sight, as another tab in front of it does, or brings it back. */
export const hide = (page, hidden) =>
  page.evaluate((hidden) => {
    const state = hidden ? "hidden" : "visible";
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
