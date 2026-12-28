import AxeBuilder from "@axe-core/playwright";

/** Whether nothing on the page is on a way that has an end: what turns or breathes for ever may. */
const stands = () =>
  document
    .getAnimations()
    .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity);

/** Sheets fade in, and controls settle their colours: until that is over. */
export const settled = (page) => page.waitForFunction(stands);

/** What an audit gives a page to come to rest. Where answers stream in, it never quite does. */
const REST_MS = 5000;

/**
 * Axe, once the page stands. What fades in has other colours on its way there, which nobody is left
 * with, and a busy computer is still at it when a check comes to its audit: until 27 December 2026
 * that failed the tour's card now and then, for a contrast it has for a tenth of a second.
 */
export default class Audit extends AxeBuilder {
  #page;

  constructor(given) {
    super(given);
    this.#page = given.page;
  }

  async analyze() {
    await this.#page.waitForFunction(stands, undefined, { timeout: REST_MS }).catch(() => {});
    return super.analyze();
  }
}
