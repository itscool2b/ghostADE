/**
 * The row of windows under the agents' names (Agents.tsx): one element, moved by one transform. It
 * goes round, so there is always a window on both sides of the one in the middle, and the way from
 * any window to any other is never longer than half of them. It rests where its stylesheet puts it
 * for `--at`, and everything on the way there is an animation that ends exactly on that place, so
 * nothing has to be put right once it has landed.
 */

/** By itself it sets off gently (--s-camera); after a hand it answers at once (--s-glide). */
const CAMERA = "cubic-bezier(0.5, 0, 0.12, 1)";
const GLIDE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** How long the next window takes to come, and what each one further adds, in ms. */
const STEP_MS = 800;
const MORE_MS = 110;
/** By itself it takes its time, and after a flick it is moving already. */
const OWN_MS = 1000;
const FLICK_MS = 560;
/** How much faster it finishes the way it is on when it is wanted somewhere else. */
const HURRY = 3;
/** How far sideways a finger or a pressed pointer goes before the row follows it, in px. */
const SLACK = 6;
/** Let go of faster than this, in px a ms, it goes on to the next window however short the way. */
const FLUNG = 0.25;
/** How much of a hand's way says how fast it was, in ms. */
const RECENT_MS = 100;
/** How far a trackpad is swiped before the next window comes, in px, and how long that swipe lasts. */
const SWEPT = 40;
const SWIPE_MS = 420;
/**
 * A wheel that has been still for this long, in ms, begins anew. One that then goes on weaker than it
 * was has only been held up by a busy page, unless it has been still for the longer time.
 */
const STILL_MS = 120;
const LONG_STILL_MS = 360;

export interface Reel {
  /** Brings a window to the middle once what is moving has come to rest. A hand on the row goes first. */
  go(to: number, how?: { itself?: boolean }): void;
  /** Stands still where it belongs, now: the room has changed. */
  settle(): void;
  /** Takes its hands off the row. */
  leave(): void;
}

/**
 * `room` is what the row runs through and `first` the window in the middle of it. `calm` says that
 * nobody wants to see it move, `held` hears a hand take hold of it and let go, and `picked` which
 * window it was let go at, swiped to or pressed on.
 */
