import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";
import { pause } from "./pause";
import { settle } from "./Thread";

/** How far one is out of the blue: gone, its eyes over the edge, as it stands, on tiptoe, in the air. */
type Pose = "down" | "peek" | "up" | "tall" | "out";

/**
 * Who stands along the horizon, from the left: how large, and how deep in the blue, as a share of
 * its height. Some stand on it and show their hem, some are in it past the hem, two only look over
 * the edge. The ones on the right look to the left, at the button. A narrow window has no room for
 * two of them.
 */
const CROWD: readonly {
  readonly size: number;
  readonly deep: number;
  readonly left?: boolean;
  readonly wide?: boolean;
}[] = [
  { size: 0.8, deep: 10 },
  { size: 1.12, deep: 34 },
  { size: 0.86, deep: 55, wide: true },
  { size: 1.42, deep: 12 },
  { size: 0.92, deep: 37, left: true, wide: true },
  { size: 1.16, deep: 55, left: true },
  { size: 0.82, deep: 9, left: true },
];
const MIDDLE = (CROWD.length - 1) / 2;
/** Places from the middle of the row outward. */
const OUTWARD = CROWD.map((_, i) => i).sort((a, b) => Math.abs(a - MIDDLE) - Math.abs(b - MIDDLE));
/** Whose turn it is, over and over: never twice near the same place. */
const TURNS = [1, 5, 3, 0, 6, 2, 4];

/** How long they are gone once the button is pressed, in ms: a reader who is still here gets them back. */
const AWAY = 1900;

/** One thing or another, the same every time, so a film of it can be taken twice. */
function luck(seed: number) {
  let state = seed >>> 0;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * below);
  };
}

