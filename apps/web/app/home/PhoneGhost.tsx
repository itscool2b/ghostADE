import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import {
  createContext,
  type Ref,
  type RefObject,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { useReducedMotion } from "../motion";
import { settle } from "./Thread";

export interface PhoneGhostHandle {
  /** The phone shook under it: it jumps, and looks at what came. */
  startle(at: Element | null): void;
  /** Looks at something on the glass for so many seconds. */
  watch(at: Element | null, seconds: number): void;
  /** It went well: out from behind the phone, twice round, and back. */
  celebrate(): void;
}

/** What the phone's screens reach outside of their glass. */
export interface Around {
  readonly ghost: RefObject<PhoneGhostHandle | null>;
  /** Where a screen puts what is not on the glass: the button to play it again. */
  readonly corner: HTMLElement | null;
}
const Held = createContext<Around | null>(null);
export const AroundPhone = Held.Provider;
export function useAround(): Around {
  const around = useContext(Held);
  if (!around) throw new Error("A screen of the phone belongs in the phone part.");
  return around;
}

/** How it stands: hidden behind the phone, half over its edge, in a start, or in the air. */
type Pose = "down" | "up" | "start" | "out";

/**
 * The ghost behind the phone, looking over its upper edge. In print, and where motion is not
 * welcome, it stands there. Awake, it comes up when the reader gets to the part and goes down when
 * they leave (Thread.tsx), and takes part in what happens on the glass.
 */
export function PhoneGhost({ ref }: { ref: Ref<PhoneGhostHandle> }) {
  const box = useRef<HTMLSpanElement>(null);
  const ghost = useRef<GhostHandle>(null);
  const acts = useRef<((act: Act) => void) | null>(null);
  const reduced = useReducedMotion();
  useImperativeHandle(ref, () => ({
    startle: (at) => {
      if (at) ghost.current?.watch(at, 2.4);
      acts.current?.(startled);
    },
    watch: (at, seconds) => {
      if (at) ghost.current?.watch(at, seconds);
    },
    celebrate: () => acts.current?.(glad),
  }));

  useEffect(() => {
    const node = box.current;
    if (!node || reduced) return;
    let over: AbortController | undefined;
    const stand = (pose: Pose) => {
      node.dataset.pose = pose;
    };
    const wait = (ms: number, until: AbortSignal) =>
      new Promise<void>((next, stop) => {
        const timer = setTimeout(next, ms);
        until.addEventListener("abort", () => {
          clearTimeout(timer);
          stop(until.reason);
        });
      });
    /** One thing at a time: what it was doing is over. */
    const act = (next: Act) => {
      over?.abort();
      const now = new AbortController();
      over = now;
      next({
        ghost: ghost.current,
        stand,
        wait: (ms) => wait(ms, now.signal),
        going: () => !now.signal.aborted,
      }).catch(() => {});
    };
    stand("down");
    const out = settle(node, {
      ghost: () => ghost.current,
      enter: () => {
        acts.current = act;
        act(arrives);
      },
      leave: async () => {
        acts.current = null;
        over?.abort();
        stand("down");
        await new Promise((gone) => setTimeout(gone, 360));
      },
    });
    return () => {
      over?.abort();
      acts.current = null;
      out();
      stand("up");
    };
  }, [reduced]);

  return (
    <span
      className="perch away-ghost"
      ref={box}
      data-perch=""
      data-own=""
      data-pose="up"
      aria-hidden="true"
    >
      <Ghost ref={ghost} look />
    </span>
  );
}

type Act = (stage: {
  ghost: GhostHandle | null;
  stand: (pose: Pose) => void;
  wait: (ms: number) => Promise<void>;
  going: () => boolean;
}) => Promise<void>;

const arrives: Act = async ({ stand, wait }) => {
  await wait(320);
  stand("up");
};
const startled: Act = async ({ stand, wait }) => {
  stand("start");
  await wait(420);
  stand("up");
};
const glad: Act = async ({ ghost, stand, wait, going }) => {
  stand("out");
  await wait(140);
  await ghost?.twirl();
  if (!going()) return;
  stand("up");
  await wait(420);
  ghost?.land();
};
