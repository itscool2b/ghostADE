import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import { frameClock } from "../frameClock";
import { usePrefersReducedMotion } from "../motion";
import {
  GHOST_TRICKS,
  type GhostLife,
  type GhostMoment,
  type GhostMood,
  type GhostStance,
  type GhostTrick,
  ghostLife,
} from "./ghostLife";
import type { GhostMagic } from "./ghostMagic";
import {
  GHOST_LAYERS,
  GHOST_MIDDLE,
  GHOST_REST,
  type GhostParts,
  ghostParts,
  type Pair,
} from "./ghostPose";
import { LOGO_LINE_PATHS, LOGO_VIEWBOX } from "./logoPaths";

export interface GhostHandle {
  /** Looks at something on the page, or a point in the window, for so many seconds. */
  watch(target: Element | { readonly x: number; readonly y: number }, seconds: number): void;
  /** Carried through the window at this speed, in pixels a second. Zero once it is there. */
  carry(across: number, down: number): void;
  /** Faces right (1), as the logo does, or left (-1). It turns round, or already has with `now`. */
  face(way: 1 | -1, now?: boolean): void;
  /** Set down where it was going. */
  land(): void;
  /** Glad for a moment. */
  cheer(): void;
  /** Its magic twirl: twice round in a ribbon of its own, throwing off stars. */
  twirl(): Promise<void>;
  /** Twirls out of the air in a burst of stars, and is gone until it appears. Or at once. */
  vanish(quietly?: boolean): Promise<void>;
  /** Pops back into the air in a burst of stars, wherever it stands by then. Or is just there. */
  appear(quietly?: boolean): Promise<void>;
  /** How it hangs in the air as it was last drawn, for what keeps to it, as its trail does. */
  stance(): GhostStance;
}

export interface GhostProps {
  readonly className?: string;
  /** What it is up to. Default `idle`. */
  readonly mood?: GhostMood;
  /**
   * Its eyes follow the pointer: anywhere in the window, or with `near` only over the closest
   * element marked `data-ghost-near`, for a ghost at the edge of someone's work.
   */
  readonly look?: boolean | "near";
  /**
   * It only looks and blinks, costs nothing in between, and holds still for a moment after a press
   * or a key, so what was asked for goes first: for one that is always on screen.
   */
  readonly calm?: boolean;
  /** The small logo's eyes, further apart, for a ghost that stands where the small logo was. */
  readonly small?: boolean;
  /** The logo standing still, for a place that has no room for a loop. */
  readonly still?: boolean;
  readonly ref?: Ref<GhostHandle>;
}

/** How the logo itself hangs in the air. */
const UPRIGHT: GhostStance = { x: 0, y: 0, lean: 0, wide: 1, tall: 1 };
/** Every other frame will do while nothing quick goes on: at rest it moves a fraction of a pixel. */
const EASY = 1 / 31;
/** How long after the pointer last moved it still looks there, in ms. */
const HELD = 4000;
/** How long after a press or a key a calm one holds still, in ms: about what a page takes to change. */
const MANNERS = 400;

let born = 0;

const stand = ({ x, y, lean, wide, tall }: GhostStance): string =>
  `translate(${(GHOST_MIDDLE[0] + x).toFixed(1)} ${(GHOST_MIDDLE[1] + y).toFixed(1)}) ` +
  `rotate(${lean.toFixed(2)}) scale(${wide.toFixed(4)} ${tall.toFixed(4)}) ` +
  `translate(${-GHOST_MIDDLE[0]} ${-GHOST_MIDDLE[1]})`;

/** The logo as it stands, for the markup and for a ghost that has been left. */
const UP = [ghostParts(GHOST_REST), ghostParts(GHOST_REST, true)] as const;
/** And with its eyes shut, for one that sleeps and does not move. */
const SHUT = { ...GHOST_REST, glad: -1 };
const DOWN = [ghostParts(SHUT), ghostParts(SHUT, true)] as const;

/**
 * The Ghost logo, alive: the same shapes in the same colours, which float, ripple, blink and look
 * about, lean into a flight and land (ghostLife.ts says how, ghostPose.ts draws it), the cap on its
 * head all the while. Always decorative: whatever shows it says the app's name in words.
 *
 * The markup holds the logo, whole. Where motion is welcome the shared frame clock moves it from
 * there while it is on screen and the page is showing; otherwise that is what stands, with its eyes
 * shut if it is asleep. On a window the processor paints (`data-paint="cpu"`) it only looks and
 * blinks.
 *
 * Asked to, it does its magic (`twirl`, `vanish`, `appear` of its handle), each answering once it
 * is over. Without motion they answer at once and nothing happens, so nobody waits for one.
 */