/** The crowd's own life, from when its horizon comes into the window until it leaves it. */
function direct(
  row: HTMLElement,
  spots: readonly HTMLElement[],
  ghosts: readonly (GhostHandle | null)[],
  button: HTMLElement,
) {
  const some = luck(11);
  let show = new AbortController();
  /** Popped out of the air, and not back yet. */
  const gone = new Set<number>();
  /** Who is in the middle of something of its own, and whether a hand on one of them counts. */
  let busy = new Set<number>();
  let shows = false;
  /** Those a window this wide has room for. */
  const here = () => spots.flatMap((spot, i) => (spot.offsetWidth ? [i] : []));
  const pose = (i: number, how: Pose) => spots[i]?.setAttribute("data-pose", how);
  /** Takes its place under the horizon without being seen on the way there. */
  const under = (i: number) => {
    const spot = spots[i];
    if (!spot) return;
    spot.setAttribute("data-jump", "");
    pose(i, "down");
    void ghosts[i]?.appear(true);
    gone.delete(i);
    spot.getBoundingClientRect();
    spot.removeAttribute("data-jump");
  };
  const stand = (i: number, how: Pose = "up") => {
    if (gone.has(i)) under(i);
    pose(i, how);
  };
  /** Up, with a little give when it gets there. */
  const up = async (i: number, over: AbortSignal) => {
    stand(i);
    await pause(300, over);
    ghosts[i]?.land();
  };
  /** One after another, from the middle outward. */
  const wave = async (each: (i: number) => void, apart: number, over: AbortSignal) => {
    const places = here();
    for (const i of OUTWARD) {
      if (!places.includes(i)) continue;
      each(i);
      await pause(apart, over);
    }
  };
  /** The one beside it, on the side with more of them. */
  const beside = (i: number) => {
    const places = here();
    const at = places.indexOf(i);
    return places[at < places.length / 2 ? at + 1 : at - 1] ?? i;
  };
  const watch = (i: number, other: number, seconds: number) =>
    ghosts[i]?.watch(spots[other] as Element, seconds);

  type Act = (i: number, over: AbortSignal) => Promise<void>;
  const tricks: readonly Act[] = [
    // Leaps out of the blue, twirls over it and drops back in. The rest look, and one is glad.
    async (i, over) => {
      for (const other of here()) if (other !== i) watch(other, i, 1.8);
      pose(i, "out");
      await pause(130, over);
      await ghosts[i]?.twirl();
      if (!over.aborted) ghosts[beside(i)]?.cheer();
      await up(i, over);
    },
    // A wave runs along the horizon, from the end it is nearer to.
    async (i, over) => {
      const taken = busy;
      const row = here().filter((other) => other === i || !taken.has(other));
      if (i > MIDDLE) row.reverse();
      const leaps = row.map(async (other, nth) => {
        taken.add(other);
        await pause(nth * 85, over);
        pose(other, "out");
        await pause(210, over);
        await up(other, over);
        taken.delete(other);
      });
      await Promise.all(leaps);
    },
    // Pops out of the air, and comes up out of the blue again.
    async (i, over) => {
      pose(i, "out");
      await pause(150, over);
      gone.add(i);
      await ghosts[i]?.vanish();
      watch(beside(i), i, 1.2);
      await pause(700, over);
      stand(i, "peek");
      await pause(620, over);
      await up(i, over);
    },
    // Two of them look at each other, and both are glad about it.
    async (i, over) => {
      const other = beside(i);
      watch(i, other, 1.7);
      watch(other, i, 1.7);
      await pause(520, over);
      ghosts[i]?.cheer();
      await pause(260, over);
      ghosts[other]?.cheer();
      await pause(1100, over);
    },
  ];
  /** Does that for a moment, and is back. */
  const holds = (how: (deep: number) => Pose, long: number): Act => {
    return async (i, over) => {
      pose(i, how(CROWD[i]?.deep ?? 0));
      await pause(long + some(480), over);
      await up(i, over);
    };
  };
  const gestures: readonly Act[] = [
    // Ducks.
    holds(() => "down", 520),
    // On tiptoe. One that stands on the horizon already goes down until only its eyes are over it.
    holds((deep) => (deep < 20 ? "peek" : "tall"), 1000),
    // Only its eyes over the edge, and one that is always like that comes up to see.
    holds((deep) => (deep > 50 ? "tall" : "peek"), 1000),
  ];

  /** One thing after another for as long as they are left alone, by those who are not busy. */
  const acts = async (all: readonly Act[], from: number, rest: number, over: AbortSignal) => {
    const taken = busy;
    for (let turn = from; ; turn += 1) {
      await pause(rest + some(rest), over);
      const places = here();
      const who = TURNS[turn % TURNS.length] as number;
      if (!places.includes(who) || taken.has(who)) continue;
      taken.add(who);
      await all[turn % all.length]?.(who, over).finally(() => taken.delete(who));
    }
  };
  const live = (over: AbortSignal) => {
    shows = true;
    // The first thing any of them does is to come up and see: nobody is missing from the first look.
    return Promise.all([acts(tricks, 0, 1500, over), acts(gestures, 5, 850, over)]);
  };
  /** Ends what is going on, and starts something else. */
  const go = (what: (over: AbortSignal) => Promise<unknown>) => {
    show.abort();
    show = new AbortController();
    busy = new Set();
    shows = false;
    what(show.signal).catch(() => {});
  };

  /** Which way each one faces, and the middle of its place in the window. */
  const ways = CROWD.map((who) => (who.left ? -1 : 1));
  let middles: readonly number[] = [];
  const measure = () => {
    middles = spots.map((spot) => {
      const { left, width } = spot.getBoundingClientRect();
      return left + width / 2;
    });
  };
  /** They turn round to a hand as it goes by, and to the middle again when it has gone. */
  const turn = (x?: number) => {
    for (const [i, who] of CROWD.entries()) {
      const off = x === undefined ? (who.left ? -1 : 1) : x - (middles[i] ?? x);
      const way = off < 0 ? -1 : 1;
      // Right over it, it would turn with every pixel.
      if (way === ways[i] || (x !== undefined && Math.abs(off) < 14)) continue;
      ways[i] = way;
      ghosts[i]?.face(way);
    }
  };
  /** When they were last sent under the horizon: it takes them a moment to be there. */
  let ducked = 0;
  const hide = () => {
    show.abort();
    for (const i of spots.keys()) pose(i, "down");
    ducked = performance.now();
  };
  /** First their eyes come up over the horizon, then all of them. */
  const arrive = () =>
    go(async (over) => {
      await pause(ducked + 300 - performance.now(), over);
      // The printed ones are only mirrored. Down there they turn round for good.
      if (!row.hasAttribute("data-awake")) {
        row.setAttribute("data-awake", "");
        for (const [i, way] of ways.entries()) ghosts[i]?.face(way === 1 ? 1 : -1, true);
      }
      measure();
      for (const i of here()) under(i);
      await pause(60, over);
      await wave((i) => pose(i, "peek"), 90, over);
      await pause(480, over);
      await wave((i) => void up(i, over).catch(() => {}), 70, over);
      await live(over);
    });
  return {
    hide,
    arrive,
    measure,
    turn,
    /** A hand on the button: they are all up on their toes to see, and glad. */
    called: () =>
      go(async (over) => {
        await wave(
          (i) => {
            stand(i, "tall");
            ghosts[i]?.watch(button, 60);
          },
          34,
          over,
        );
        await pause(140, over);
        await wave((i) => ghosts[i]?.cheer(), 90, over);
      }),
    /** It has gone again. */
    left: () =>
      go(async (over) => {
        for (const i of here()) ghosts[i]?.watch(button, 0.5);
        await wave(stand, 40, over);
        await live(over);
      }),
    /** The button is pressed: off they go, each in a burst of stars. */
    pressed: () =>
      go(async (over) => {
        await wave(
          (i) => {
            if (gone.has(i)) return;
            gone.add(i);
            void ghosts[i]?.vanish();
          },
          42,
          over,
        );
        await pause(AWAY, over);
        arrive();
      }),
    /** A hand on one of them: it ducks, and only its eyes come back until the hand has gone. */
    shy: (i: number) => {
      const spot = spots[i];
      const [taken, over] = [busy, show.signal];
      if (!spot || !shows || taken.has(i) || gone.has(i)) return;
      const left = new Promise((leave) =>
        spot.addEventListener("pointerleave", leave, { once: true }),
      );
      const hides = async () => {
        pose(i, "down");
        await pause(700, over);
        pose(i, "peek");
        await left;
        await pause(300, over);
        await up(i, over);
      };
      taken.add(i);
      hides()
        .catch(() => {})
        .finally(() => taken.delete(i));
    },
    stop: () => show.abort(),
  };
}

