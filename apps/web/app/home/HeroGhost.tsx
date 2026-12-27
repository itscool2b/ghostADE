import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { type RefObject, useEffect, useRef } from "react";
import { useInView, usePageVisible, useReducedMotion } from "../motion";
import { settle } from "./Thread";

/** How it stands at a place: gone below it, only its eyes over the edge, half out, or in the air. */
type Pose = "down" | "peek" | "up" | "out";
/**
 * What it does at a place, one after another, all over again (home.css says where each place is):
 * it leaps out from behind the window, twirls and drops back, pops out of the air behind the
 * statement, leans in from the side of the screen, or only looks over the edge first.
 */
const VISITS: readonly { readonly at: string; readonly how: "leap" | "pop" | "lean" | "peek" }[] = [
  { at: "home", how: "leap" },
  { at: "letters", how: "pop" },
  { at: "west", how: "peek" },
  { at: "starboard", how: "lean" },
  { at: "west", how: "leap" },
  { at: "home", how: "peek" },
  { at: "port", how: "lean" },
  { at: "mid", how: "leap" },
];

/** How long it stands about between two tricks, and is away between two places, in ms. */
const STAY = 2700;
const AWAY = 620;
/** How long the last of its stars is in the air after it has vanished. They go where it goes. */
const STARS = 1000;

const wait = (ms: number, over: AbortSignal) =>
  new Promise<void>((next, stop) => {
    if (over.aborted) return stop(over.reason);
    const timer = setTimeout(next, ms);
    over.addEventListener("abort", () => {
      clearTimeout(timer);
      stop(over.reason);
    });
  });

/** In and out of the page, one visit after another, until it is called away. */
async function show(
  box: HTMLElement,
  ghost: GhostHandle,
  visit: { current: number },
  over: AbortSignal,
) {
  const title = document.querySelector("#hero-title");
  const pose = async (next: Pose, ms: number) => {
    box.dataset.pose = next;
    await wait(ms, over);
  };
  const watch = (seconds: number) => title && ghost.watch(title, seconds);
  /** Takes its place without being seen on the way there. */
  const stand = async (at: string, next: Pose) => {
    await ghost.appear(true);
    // It looks into the page.
    ghost.face(at === "starboard" ? -1 : 1, true);
    box.setAttribute("data-jump", "");
    box.dataset.at = at;
    box.dataset.pose = next;
    box.getBoundingClientRect();
    box.removeAttribute("data-jump");
  };
  /** Leaps out from behind the window and does its magic in the air over it. */
  const leap = async (trick: "twirl" | "vanish") => {
    box.dataset.pose = "out";
    await wait(120, over);
    await ghost[trick]();
  };
  // The first time, the window it comes from behind is still on its way up (home.css, `hero-wait`).
  const opening = box.getAnimations();
  if (opening.length) {
    box.dataset.pose = "down";
    await Promise.race([
      Promise.allSettled(opening.map(({ finished }) => finished)),
      wait(3000, over),
    ]);
  }
  for (;;) {
    const { at, how } = VISITS[visit.current % VISITS.length] as (typeof VISITS)[number];
    if (how === "pop") {
      await ghost.vanish(true);
      // It stands behind the words' last letter and looks back at them.
      ghost.face(-1, true);
      await wait(20, over);
      box.setAttribute("data-jump", "");
      box.dataset.at = at;
      box.dataset.pose = "up";
      box.getBoundingClientRect();
      box.removeAttribute("data-jump");
      await ghost.appear();
      await wait(STAY * 0.6, over);
      await ghost.vanish();
    } else {
      await stand(at, "down");
      if (how === "lean") {
        await pose("up", 700);
        watch(1.8);
        await wait(STAY * 0.8, over);
        await pose("down", 420);
      } else {
        await pose("peek", 900);
        if (how === "leap") {
          await leap("twirl");
          await pose("up", 380);
          ghost.land();
          watch(1.4);
          await wait(STAY, over);
          await leap("vanish");
        } else {
          await pose("up", 520);
          watch(1.6);
          await wait(STAY, over);
          await pose("down", 420);
        }
      }
    }
    visit.current += 1;
    await wait(how === "leap" || how === "pop" ? STARS : AWAY, over);
  }
}

/**
 * The ghost of the opening. In print, and where motion is not welcome, it looks over the window's
 * edge at one end. Awake, it twirls, pops out of the page and turns up somewhere else.
 */
export function HeroGhost({
  ghost,
  stage,
}: {
  ghost: RefObject<GhostHandle | null>;
  stage: RefObject<Element | null>;
}) {
  const box = useRef<HTMLSpanElement>(null);
  /** Which visit it is on, to go on from when the reader comes back. */
  const visit = useRef(0);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const inView = useInView(stage);
  useEffect(() => {
    const node = box.current;
    if (!node || reduced || !visible || !inView) return;
    let over: AbortController | undefined;
    const stop = settle(node, {
      ghost: () => ghost.current,
      enter: () => {
        over?.abort();
        over = new AbortController();
        if (ghost.current) show(node, ghost.current, visit, over.signal).catch(() => {});
      },
      leave: async () => {
        over?.abort();
        await ghost.current?.vanish();
      },
    });
    return () => {
      over?.abort();
      stop();
    };
  }, [ghost, reduced, visible, inView]);
  return (
    <span
      className="perch hero-ghost"
      ref={box}
      data-perch=""
      data-own=""
      data-at="home"
      data-pose="up"
      aria-hidden="true"
    >
      <Ghost ref={ghost} look />
    </span>
  );
}
