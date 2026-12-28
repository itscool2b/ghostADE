/**
 * The tour's stage: the ghost, the light on a control and the card beside it, moved together a frame
 * at a time. Tour.tsx says where to; this draws the way there. The ghost's own flight is the design
 * system's (`ghostFlier`), stepped by this frame, so everything is read once, before anything is
 * written.
 *
 * The light leads: it is on the next control before the ghost has flown there, and the card comes in
 * as the ghost does. Once they stand they follow their control wherever it goes (a pane that opens, a
 * list that grows) and cost nothing while it stays put. What a frame writes is one drawing over the
 * window and the place of two boxes, so nothing under it is laid out again.
 */
import { frameClock, type GhostFlier, type GhostHandle, ghostFlier } from "@ghost/ui/graphite";
import { OVER_BROWSER } from "../../lib/browserOcclusion";
import {
  apart,
  bowUnder,
  glide,
  type Hole,
  mistPath,
  mix,
  mixHole,
  type Point,
  type Pose,
  roundFace,
  trailPath,
  type Wake,
  wide,
} from "../../lib/tour/stand";

/** What the tour is at, read from the window as it is now. */
export interface Aim {
  readonly node: Element;
  readonly ring: Hole;
  /** The list or the pane that has to be seen as well. */
  readonly lit: Hole | null;
  /** What is lit is the browser's own page, which shows itself and not its picture. */
  readonly live: boolean;
  readonly ghost: Pose;
  /** The card's top left corner. */
  readonly card: Point;
}

export interface StageParts {
  readonly light: SVGSVGElement;
  /** The ghost's own box, at the window's top left corner. */
  readonly ghost: HTMLElement;
  /** The ghost itself, while it is alive. */
  readonly life: () => GhostHandle | null;
  /** Less motion was asked for: everything is simply where it belongs. */
  readonly still: () => boolean;
}

interface Light {
  readonly ring: Hole;
  readonly lit: Hole | null;
}

/** The light goes somewhere else while the ghost flies there, and is there by a share of the way. */
interface Turn {
  /** Where it was, or nothing: then it closes in from all round the window. */
  readonly from: Light | null;
  readonly to: () => Light;
  readonly by: number;
}

/** The share of a flight after which the light is there, and the one at which the card comes in. */
const LIGHT = 0.7;
const NEAR = 0.55;
/** How much of its way in from all round the window the light has made when its ring shows. */
const CLOSED = 0.94;
/** Before this the card of the last stop is still on its way out (tour.css), in ms. */
const OUT_MS = 130;
/** The share of the way home after which it turns to face the way the logo there does. */
const HOMEWARD = 0.6;
/** How long the trail lasts, in ms, and how wide it is for the ghost. */
const WAKE_MS = 180;
const WAKE_WIDE = 0.44;
/** How quickly what follows its control catches up with it, in seconds. */
const CHASE_S = 0.075;
/** Further than this it hops to where it now belongs, and does not slide, in px. */
const HOP = 56;
/** Nearer than this it is there, in px. */
const THERE = 0.4;

const room = () => ({ width: window.innerWidth, height: window.innerHeight });
const between = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
/** A window the processor paints: the ghost flies, and the light is simply where it belongs. */
const slow = () => document.documentElement.dataset.paint === "cpu";

export class TourStage {
  readonly #parts: StageParts;
  readonly #mist: SVGPathElement;
  readonly #trail: SVGPathElement;
  readonly #round: SVGPathElement;
  readonly #edge: SVGRectElement;
  readonly #flier: GhostFlier;
  /** The flier's steps: this stage's frame takes them, after it has looked at the window. */
  readonly #steps = new Set<(now: number) => void>();
  /** The card that stands beside the control. */
  card: HTMLElement | null = null;

  #aim: (() => Aim | null) | null = null;
  /** What the last look at the window found. */
  #aimed: Aim | null = null;
  #turn: Turn | null = null;
  /** What waits for a share of the way, and at the least until a moment. */
  #passing: { readonly at: number; readonly after: number; readonly run: () => void } | null = null;

  // As drawn.
  #light: Light | null = null;
  /** The ring round the control shows: not while the light is still wide open. */
  #ringed = false;
  #corner: Point | null = null;
  #wake: (Omit<Wake, "age"> & { readonly at: number })[] = [];

  #last = 0;
  #off: (() => void) | null = null;