/**
 * The crowd at the end of the page: ghosts along the horizon of the blue they are made of, each with
 * a life of its own. They come up when the reader gets there, duck, twirl, pop in and out and send a
 * wave along, turn to the pointer as it goes by, rise for a hand on the button in `call`, and twirl
 * away when it is pressed. In print, and where motion is not welcome, they stand.
 */
export function Crowd({ call }: { call: RefObject<HTMLElement | null> }) {
  const row = useRef<HTMLSpanElement>(null);
  const ghosts = useRef<(GhostHandle | null)[]>([]);
  const reduced = useReducedMotion();

  useEffect(() => {
    const node = row.current;
    if (!node || reduced) return;
    // The page's one ghost leaves the reader to the crowd once they are here (Thread).
    return settle(node, {
      ghost: () => ghosts.current[MIDDLE] ?? null,
      enter: () => {},
      leave: async () => {},
    });
  }, [reduced]);

  useEffect(() => {
    const node = row.current;
    const button = call.current;
    if (!node || !button || reduced) return;
    if (typeof IntersectionObserver === "undefined") return;
    const spots = Array.from(node.querySelectorAll<HTMLElement>(".crowd-spot"));
    const crowd = direct(node, spots, ghosts.current, button);
    const over = new AbortController();
    const on = { signal: over.signal, passive: true } as const;
    /** Whether their horizon is in the window, and whether the button has just been pressed. */
    let there = false;
    let held = false;
    crowd.hide();
    const seen = new IntersectionObserver(
      (entries) => {
        const now = entries.at(-1)?.isIntersecting ?? false;
        if (now === there) return;
        there = now;
        if (there) crowd.arrive();
        else crowd.hide();
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    seen.observe(node);

    // They wait where they are while the page is out of sight.
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) crowd.stop();
        else if (there) crowd.left();
      },
      on,
    );
    window.addEventListener("resize", crowd.measure, on);
    window.addEventListener(
      "pointermove",
      (event) => there && event.pointerType !== "touch" && crowd.turn(event.clientX),
      on,
    );
    document.documentElement.addEventListener("pointerleave", () => crowd.turn(), on);
    const called = () => there && !held && crowd.called();
    const left = () => there && !held && crowd.left();
    const press = (event: Event) => {
      if (!there || held || !(event.target as Element).closest("a")) return;
      held = true;
      crowd.pressed();
      setTimeout(() => {
        held = false;
      }, AWAY);
    };
    button.addEventListener("pointerenter", called, on);
    button.addEventListener("pointerleave", left, on);
    button.addEventListener(
      "focusin",
      (event) => (event.target as Element).matches(":focus-visible") && called(),
      on,
    );
    button.addEventListener("focusout", left, on);
    // A finger may only be on its way down the page; a click also comes from the keyboard.
    button.addEventListener(
      "pointerdown",
      (event) => event.pointerType === "mouse" && event.button === 0 && press(event),
      on,
    );
    button.addEventListener("click", press, on);
    for (const [i, spot] of spots.entries())
      spot.addEventListener("pointerenter", () => there && !held && crowd.shy(i), on);
    return () => {
      over.abort();
      seen.disconnect();
      crowd.stop();
      node.removeAttribute("data-awake");
      for (const spot of spots) spot.setAttribute("data-pose", "up");
    };
  }, [reduced, call]);

  return (
    <span className="perch crowd" ref={row} data-perch="" data-own="" aria-hidden="true">
      {CROWD.map((who, i) => (
        <span
          className="crowd-spot"
          // biome-ignore lint/suspicious/noArrayIndexKey: a ghost's place in a fixed row is its identity
          key={i}
          data-pose="up"
          data-left={who.left ? "" : undefined}
          data-wide={who.wide ? "" : undefined}
          style={{ "--size": who.size, "--deep": who.deep } as CSSProperties}
        >
          <Ghost
            ref={(ghost) => {
              ghosts.current[i] = ghost;
            }}
            look
          />
        </span>
      ))}
    </span>
  );
}
