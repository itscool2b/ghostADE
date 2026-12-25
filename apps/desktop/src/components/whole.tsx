import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** The longest a view is held back, from its first frame. What it waits for takes a frame or two. */
const HELD_MS = 150;

/** Holds the view around it until what it returns is called. A part outside of one holds nothing. */
export const Hold = createContext<() => () => void>(() => () => {});

/**
 * Says whether the part that calls it has its first answers. Until it has, the view it is in (a page
 * of Settings, a dialog, a surface over the window) is laid out but not drawn: drawn a frame or two
 * before them, everything that came with them pushed the rest aside.
 */
export function useWhole(ready: boolean): void {
  const hold = useContext(Hold);
  useLayoutEffect(() => (ready ? undefined : hold()), [ready, hold]);
}

/** Said in place of a part that is still to come, in a view that waits for that part. */
export function Awaited({ children }: { readonly children: ReactNode }) {
  useWhole(false);
  return children;
}

/**
 * The view's side of it: whether it waits, and what its parts hold it by (`Hold`). It is drawn once
 * it is whole, or as far as it has come after `HELD_MS`, and stays drawn from then on. `ready` is the
 * view's own answer, where it is the one that asks.
 */
export function useHeld(ready = true): {
  readonly waits: boolean;
  readonly hold: () => () => void;
} {
  const [waits, setWaits] = useState(false);
  const holds = useRef(0);
  const drawn = useRef(false);
  const since = useRef<number>(undefined);
  const hold = useCallback(() => {
    holds.current += 1;
    setWaits(!drawn.current);
    return () => {
      holds.current -= 1;
      if (holds.current === 0) setWaits(false);
    };
  }, []);
  useLayoutEffect(() => (ready ? undefined : hold()), [ready, hold]);
  // The parts say what they wait for before the first paint, though not all of them at once: a list
  // that measures its room first (VirtualRows) puts its rows in a moment later. So it counts as drawn
  // with the first frame nothing holds, and not before. The time it is held for begins with a frame
  // too: a slow computer can need longer than that to come to the first one, and drew the view
  // without the answers that were there by then.
  useEffect(() => {
    if (drawn.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      drawn.current = true;
      setWaits(false);
    };
    const frame = requestAnimationFrame(() => {
      if (!waits && holds.current === 0) return draw();
      since.current ??= performance.now();
      timer = setTimeout(draw, since.current + HELD_MS - performance.now());
    });
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [waits]);
  return { waits, hold };
}
