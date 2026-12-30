import AxeBuilder from "@axe-core/playwright";

/**
 * Whether nothing on the page is on a way that has an end: what turns or breathes for ever may be, and
 * so may what stands in a closed part, for Firefox never ends that.
 *
 * Playwright asks at once and from then on in every frame that is drawn, and only an answer given in a
 * frame counts. Between two frames WebKit already says that a motion is over while its colours are still
 * those of the last frame, halfway, and where it runs for the first time the next one can take seconds:
 * up to nine on GitHub's machines (29 December 2026).
 */
const stands = (asked) => {
  const drawn = asked.before;
  asked.before = true;
  const ends = ({ playState, effect }) =>
    playState === "running" &&
    effect?.getTiming().iterations !== Infinity &&
    effect?.target?.checkVisibility?.() !== false;
  return drawn && !document.getAnimations().some(ends);
};

/** Sheets fade in, and controls settle their colours: until that is over. */
export const settled = (page, options) => page.waitForFunction(stands, { before: false }, options);

/** What an audit gives a page to come to rest. Where answers stream in, it never quite does. */
const REST_MS = 5000;
/** How often a page is looked at before something is called wrong with it. */
const LOOKS = 3;

/**
 * Axe, once the page stands. What fades in has other colours on its way there, which nobody is left
 * with, and a busy computer is still at it when a check comes to its audit: now and then that failed
 * the tour's card, for a contrast it has for a tenth of a second. And something else may just begin to
 * come in while axe looks. So a page with something wrong is looked at again: a fault is still there
 * when the page has come to rest, and what was only on its way is not.
 */
export default class Audit extends AxeBuilder {
  #rest;

  /** A page that comes to rest in a way of its own says so with `rest`. */
  constructor({ rest, ...given }) {
    super(given);
    this.#rest = rest ?? (() => settled(given.page, { timeout: REST_MS }));
  }

  async analyze() {
    for (let look = 1; ; look += 1) {
      await this.#rest().catch(() => {});
      const found = await super.analyze();
      if (found.violations.length === 0 || look === LOOKS) return found;
    }
  }
}