export function Ghost({
  className,
  mood = "idle",
  look = false,
  calm = false,
  small = false,
  still = false,
  ref,
}: GhostProps) {
  const svg = useRef<SVGSVGElement>(null);
  const live = useRef<ReturnType<typeof haunt>>(undefined);
  const reduced = usePrefersReducedMotion();
  const moods = useRef(mood);
  moods.current = mood;
  // One that moves falls asleep by itself, and its markup stays as it is.
  const stands = (mood === "asleep" && (reduced || still) ? DOWN : UP)[small ? 1 : 0];
  const left = useRef(stands);
  left.current = stands;
  useImperativeHandle(ref, () => ({
    watch: (target, seconds) => live.current?.watch(target, seconds),
    carry: (across, down) => live.current?.carry(across, down),
    face: (way, now) => live.current?.tell((life) => life.face(way, now)),
    land: () => live.current?.tell((life) => life.land()),
    cheer: () => live.current?.tell((life) => life.cheer()),
    twirl: async () => live.current?.trick("twirl"),
    vanish: async (quietly) => live.current?.trick("vanish", quietly),
    appear: async (quietly) => live.current?.trick("appear", quietly),
    stance: () => live.current?.stance() ?? UPRIGHT,
  }));
  useEffect(() => {
    const node = svg.current;
    if (!node || reduced || still || typeof IntersectionObserver === "undefined") return;
    const ghost = haunt(node, { look, calm, small });
    ghost.tell((life) => life.mood(moods.current));
    live.current = ghost;
    return () => {
      live.current = undefined;
      ghost.leave(left.current);
    };
  }, [look, calm, small, still, reduced]);
  useEffect(() => live.current?.tell((life) => life.mood(mood)), [mood]);
  return (
    <svg
      ref={svg}
      className={className ? `g-ghost ${className}` : "g-ghost"}
      viewBox={`0 0 ${LOGO_VIEWBOX[0]} ${LOGO_VIEWBOX[1]}`}
      aria-hidden="true"
      focusable="false"
    >
      <g className="g-ghost-whole">
        {GHOST_LAYERS.map(([layer, part]) => (
          <path key={layer} className={`g-ghost-${part}`} d={stands[layer]} />
        ))}
      </g>
    </svg>
  );
}

/**
 * The ghost in one line, each of its strokes a path one long, so a stylesheet can have it draw itself
 * (`stroke-dashoffset`): the ghost, its cap and what is on that, and the eyes. Under a `Ghost` in the
 * same cell it is the drawing the ghost then fills.
 */
export function GhostLine({ className }: { readonly className?: string }) {
  return (
    <svg
      className={className ? `g-ghost g-ghost-line ${className}` : "g-ghost g-ghost-line"}
      viewBox={`0 0 ${LOGO_VIEWBOX[0]} ${LOGO_VIEWBOX[1]}`}
      aria-hidden="true"
      focusable="false"
    >
      {LOGO_LINE_PATHS.map((d) => (
        <path key={d} d={d} pathLength={1} />
      ))}
    </svg>
  );
}

const SVG = "http://www.w3.org/2000/svg";

/** What flies about the ghost, in paths of its own that are only there while there is any. */
function halo(ghost: SVGElement) {
  let layers: readonly SVGPathElement[] = [];
  const layer = (name: string) => {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("class", name);
    return path;
  };
  return (magic: GhostMagic | null) => {
    if (!magic) {
      for (const path of layers) path.remove();
      layers = [];
      return;
    }
    if (!layers.length) {
      layers = [layer("g-ghost-deep"), layer("g-ghost-stars"), layer("g-ghost-deep")];
      ghost.before(layers[0] as SVGPathElement, layers[1] as SVGPathElement);
      ghost.after(layers[2] as SVGPathElement);
    }
    [magic.behind, magic.stars, magic.before].forEach((d, i) => {
      layers[i]?.setAttribute("d", d);
    });
  };
}

const boxes = new WeakMap<Element, { readonly box: DOMRect; readonly until: number }>();

/**
 * Where something is in the window, as of a few frames ago. To ask makes the browser lay the page
 * out there and then, and in a crowd every ghost would ask twice a frame. Their eyes do not mind.
 */
function boxOf(element: Element) {
  const now = performance.now();
  const known = boxes.get(element);
  if (known && now < known.until) return known.box;
  const box = element.getBoundingClientRect();
  boxes.set(element, { box, until: now + 80 });
  return box;
}

let asked = Number.NEGATIVE_INFINITY;
let hears = false;

/** Hears when somebody presses something, once for every ghost in the window. */
function hear() {
  if (hears) return;
  hears = true;
  const note = () => {
    asked = performance.now();
  };
  for (const kind of ["pointerdown", "keydown"])
    window.addEventListener(kind, note, { capture: true, passive: true });
}

