import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { usePageVisible, useReducedMotion } from "../motion";
import { pause } from "./pause";
import { settle } from "./Thread";

/** How far one stands out of the blue: gone, its eyes over the edge, as it likes, or all the way. */
type Pose = "down" | "peek" | "up" | "tall" | "out";

/**
 * Who stands along the horizon, from the left: how large, how deep in the blue (a share of its
 * height), and how it stands in print. The ones on the right look to the left, at the button. A
 * narrow window has no room for two of them.
 */
const CROWD: readonly {
  readonly size: number;
  readonly deep: number;
  readonly rest: Pose;
  readonly left?: boolean;
  readonly wide?: boolean;
}[] = [
  { size: 0.78, deep: 30, rest: "up" },
  { size: 1.1, deep: 34, rest: "up" },
  { size: 0.86, deep: 26, rest: "peek", wide: true },
  { size: 1.4, deep: 32, rest: "up" },
  { size: 0.9, deep: 38, rest: "up", left: true, wide: true },
  { size: 1.16, deep: 30, rest: "peek", left: true },
  { size: 0.8, deep: 24, rest: "up", left: true },
];
const MIDDLE = (CROWD.length - 1) / 2;

/** Places from the middle of the row outward. */
const OUTWARD = CROWD.map((_, i) => i).sort((a, b) => Math.abs(a - MIDDLE) - Math.abs(b - MIDDLE));

/** The same luck every time, so a film of it can be taken twice. */
function luck(seed: number) {
  let state = seed >>> 0;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * below);
  };
}

/** The crowd's own life, from when its horizon comes into the window until it leaves it. */
function direct(
  spots: readonly HTMLElement[],
  ghosts: readonly (GhostHandle | null)[],
  call: HTMLElement,
) {
  const next = luck(11);
  let show = new AbortController();
  /** Popped out of the air, and not back yet. */
  const gone = new Set<number>();
  /** In the middle of something of its own. */
  const busy = new Set<number>();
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
  const wave = async (each: (i: number) => void, apart: number, over: AbortSignal) => {
    const places = here();
    for (const i of OUTWARD.filter((place) => places.includes(place))) {
      each(i);
      await pause(apart, over);
    }
  };
  const stand = (i: number) => {
    if (gone.has(i)) under(i);
    pose(i, "up");
  };
  /** Up, with a little give when it gets there. */
  const up = async (i: number, over: AbortSignal) => {
    stand(i);
    await pause(300, over);
    ghosts[i]?.land();
  };

  const acts: readonly ((i: number, over: AbortSignal) => Promise<void>)[] = [
    // Leaps out of the blue, twirls over it, and drops back in. The others look.
    async (i, over) => {
      for (const other of here()) if (other !== i) ghosts[other]?.watch(spots[i] as Element, 1.9);
      pose(i, "out");
      await pause(130, over);
      await ghosts[i]?.twirl();
      if (over.aborted) return;
      await up(i, over);
      ghosts[here().find((other) => other > i) ?? i - 1]?.cheer();
    },
    // Ducks, and is back.
    async (i, over) => {
      pose(i, "down");
      await pause(620 + next(500), over);
      await up(i, over);
    },
    // Only its eyes over the edge for a moment.
    async (i, over) => {
      pose(i, "peek");
      await pause(1300, over);
      await up(i, over);
    },
    // Pops out of the air, and comes up out of the blue again.
    async (i, over) => {
      pose(i, "out");
      await pause(130, over);
      gone.add(i);
      await ghosts[i]?.vanish();
      await pause(420, over);
      await up(i, over);
    },
    // Two of them look at each other, and one is glad about it.
    async (i, over) => {
      const other = here().find((place) => place > i) ?? here().at(-2) ?? i;
      ghosts[i]?.watch(spots[other] as Element, 1.6);
      ghosts[other]?.watch(spots[i] as Element, 1.6);
      await pause(500, over);
      ghosts[i]?.cheer();
      await pause(1100, over);
    },
  ];

  /** One thing after another, never two by the same one in a row. */
  const live = async (over: AbortSignal) => {
    let last = -1;
    for (let turn = 0; ; turn += 1) {
      await pause(900 + next(1300), over);
      const free = here().filter((i) => i !== last && !busy.has(i));
      const who = free[next(free.length)];
      if (who === undefined) continue;
      last = who;
      busy.add(who);
      await acts[turn % acts.length]?.(who, over).finally(() => busy.delete(who));
    }
  };
  /** Ends what is going on, and starts something else. */
  const go = (what: (over: AbortSignal) => Promise<void>) => {
    show.abort();
    show = new AbortController();
    busy.clear();
    what(show.signal).catch(() => {});
  };

  /** First their eyes come up over the horizon, then all of them. */
  const arrive = () =>
    go(async (over) => {
      for (const i of here()) under(i);
      await pause(60, over);
      await wave((i) => pose(i, "peek"), 90, over);
      await pause(520, over);
      await wave((i) => void up(i, over).catch(() => {}), 70, over);
      await live(over);
    });
  /** A hand on the button: they all come up to see. */
  const called = () =>
    go(async (over) => {
      await wave(
        (i) => {
          stand(i);
          pose(i, "tall");
          ghosts[i]?.watch(call, 60);
        },
        34,
        over,
      );
      await pause(160, over);
      await wave((i) => ghosts[i]?.cheer(), 90, over);
    });
  const settled = () =>
    go(async (over) => {
      for (const i of here()) ghosts[i]?.watch(call, 0.6);
      await wave(stand, 40, over);
      await live(over);
    });
  /** The button is pressed: off they go, and they are back if the reader still is. */
  const pressed = () =>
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
      await pause(1900, over);
      arrive();
    });
  /** A hand on one of them: it ducks until the hand has gone. */
  const shy = (i: number, over = show.signal) => {
    if (busy.has(i) || gone.has(i)) return;
    busy.add(i);
    pose(i, "down");
    const back = async () => {
      await pause(700, over);
      await up(i, over);
    };
    spots[i]?.addEventListener(
      "pointerleave",
      () =>
        void back()
          .catch(() => {})
          .finally(() => busy.delete(i)),
      { once: true },
    );
  };
  return { arrive, called, settled, pressed, shy, stop: () => show.abort() };
}

