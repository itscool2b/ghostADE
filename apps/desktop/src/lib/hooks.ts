import {
  type RefCallback,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { StreamSnapshot, StreamStore } from "./session";
import {
  isScrollUpKey,
  isScrollUpWheel,
  keyScrollsLog,
  pressTakesOver,
  StickToBottom,
} from "./stick";

const followVisibility = (changed: () => void): (() => void) => {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
};
const pageShown = (): boolean =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

/** Whether the window is on screen. A start at sign-in keeps it hidden until it is opened. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(followVisibility, pageShown, () => true);
}

/** How long something may take before it is said to be coming: `--g-wait`, where the page's code counts. */
const SLOW_MS = 300;

/**
 * Whether `on` has held for `ms`. What is over sooner is not worth a word, nor the room for one.
 * Where the words have their room in any case, `.g-slow` is enough.
 */
export function useLasting(on: boolean, ms = SLOW_MS): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLasted(true), ms);
    return () => {
      clearTimeout(timer);
      setLasted(false);
    };
  }, [on, ms]);
  return on && lasted;
}

/** The store's current snapshot; re-renders on every frame the stream applies. */
export function useStream(store: StreamStore): StreamSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * While `on`, Escape steps out of the mode a pane is in (Annotate, pointing at the game, one asset
 * open), wherever in the window the keyboard is. It listens on the document: whatever is open above
 * the mode (a menu, a field) has answered by then, and the chat's own Escape, on the window, which
 * stops the agent, never hears it. Holding the key down steps out once.
 */
export function useModeEscape(
  pane: RefObject<HTMLElement | null>,
  on: boolean,
  leave: () => void,
): void {
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    if (!on) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // A dialog is above every pane, and a pane behind another screen holds no key.
      if (document.querySelector("dialog[open]") || pane.current?.closest("[hidden]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) latest.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [pane, on]);
}

/**
 * Keeps a scroll container pinned to its bottom while content grows, unless the reader has
 * scrolled up; scrolling back down to the bottom re-pins it (see stick.ts for how a reader's
 * scroll is told apart from the follow). `content` is anything that changes when the content
 * does. Returns the ref for the scroll container.
 */
export function useStickToBottom<T extends HTMLElement>(
  content: unknown,
  shared?: RefObject<StickToBottom | null>,
  onPinnedChange?: (pinned: boolean) => void,
): RefCallback<T> {
  const local = useRef<StickToBottom | null>(null);
  const stick = shared ?? local;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `content` is the trigger by design.
  useLayoutEffect(() => {
    stick.current?.follow();
  }, [content, stick]);

  return useCallback(
    (element: T | null) => {
      if (!element) return;
      const controller = new StickToBottom(element, onPinnedChange);
      stick.current = controller;
      controller.follow();

      const inLog = (target: EventTarget | null): boolean =>
        target instanceof Node && element.contains(target);
      let lastPressInLog = false;

      // Intent arrives before the scroll it causes: release on it, so the next commit cannot undo
      // the scroll before its event arrives.
      const onScroll = (): void => controller.onScroll();
      const onWheel = (event: WheelEvent): void => {
        if (isScrollUpWheel(event)) controller.release();
      };
      const onTouchMove = (): void => controller.release();
      // On the document: a key pressed with nothing focused scrolls what was last clicked, which
      // only a document listener sees.
      const onPointerDown = (event: PointerEvent): void => {
        lastPressInLog = inLog(event.target);
        const press = { onContainer: event.target === element, button: event.button };
        if (lastPressInLog && pressTakesOver(press)) controller.release();
      };
      const onKeyDown = (event: KeyboardEvent): void => {
        const target = event.target;
        const onPage =
          target === document || target === document.body || target === document.documentElement;
        if (
          isScrollUpKey(event) &&
          keyScrollsLog({ inLog: inLog(target), onPage, lastPressInLog })
        ) {
          controller.release();
        }
      };
      // Tabbing into the log scrolls the focused control into view: keep it there.
      const onFocusIn = (event: FocusEvent): void => {
        if (event.target instanceof Element && event.target.matches(":focus-visible")) {
          controller.release();
        }
      };

      element.addEventListener("scroll", onScroll, { passive: true });
      element.addEventListener("wheel", onWheel, { passive: true });
      element.addEventListener("touchmove", onTouchMove, { passive: true });
      element.addEventListener("focusin", onFocusIn);
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("keydown", onKeyDown, true);
      // A resized window reflows the text: a pinned view stays on the last line.
      const resize =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => controller.follow());
      resize?.observe(element);

      return () => {
        element.removeEventListener("scroll", onScroll);
        element.removeEventListener("wheel", onWheel);
        element.removeEventListener("touchmove", onTouchMove);
        element.removeEventListener("focusin", onFocusIn);
        document.removeEventListener("pointerdown", onPointerDown, true);
        document.removeEventListener("keydown", onKeyDown, true);
        resize?.disconnect();
        if (stick.current === controller) stick.current = null;
      };
    },
    [stick, onPinnedChange],
  );
}

/**
 * A ref for what opens under a list or a form with its own answer, or in their place (a review): a
 * small window may have it open out of sight, so it is brought into view as it appears, and from
 * its head when it is taller than what scrolls it. How much room each keeps from the edge is its
 * `scroll-margin`.
 */
export const bringIntoView: RefCallback<HTMLElement> = (element) => {
  element?.scrollIntoView({ block: "nearest" });
  element?.firstElementChild?.scrollIntoView({ block: "nearest" });
};

/** Whether the media query matches now, following its changes; `false` without a window. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(query).matches,
    () => false,
  );
}