/** Moves in: draws the ghost in `node` from the frame clock until it leaves. */
function haunt(
  node: SVGSVGElement,
  { look, calm, small }: { look: boolean | "near"; calm: boolean; small: boolean },
) {
  const whole = node.querySelector(".g-ghost-whole") as SVGGElement;
  const magic = halo(whole);
  born += 1;
  const life: GhostLife = ghostLife(born);
  life.calm(calm || document.documentElement.dataset.paint === "cpu");
  let pointer: { x: number; y: number; until: number } | undefined;
  let watched: { target: Element | { x: number; y: number }; until: number } | undefined;
  let last = 0;
  let quick = true;
  let busy = false;
  let onScreen = false;
  const drawn: Partial<Record<keyof GhostParts, string>> = {};
  let stood = "";
  let hangs = UPRIGHT;
  let unsubscribe: (() => void) | undefined;
  let nap: ReturnType<typeof setTimeout> | undefined;

  /** Where a point in the window is from its face, from -1 to 1 each way. */
  const from = (x: number, y: number): Pair => {
    const box = boxOf(node);
    // A full look at about a third of the window away; further than that looks the same.
    const reach = Math.max(240, window.innerWidth / 3);
    return [
      (x - box.left - box.width * 0.73) / reach,
      ((y - box.top - box.height * 0.36) / reach) * 1.3,
    ];
  };
  const interest = (now: number): Pair | null => {
    if (watched && now < watched.until) {
      const { target } = watched;
      if (!(target instanceof Element)) return from(target.x, target.y);
      const box = boxOf(target);
      return from(box.left + box.width / 2, box.top + box.height / 2);
    }
    if (pointer && now < pointer.until) return from(pointer.x, pointer.y);
    return null;
  };

  /** Most of it stands still most of the time, and what has not changed is not written again. */
  const paint = (parts: GhostParts) => {
    GHOST_LAYERS.forEach(([layer], i) => {
      if (parts[layer] === drawn[layer]) return;
      whole.children[i]?.setAttribute("d", parts[layer]);
      drawn[layer] = parts[layer];
    });
  };
  const draw = (moment: GhostMoment) => {
    paint(ghostParts(moment.pose, small));
    hangs = moment.stance;
    const stance = stand(hangs);
    if (stance !== stood) {
      whole.setAttribute("transform", stance);
      stood = stance;
    }
    whole.toggleAttribute("hidden", moment.gone);
    magic(moment.magic);
  };
  if (calm) hear();
  const frame = (time: number) => {
    // Its eyes can wait until the page has answered a press. A blink or a trick runs to its end.
    if (calm && !busy && performance.now() < asked + MANNERS) {
      last = time;
      return;
    }
    const passed = (time - last) / 1000;
    if (!quick && passed < EASY) return;
    last = time;
    life.look(interest(performance.now()));
    const moment = life.step(passed);
    quick = moment.quick;
    busy = moment.busy;
    draw(moment);
    // Nothing will change for a while: it leaves the clock until then, unless it is spoken to.
    if (moment.rest > 0.1) {
      unsubscribe?.();
      unsubscribe = undefined;
      nap = setTimeout(() => {
        life.skip(moment.rest);
        reconcile();
      }, moment.rest * 1000);
    }
  };
  const reconcile = () => {
    clearTimeout(nap);
    if (onScreen && !document.hidden) {
      if (!unsubscribe) last = performance.now();
      unsubscribe ??= frameClock().subscribe(frame);
    } else {
      unsubscribe?.();
      unsubscribe = undefined;
      // A trick nobody sees the end of is over. Its clock stands still here, and one that had twirled
      // half way out of the air would be found like that when it is looked at again.
      if (life.settle()) draw(life.step(0));
    }
  };
  const observer = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1]?.isIntersecting ?? false;
    reconcile();
  });
  observer.observe(node);
  document.addEventListener("visibilitychange", reconcile);
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    pointer = { x: event.clientX, y: event.clientY, until: performance.now() + HELD };
    if (!unsubscribe) reconcile();
  };
  const onLeave = () => {
    pointer = undefined;
  };
  const seen: HTMLElement | Window | null =
    look === "near" ? node.closest<HTMLElement>("[data-ghost-near]") : look ? window : null;
  seen?.addEventListener("pointermove", onMove as EventListener, { passive: true });
  seen?.addEventListener("pointerleave", onLeave);

  const tell = (words: (life: GhostLife) => void) => {
    words(life);
    reconcile();
  };
  return {
    stance: () => hangs,
    /** Tells it something, waking it if it was at rest. */
    tell,
    /** Has it do a trick, and answers once that is over. Unseen, it is over at once. */
    trick: (name: GhostTrick, quietly = false): Promise<void> => {
      const unseen = quietly || !onScreen || document.hidden;
      tell((life) => (name === "twirl" ? !unseen && life.twirl() : life[name](unseen)));
      if (!unseen) return new Promise((over) => setTimeout(over, GHOST_TRICKS[name] * 1000));
      whole.toggleAttribute("hidden", name === "vanish");
      return Promise.resolve();
    },
    watch: (target: Element | { x: number; y: number }, seconds: number) => {
      watched = { target, until: performance.now() + seconds * 1000 };
      reconcile();
    },
    carry: (across: number, down: number) => {
      const width = Math.max(1, node.getBoundingClientRect().width);
      life.carry(across / width, down / width);
      reconcile();
    },
    /** Stops, and leaves the logo standing as its markup has it. */
    leave: (stands: GhostParts) => {
      onScreen = false;
      reconcile();
      observer.disconnect();
      document.removeEventListener("visibilitychange", reconcile);
      seen?.removeEventListener("pointermove", onMove as EventListener);
      seen?.removeEventListener("pointerleave", onLeave);
      paint(stands);
      whole.removeAttribute("transform");
      whole.removeAttribute("hidden");
      magic(null);
    },
  };
}