export function reel(
  room: HTMLElement,
  row: HTMLElement,
  first: number,
  on: { calm(): boolean; held(is: boolean): void; picked(at: number): void },
): Reel {
  const windows = Array.from(row.children).filter((node) => node instanceof HTMLElement);
  const count = windows.length;
  /** The place in the middle. A row that goes round has a place before the first and one after the last. */
  let at = first;
  let flight: Animation | undefined;
  /** Where it is wanted once it has landed. */
  let next: { to: number; itself: boolean } | undefined;
  /** The window asked for last, which may still be on its way or not here yet. */
  let asked = first;

  const windowAt = (place: number) => ((place % count) + count) % count;
  const step = () => (windows[1]?.offsetLeft ?? 0) - (windows[0]?.offsetLeft ?? 0);
  /** How many windows show at each side of the one in the middle. */
  const beside = () => {
    const free = (room.clientWidth - (windows[0]?.offsetWidth ?? 0)) / 2;
    return Math.max(1, Math.ceil(free / (step() || 1)));
  };
  /** Every window in the place it has when the row's places begin at `from`. */
  let laid = Number.NaN;
  const lay = (from: number) => {
    if (from === laid) return;
    laid = from;
    for (const [index, each] of windows.entries()) {
      const round = (from + windowAt(index - from) - index) / count;
      each.style.translate = round ? `calc(var(--step) * ${round * count}) 0` : "none";
    }
  };
  const rest = (place: number) => {
    at = place;
    row.style.setProperty("--at", String(place));
  };
  /** Where the row is, in px. */
  const now = () => new DOMMatrixReadOnly(getComputedStyle(row).transform).m41;
  /** As many windows at each side of the one in the middle as there are. */
  const spread = (middle: number) => lay(Math.round(middle) - Math.floor(count / 2));
  let frame = 0;
  /**
   * On a way so long, or a screen so wide, that nine windows do not fill it from end to end, those
   * that have left at one side come round to the other while the row is moving.
   */
  const along = () => {
    spread(-now() / (step() || 1));
    frame = requestAnimationFrame(along);
  };
  const halt = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (flight) flight.onfinish = null;
    flight?.cancel();
    flight = undefined;
  };
  /** Slides from a place, in px, to the one it now rests at. */
  const slide = (from: number, duration: number, easing: string) => {
    flight = row.animate(
      [{ transform: `translateX(${from}px)` }, { transform: `translateX(${-at * step()}px)` }],
      { duration, easing },
    );
    flight.onfinish = () => {
      flight = undefined;
      if (frame) {
        halt();
        spread(at);
      }
      const then = next;
      next = undefined;
      if (then) go(then.to, then);
    };
  };

  const go = (to: number, { itself = false }: { itself?: boolean } = {}) => {
    if (dragging) return;
    asked = to;
    if (flight) {
      next = to === windowAt(at) ? undefined : { to, itself };
      if (next) flight.updatePlaybackRate(HURRY);
      return;
    }
    const from = windowAt(at);
    if (to === from) return;
    // The shorter way round.
    const ahead = windowAt(to - from);
    const steps = ahead * 2 > count ? ahead - count : ahead;
    if (on.calm() || !row.animate) {
      spread(to);
      rest(to);
      return;
    }
    const wide = beside();
    const all = Math.abs(steps) + 2 * wide + 1 <= count;
    if (all) lay(Math.min(from, from + steps) - wide);
    rest(from + steps);
    const ms = (itself ? OWN_MS : STEP_MS) + (Math.abs(steps) - 1) * MORE_MS;
    slide(-from * step(), ms, itself ? CAMERA : GLIDE);
    if (!all) along();
  };

  /** Where the hand took hold, where the row was then, and where the hand was of late. */
  let hold: { id: number; x: number; y: number; from: number; moves: [number, number][] } | null =
    null;
  let dragging = false;

  const recent = (moves: [number, number][], now: number) =>
    moves.filter(([time]) => now - time < RECENT_MS);
  const take = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return;
    hold = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: 0,
      moves: [[event.timeStamp, event.clientX]],
    };
  };
  const follow = (event: PointerEvent) => {
    if (!hold || event.pointerId !== hold.id) return;
    const by = event.clientX - hold.x;
    if (!dragging) {
      if (Math.abs(by) < SLACK || Math.abs(by) < Math.abs(event.clientY - hold.y)) return;
      hold.from = now();
      hold.x = event.clientX;
      next = undefined;
      halt();
      dragging = true;
      room.setPointerCapture(hold.id);
      room.toggleAttribute("data-dragged", true);
      on.held(true);
    }
    hold.moves = [...recent(hold.moves, event.timeStamp), [event.timeStamp, event.clientX]];
    const place = hold.from + event.clientX - hold.x;
    spread(-place / step());
    row.style.transform = `translateX(${place}px)`;
  };
  const drop = (event: PointerEvent) => {
    if (!hold || event.pointerId !== hold.id) return;
    const { moves } = hold;
    hold = null;
    if (!dragging) return;
    dragging = false;
    dropped = event.timeStamp;
    room.toggleAttribute("data-dragged", false);
    const from = now();
    const [then, was] = recent(moves, event.timeStamp)[0] ?? [event.timeStamp, event.clientX];
    const speed = (event.clientX - was) / Math.max(1, event.timeStamp - then);
    const flung = event.type === "pointerup" && Math.abs(speed) > FLUNG;
    // On in the way of the flick, or to whichever window is nearest.
    const place = -from / step();
    const to = flung ? (speed < 0 ? Math.ceil(place) : Math.floor(place)) : Math.round(place);
    row.style.transform = "";
    rest(to);
    asked = windowAt(to);
    if (!on.calm()) slide(from, FLICK_MS, GLIDE);
    on.held(false);
    on.picked(asked);
  };
  let dropped = Number.NEGATIVE_INFINITY;
  /**
   * A press on a window picks it. Without scripts it does so as the label of a radio; a browser
   * would then go to that radio, up among the names, and take the page and the arrow keys with it.
   * What a hand has just let go of is not what it pressed.
   */
  const pressed = (event: MouseEvent) => {
    const index = windows.findIndex((each) => each.contains(event.target as Node));
    if (index < 0) return;
    event.preventDefault();
    if (event.timeStamp - dropped > 60) on.picked(index);
  };

  /**
   * A swipe on a trackpad is a wheel that turns sideways, on and on after the fingers have left it.
   * Each brings one window: what follows belongs to it for as long as it only gets weaker.
   */
  const swipe = { by: 0, last: Number.NEGATIVE_INFINITY, until: 0, weakest: 0, spent: false };
  const sweep = (event: WheelEvent) => {
    const { deltaX, timeStamp: time } = event;
    const strength = Math.abs(deltaX);
    if (strength <= Math.abs(event.deltaY)) return;
    // Nor is it a way back to the page before this one.
    event.preventDefault();
    const since = time - swipe.last;
    const still = since > (strength < swipe.weakest ? LONG_STILL_MS : STILL_MS);
    swipe.last = time;
    if (swipe.spent) {
      const more = strength > swipe.weakest * 2 + 8;
      swipe.weakest = time < swipe.until ? strength : Math.min(swipe.weakest, strength);
      if (time < swipe.until || !(still || more)) return;
    }
    if (still || swipe.spent) swipe.by = 0;
    swipe.spent = false;
    swipe.by += deltaX;
    if (Math.abs(swipe.by) < SWEPT || dragging) return;
    Object.assign(swipe, { spent: true, weakest: strength, until: time + SWIPE_MS });
    asked = windowAt(asked + Math.sign(swipe.by));
    on.picked(asked);
  };

  spread(at);
  rest(at);
  room.addEventListener("wheel", sweep, { passive: false });
  room.addEventListener("pointerdown", take);
  room.addEventListener("pointermove", follow);
  room.addEventListener("pointerup", drop);
  room.addEventListener("pointercancel", drop);
  room.addEventListener("click", pressed);
  return {
    go,
    settle: () => {
      const then = next;
      next = undefined;
      halt();
      if (then) rest(then.to);
      spread(at);
    },
    leave: () => {
      halt();
      room.removeEventListener("wheel", sweep);
      room.removeEventListener("pointerdown", take);
      room.removeEventListener("pointermove", follow);
      room.removeEventListener("pointerup", drop);
      room.removeEventListener("pointercancel", drop);
      room.removeEventListener("click", pressed);
      row.style.removeProperty("--at");
      row.style.transform = "";
      for (const each of windows) each.style.translate = "";
    },
  };
}
