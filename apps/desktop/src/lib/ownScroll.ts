/** So long after a key, a turn of the wheel or a finger an ask for a place would hold it back. */
const LATELY_MS = 250;

/**
 * No browser scrolls longer for one key, and no jump waits longer: what still moves the log then is
 * something else.
 */
const AT_MOST_MS = 1000;

/**
 * The log is at rest so long after the browser said that it is done. It says so of every place the
 * page writes as well, and a scroll that is under way moves the log again before this has passed.
 */
const SAID_MS = 20;

/**
 * It is at rest too when nothing has moved it for so long: a browser may not say that it is done,
 * and a key at an end moves nothing. A busy computer begins late, so it has some frames for it.
 */
const STILL_MS = 150;
const STILL_FRAMES = 4;

/**
 * The browser's own scroll of a log, for a key, the wheel or a finger, and the page's jumps beside
 * it. Chromium takes about 150 ms for a key's, and a place written meanwhile does not end it: what
 * is left of the way goes on from the new place. End pressed just after PageUp stopped most of a
 * page short of the end, and did not follow it. So a jump waits until the log is at rest and is then
 * made in one step. Most of the time it is at rest, and the jump is made at once.
 */
export class OwnScroll {
  readonly #log: { readonly current: HTMLElement | null };
  /** When its reader last set it going, and where it stood then. */
  #stirred = Number.NEGATIVE_INFINITY;
  #from = 0;
  /** Whether its reader has hold of the scroll bar. */
  #held = false;
  /** When it was last heard of, and where the browser said that it is done, if that came last. */
  #heard = Number.NEGATIVE_INFINITY;
  #done: number | null = null;
  /** The jump that waits. */
  #jump: (() => void) | null = null;
  #frame = 0;

  constructor(log: { readonly current: HTMLElement | null }) {
    this.#log = log;
  }

  /** A key, a turn of the wheel or a finger: the browser scrolls now. */
  stir(): void {
    this.#stirred = performance.now();
    this.#heard = this.#stirred;
    this.#from = this.#top;
    this.#done = null;
  }

  /** A press on its scroll bar: the reader moves it until they let go, and stands still between. */
  hold(): void {
    this.stir();
    this.#held = true;
  }

  /** The press is over, or was: what a reader does next says so too if the browser did not. */
  letGo(): void {
    this.#held = false;
  }

  /** A `scroll` event. Chromium sends the one of the last step after it has said that it is done. */
  moved(): void {
    if (this.#top === this.#done) return;
    this.#heard = performance.now();
    this.#done = null;
  }

  /** A `scrollend` event. Where the log was set going it is of a place from before. */
  ended(): void {
    this.#heard = performance.now();
    this.#done = this.#top === this.#from ? null : this.#top;
  }

  /** Whether its reader moves it. A trackpad goes on for a moment after the fingers are gone. */
  get lately(): boolean {
    return this.#held || performance.now() - this.#stirred <= LATELY_MS;
  }

  /**
   * Before the page moves the log in steps of its own: a jump that still waits is left out, and a
   * scroll that is over is forgotten. What the browser says of the first step would have the next
   * one wait.
   */
  settle(): void {
    this.drop();
    if (this.#still) this.#stirred = Number.NEGATIVE_INFINITY;
  }

  /** Makes a jump as soon as the log is at rest, in place of one that still waits. */
  jump(make: () => void): void {
    this.drop();
    const asked = performance.now();
    if (asked - this.#stirred > AT_MOST_MS) {
      make();
      return;
    }
    this.#jump = make;
    let frames = 0;
    const look = (): void => {
      frames += 1;
      const rests = this.#still && (this.#done !== null || frames >= STILL_FRAMES);
      if (rests || performance.now() - asked >= AT_MOST_MS) this.hurry();
      else this.#frame = requestAnimationFrame(look);
    };
    this.#frame = requestAnimationFrame(look);
  }

  /**
   * Makes a jump that still waits now, at rest or not, and says whether there was one: what its
   * reader does next goes on from the place they had asked for.
   */
  hurry(): boolean {
    const jump = this.#jump;
    if (jump === null) return false;
    this.drop();
    this.#stirred = Number.NEGATIVE_INFINITY;
    jump();
    return true;
  }

  /**
   * What its reader does while a jump still waits goes on from the place they had asked for: it is
   * made right after the jump, in the same step. Says whether there is one.
   */
  goOn(make: () => void): boolean {
    const jump = this.#jump;
    if (jump === null) return false;
    this.#jump = () => {
      jump();
      make();
    };
    return true;
  }

  /** Leaves out a jump that still waits. */
  drop(): void {
    this.#jump = null;
    cancelAnimationFrame(this.#frame);
  }

  /** Whether nothing has moved it for long enough. */
  get #still(): boolean {
    return performance.now() - this.#heard >= (this.#done === null ? STILL_MS : SAID_MS);
  }

  get #top(): number {
    return this.#log.current?.scrollTop ?? 0;
  }
}
