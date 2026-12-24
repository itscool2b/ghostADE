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
import type { Page } from "./settingsIndex";

/** The longest a page is held back. What it waits for takes a frame or two. */
const HELD_MS = 150;

/** Holds the page until what it returns is called. A part drawn outside Settings holds nothing. */
const Hold = createContext<() => () => void>(() => () => {});

/**
 * Says whether the part that calls it has its first answers. Until it has, its page of Settings is
 * laid out but not drawn: a page used to be drawn a frame or two before them, and every row that
 * came with them pushed down the ones under it.
 */
export function useWhole(ready: boolean): void {
  const hold = useContext(Hold);
  useLayoutEffect(() => (ready ? undefined : hold()), [ready, hold]);
}

/** Something said in place of a part that is still to come, on a page that waits for it. */
export function Awaited({ children }: { readonly children: ReactNode }) {
  useWhole(false);
  return children;
}

/**
 * One page of Settings. It is drawn once it is whole, or as far as it has come after `HELD_MS`, and
 * stays drawn from then on. It is laid out from its first frame, so the row a search opened can be
 * brought into view and be given the keyboard meanwhile (lib/keepInView.ts).
 */
export function SettingsPane({
  id,
  hidden,
  children,
}: {
  readonly id: Page;
  readonly hidden: boolean;
  readonly children: ReactNode;
}) {
  const [waits, setWaits] = useState(false);
  const holds = useRef(0);
  const drawn = useRef(false);
  const hold = useCallback(() => {
    holds.current += 1;
    setWaits(!drawn.current);
    return () => {
      holds.current -= 1;
      if (holds.current === 0) setWaits(false);
    };
  }, []);
  // The parts say what they wait for before the first paint, so before this first asks.
  useEffect(() => {
    if (!waits && holds.current === 0) drawn.current = true;
    if (drawn.current) return;
    const timer = setTimeout(() => {
      drawn.current = true;
      setWaits(false);
    }, HELD_MS);
    return () => clearTimeout(timer);
  }, [waits]);
  return (
    <Hold.Provider value={hold}>
      <div
        className="settings-page"
        data-settings-page={id}
        data-waits={waits ? "" : undefined}
        hidden={hidden}
      >
        {children}
      </div>
    </Hold.Provider>
  );
}