  constructor(parts: StageParts) {
    this.#parts = parts;
    this.#mist = parts.light.querySelector(".tour-mist") as SVGPathElement;
    this.#trail = parts.light.querySelector(".tour-trail") as SVGPathElement;
    this.#round = parts.light.querySelector("path.tour-round-face") as SVGPathElement;
    this.#edge = parts.light.querySelector(".tour-ring") as SVGRectElement;
    this.#flier = ghostFlier(
      parts.ghost,
      parts.life,
      () => window.innerWidth,
      () => ({
        subscribe: (step) => {
          this.#steps.add(step);
          this.#run();
          return () => this.#steps.delete(step);
        },
      }),
    );
  }

  /** The ghost stands there at once. */
  stand(pose: Pose): void {
    this.#passing = null;
    this.#flier.stand(pose);
    this.#draw();
  }

  /**
   * On to a stop: `near` as the card may come in, `landed` once the ghost is beside the control.
   * Called while it is still in the air it turns from where it is, without a stop on the way.
   */
  go(aim: () => Aim | null, near: () => void, landed: () => void): void {
    const to = aim();
    if (!to) return;
    this.#aim = aim;
    this.#aimed = to;
    this.#corner = null;
    const enter = () => {
      this.#corner = this.#aimed?.card ?? null;
      this.#place();
      near();
    };
    if (this.#parts.still()) {
      this.#snap(to);
      enter();
      landed();
      return;
    }
    this.#turnTo(() => this.#aimed ?? to, LIGHT);
    this.#fly(landed);
    this.#passing = { at: NEAR, after: performance.now() + OUT_MS, run: enter };
  }

  /** Between two stops: what was drawn stays until the next control is found. */
  hold(): void {
    this.#aim = null;
  }

  /** Home, the light opening behind it. With `loop` it goes once round on the way: well done. */
  home(to: () => Pose, landed: () => void, loop = false): void {
    this.#aim = null;
    this.#aimed = null;
    this.#corner = null;
    const at = to();
    if (this.#parts.still() || (between(this.#flier.now, at) < 1 && !this.#light)) {
      this.#light = null;
      this.#turn = null;
      this.#forget();
      this.stand(at);
      this.#parts.life()?.face(1);
      landed();
      return;
    }
    if (this.#light) this.#turnTo(() => ({ ring: wide(room()), lit: null }), 1);
    void this.#flier.fly(to, { loop }).then((there) => {
      if (there) landed();
    });
    this.#passing = { at: HOMEWARD, after: 0, run: () => this.#parts.life()?.face(1) };
  }

  /** Something may have moved: follows it, if it has. */
  look(): void {
    if (this.#off || !this.#aim) return;
    const aim = this.#aim();
    if (!aim || !this.#strayed(aim)) return;
    if (this.#parts.still()) this.#snap(aim);
    else {
      this.#aimed = aim;
      this.#run();
    }
  }

  /** The window itself changed: everything is where it belongs, at once. */
  snap(): void {
    const aim = this.#aim?.();
    if (aim && !this.#flier.flying) this.#snap(aim);
  }

  /** It looks at its control again. */
  glance(seconds: number): void {
    if (this.#aimed) this.#parts.life()?.watch(this.#aimed.node, seconds);
  }

  dispose(): void {
    this.#aim = null;
    this.#turn = null;
    this.#passing = null;
    this.#flier.halt();
    this.#off?.();
    this.#off = null;
  }

  /* ------------------------------------------------------------------------- the frames */

  #run(): void {
    if (this.#off) return;
    this.#last = performance.now();
    this.#off = frameClock().subscribe(this.#frame);
  }

  /** To its place beside the control, wherever that is by then; there it turns to it and looks. */
  #fly(landed?: () => void): void {
    const to = () => (this.#aimed as Aim).ghost;
    const bow = bowUnder(this.#flier.now, to());
    void this.#flier.fly(to, { bow, faces: () => this.#toward() }).then((there) => {
      if (!there) return;
      this.glance(2.4);
      landed?.();
    });
  }

  /** The way it faces beside its control. Over or under it, the way the logo does. */
  #toward(): 1 | -1 {
    if (!this.#aimed) return 1;
    const { ring, ghost } = this.#aimed;
    return ring.left + ring.width / 2 < ghost.x - 12 ? -1 : 1;
  }

  #turnTo(to: () => Light, by: number): void {
    if (slow()) {
      this.#turn = null;
      this.#light = to();
      this.#ringed = true;
      return;
    }
    this.#turn = { from: this.#light, to, by };
  }

  readonly #frame = (now: number): void => {
    const passed = Math.min(0.1, Math.max(0.001, (now - this.#last) / 1000));
    this.#last = now;
    const flier = this.#flier;
    // It looks first, then everything moves.
    this.#aimed = this.#aim?.() ?? this.#aimed;
    const aimed = this.#aim ? this.#aimed : null;
    /** How much of what is left to go is gone after this frame. */
    const k = 1 - Math.exp(-passed / CHASE_S);
    let busy = false;

    const flew = flier.flying;
    for (const step of [...this.#steps]) step(now);
    // The ghost may be drawn after this in the same frame, and its trail keeps to how it hangs then.
    if (flew || this.#wake.length) queueMicrotask(() => this.#trailed(now, flew && !slow()));

    if (!flew && aimed) {
      const way = between(flier.now, aimed.ghost);
      if (way > HOP) this.#fly();
      else if (way > THERE) {
        flier.stand({
          x: mix(flier.now.x, aimed.ghost.x, k),
          y: mix(flier.now.y, aimed.ghost.y, k),
          size: aimed.ghost.size,
        });
        busy = true;
      } else if (way > 0) flier.stand(aimed.ghost);
    }

    if (this.#turn) this.#turned(this.#turn, flier.along);
    else if (aimed) busy = this.#follow(aimed, k) || busy;

    if (this.#corner && aimed) {
      const way = between(this.#corner, aimed.card);
      if (way > THERE) busy = true;
      this.#corner =
        way > THERE
          ? { x: mix(this.#corner.x, aimed.card.x, k), y: mix(this.#corner.y, aimed.card.y, k) }
          : aimed.card;
    }

    this.#draw();
    const passing = this.#passing;
    if (passing && flier.along >= passing.at && now >= passing.after) {
      this.#passing = null;
      passing.run();
    }
    if (busy || flier.flying || this.#turn || this.#passing || this.#wake.length) return;
    this.#off?.();
    this.#off = null;
  };

  /** The light so far along its way. A list or a pane grows out of its control, and back into it. */
  #turned({ from, to, by }: Turn, along: number): void {
    const share = Math.min(1, along / by);
    const at = glide(share);
    const target = to();
    const { ring, lit } = from ?? { ring: wide(room()), lit: null };
    this.#ringed = from !== null || at > CLOSED;
    this.#light = {
      ring: mixHole(ring, target.ring, at),
      lit:
        share < 1 && (lit || target.lit)
          ? mixHole(lit ?? ring, target.lit ?? target.ring, at)
          : target.lit,
    };
    if (share < 1) return;
    this.#turn = null;
    // Home again: it is wide open, which is no mist at all.
    if (!this.#aimed) this.#light = null;
  }

  /** The light keeps to its control and to what that opened. True while it is not there yet. */
  #follow(aimed: Aim, k: number): boolean {
    const light = this.#light;
    if (!light || slow()) {
      this.#light = { ring: aimed.ring, lit: aimed.lit };
      return false;
    }
    const ring =
      apart(light.ring, aimed.ring) > THERE ? mixHole(light.ring, aimed.ring, k) : aimed.ring;
    let lit = aimed.lit;
    if (light.lit || aimed.lit) {
      const from = light.lit ?? light.ring;
      const to = aimed.lit ?? aimed.ring;
      if (apart(from, to) > THERE) lit = mixHole(from, to, k);
    }
    this.#light = { ring, lit };
    return ring !== aimed.ring || lit !== aimed.lit;
  }

  #strayed(aim: Aim): boolean {
    const light = this.#light;
    return (
      between(this.#flier.now, aim.ghost) > THERE ||
      (this.#corner !== null && between(this.#corner, aim.card) > THERE) ||
      !light ||
      apart(light.ring, aim.ring) > THERE ||
      (light.lit === null) !== (aim.lit === null) ||
      (light.lit !== null && aim.lit !== null && apart(light.lit, aim.lit) > THERE)
    );
  }

  /* ------------------------------------------------------------------------ the drawing */

  #snap(aim: Aim): void {
    this.#aimed = aim;
    this.#turn = null;
    this.#passing = null;
    this.#forget();
    this.#light = { ring: aim.ring, lit: aim.lit };
    this.#ringed = true;
    if (this.#corner) this.#corner = aim.card;
    this.#flier.stand(aim.ghost);
    this.#parts.life()?.face(this.#toward());
    this.#draw();
  }

  /** The trail as of this frame, and with `flew` as far as the ghost is now. */
  #trailed(now: number, flew: boolean): void {
    const { x, y, size } = this.#flier.now;
    const hangs = this.#parts.life()?.stance();
    if (!hangs) return;
    if (flew) this.#wake.unshift({ x, y, at: now, wide: Math.min(1, Math.abs(hangs.wide)) });
    while ((this.#wake.at(-1)?.at ?? now) < now - WAKE_MS) this.#wake.pop();
    const wake = this.#wake.map(({ at, ...place }) => ({ ...place, age: (now - at) / WAKE_MS }));
    this.#trail.setAttribute("d", trailPath(wake, size * WAKE_WIDE));
    this.#round.setAttribute("d", roundFace(this.#flier.now, hangs));
  }

  /** It has no trail any more. */
  #forget(): void {
    this.#wake = [];
    this.#trail.setAttribute("d", "");
  }

  /** The card goes where it stands. */
  #place(): void {
    if (this.card && this.#corner)
      this.card.style.translate = `${this.#corner.x.toFixed(2)}px ${this.#corner.y.toFixed(2)}px`;
  }

  #draw(): void {
    this.#place();
    const shown = this.#light;
    this.#mist.setAttribute("d", shown ? mistPath(room(), shown.ring, shown.lit) : "");
    if (shown) {
      const { left, top, width, height, radius } = shown.ring;
      const set = (name: string, value: number) => this.#edge.setAttribute(name, value.toFixed(2));
      set("x", left);
      set("y", top);
      set("width", Math.max(0, width));
      set("height", Math.max(0, height));
      set("rx", Math.max(0, Math.min(radius, width / 2, height / 2)));
    }
    // On its way home it is about no control any more.
    this.#edge.toggleAttribute(
      "data-shown",
      shown !== null && this.#aimed !== null && this.#ringed,
    );
    // A browser page is a view of its own over the window: under the mist its picture stands in
    // for it, and where the page is what the light is on it shows itself.
    this.#parts.light.toggleAttribute(OVER_BROWSER, shown !== null && !this.#aimed?.live);
  }
}