/**
 * The crowd at the end of the page: ghosts along the horizon of the blue they are made of, each with
 * a life of its own. They come up when the reader gets there, duck, twirl and pop in and out, all
 * rise for a hand on the button in `call`, and twirl away when it is pressed. In print, and where
 * motion is not welcome, they stand.
 */
export function Crowd({ call }: { call: RefObject<HTMLElement | null> }) {
  const row = useRef<HTMLSpanElement>(null);
  const ghosts = useRef<(GhostHandle | null)[]>([]);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const awake = !reduced && visible;

  useEffect(() => {
    const node = row.current;
    if (!node || reduced) return;
    // The page's one ghost leaves the reader to the crowd once they are here (Thread).
    return settle(node, {
      ghost: () => ghosts.current[Math.round(MIDDLE)] ?? null,
      enter: () => {},
      leave: async () => {},
    });
  }, [reduced]);

  useEffect(() => {
    const node = row.current;
    const button = call.current;
    if (!node || !button || !awake || typeof IntersectionObserver === "undefined") return;
    const spots = Array.from(node.querySelectorAll<HTMLElement>(".crowd-spot"));
    const crowd = direct(spots, ghosts.current, button);
    const over = new AbortController();
    const on = { signal: over.signal, passive: true } as const;
    let there = false;
    /** Nobody sees them until the horizon is in the window. */
    const hide = () => {
      crowd.stop();
      for (const [i, spot] of spots.entries()) {
        spot.setAttribute("data-pose", "down");
        ghosts.current[i]?.face(CROWD[i]?.left ? -1 : 1);
      }
    };
    node.setAttribute("data-awake", "");
    hide();
    const seen = new IntersectionObserver(
      (entries) => {
        const now = entries.at(-1)?.isIntersecting ?? false;
        if (now === there) return;
        there = now;
        if (there) crowd.arrive();
        else hide();
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    seen.observe(node);
    let held = false;
    button.addEventListener("pointerenter", () => there && crowd.called(), on);
    button.addEventListener("pointerleave", () => there && !held && crowd.settled(), on);
    button.addEventListener("focusin", () => there && crowd.called(), on);
    button.addEventListener("focusout", () => there && !held && crowd.settled(), on);
    const press = (event: Event) => {
      if (!there || held || !(event.target as Element).closest("a")) return;
      held = true;
      crowd.pressed();
      setTimeout(() => {
        held = false;
      }, 2000);
    };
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
      for (const [i, spot] of spots.entries())
        spot.setAttribute("data-pose", CROWD[i]?.rest ?? "up");
    };
  }, [awake, call]);

  return (
    <span className="perch crowd" ref={row} data-perch="" data-own="" aria-hidden="true">
      {CROWD.map((who, i) => (
        <span
          className="crowd-spot"
          // biome-ignore lint/suspicious/noArrayIndexKey: a ghost's place in a fixed row is its identity
          key={i}
          data-pose={who.rest}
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
