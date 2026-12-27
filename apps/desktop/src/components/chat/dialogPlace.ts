import type { RefObject } from "react";
import { send } from "../../lib/send";
import { roomTiming } from "../MakeRoom";

/** What a dialog keeps clear of the window's edges, as its height does (shell.css). */
const MARGIN = 16;
/** What it grows or shrinks by when it takes a step. A line more in a field is less. */
const STEP = 28;
/** It keeps its height for this long before it goes down: a step is often short for a frame or two. */
const LULL_MS = 100;
/** What a frame counts for in that at most, however late it came. */
const FRAME_MS = 25;

/**
 * Where a dialog stands for as long as it is open. It opens in the middle of the window and holds
 * its top from then on: an error, a field or a preview comes under what was there, so the title, the
 * close button and what was just pressed stay where they are. It goes up only once there is no more
 * room under it. One that changes a lot goes in steps (`.g-dialog-stepped`): it opens near the
 * window's top, where there is room for each of them.
 *
 * Its foot glides to where a step puts it, and its buttons go with it. That is a height on its way,
 * the one there is in the app: the dialog is laid out by itself over the window, what it holds keeps
 * its places, and a clip would have cut its corners and its shadow off meanwhile.
 *
 * A page over the window is the same (OverlayPanel.tsx): its top is where its style puts it.
 */
export class DialogPlace {
  #height = 0;
  #top = 0;
  #way: Animation | null = null;
  /** Whether a frame with the dialog in it has been painted. Before that nobody saw a height to leave. */
  #seen = false;

  /**
   * `stands` is told whenever the dialog stands at its height, before it is sent there: a part that
   * shares that height (a terminal's well) keeps the size it arrives at.
   */
  constructor(
    private readonly dialog: RefObject<HTMLElement | null>,
    private readonly stands: () => void = () => {},
  ) {}

  /** As it is shown, and whenever the window has another size: where its style puts it. */
  readonly settle = (): void => {
    const node = this.dialog.current;
    if (!node) return;
    this.#arrive(node);
    this.#height = node.offsetHeight;
    if (this.#height === 0) return;
    if (!stepped(node)) node.style.marginTop = "";
    this.#top = node.offsetTop;
    if (!stepped(node)) node.style.marginTop = `${this.#top}px`;
    // The next frame paints it, and the one after that begins once it has.
    if (!this.#seen)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          this.#seen = true;
        }),
      );
  };

  /** As what it holds changes size. */
  readonly changed = (): void => {
    const node = this.dialog.current;
    if (!node || this.#height === 0 || node.offsetHeight === 0) return;
    const from = this.#way
      ? { height: node.offsetHeight, top: node.offsetTop }
      : { height: this.#height, top: this.#top };
    this.#arrive(node);
    const height = node.offsetHeight;
    this.#height = height;
    if (!stepped(node)) {
      const lowest = Math.max(MARGIN, window.innerHeight - MARGIN - height);
      if (this.#top > lowest) {
        this.#top = lowest;
        node.style.marginTop = `${lowest}px`;
      }
    }
    this.stands();
    const timing = roomTiming();
    if (!timing || !this.#seen || Math.abs(height - from.height) < STEP) return;
    const { duration, easing } = timing.way;
    // Where all of it fits, it does not scroll on the way there either: a bar would come and go.
    const body = node.querySelector(":scope > :is(.g-dialog-body, .overlay-page)");
    const whole = body !== null && body.scrollHeight <= body.clientHeight;
    node.setAttribute("data-gliding", whole ? "whole" : "");
    const at = (height: number, top: number) =>
      from.top === this.#top
        ? { height: `${height}px` }
        : { height: `${height}px`, marginTop: `${top}px` };
    const way = send(node, [at(from.height, from.top), at(height, this.#top)], {
      duration,
      easing,
    });
    this.#way = way;
    if (height < from.height) {
      way.playbackRate = 0;
      this.#setOff(way, LULL_MS, performance.now());
    }
    way.finished.then(
      () => {
        if (this.#way === way) this.#arrive(node);
      },
      () => {},
    );
  };

  /**
   * A way down stands at its beginning until the lull is over, and the lull is counted in frames. On
   * a computer that stood still meanwhile the time alone is long over in the next frame, with what
   * the step is waiting for still to come: the dialog went down in it and up again.
   */
  #setOff(way: Animation, left: number, before: number): void {
    requestAnimationFrame((now) => {
      if (this.#way !== way) return;
      const still = left - Math.min(now - before, FRAME_MS);
      if (still > 0) this.#setOff(way, still, now);
      else way.playbackRate = 1;
    });
  }

  /** At the height its content gives it, wherever it was on its way. */
  #arrive(node: HTMLElement): void {
    this.#way?.cancel();
    this.#way = null;
    node.removeAttribute("data-gliding");
  }
}

/** Its style puts its top where it is, near the window's, and nothing moves it. */
function stepped(node: HTMLElement): boolean {
  return node.localName !== "dialog" || node.classList.contains("g-dialog-stepped");
}
