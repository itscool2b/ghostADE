import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { useLocation } from "react-router";
import { Glyph } from "./Glyph";

/**
 * Native radios choose the visible scene, including before hydration and without scripts.
 * A direct selection takes priority over scroll progress. Continuous stories advance
 * when each scene finishes. Single scenes offer replay instead.
 */
export interface Chapter {
  /** What it is called in the part: the value of its radio. */
  readonly name: string;
  /** Its id in the page, for links to it. */
  readonly id?: string;
  readonly title: string;
  readonly text: ReactNode;
  readonly scene: ReactNode;
}

/** What a scene knows of the chapter it is in. */
export interface ChapterState {
  /** Whether it is the one on the stage. */
  readonly on: boolean;
  readonly paused: boolean;
  /** How many times it has been chosen since the page was printed: each is a new beginning. */
  readonly turn: number;
  /**
   * The bar goes to this share of its length in this many ms, from where it is, or from `from`.
   * Every beat of a scene says where it will have come to and how long it takes.
   */
  readonly fill: (to: number, ms: number, from?: number) => void;
  /** The scene is over. */
  readonly over: () => void;
}

const Current = createContext<ChapterState | null>(null);

/** The chapter a scene is in, or null where it stands on its own. */
export const useChapter = (): ChapterState | null => useContext(Current);

interface Place {
  readonly at: number;
  readonly turns: readonly number[];
  /** The chosen scene stands at its end. */
  readonly ended: boolean;
}
type Move = { readonly to?: number; readonly ended?: boolean };

const moved = (place: Place, move: Move): Place => {
  const { to, ended = place.ended } = move;
  if (to === undefined) return ended === place.ended ? place : { ...place, ended };
  return {
    at: to,
    turns: place.turns.map((n, at) => (at === to ? n + 1 : n)),
    ended: false,
  };
};

const Part = createContext<{
  readonly id: string;
  readonly chapters: readonly Chapter[];
  readonly states: readonly ChapterState[];
  /** The one somebody chose and saw to its end. */
  readonly again: number | null;
  readonly loop: boolean;
  readonly pick: (at: number) => void;
  readonly bars: { readonly current: (HTMLElement | null)[] };
} | null>(null);

function usePart() {
  const part = useContext(Part);
  if (!part) throw new Error("A list or a stage of chapters belongs inside <Chapters>.");
  return part;
}

export function Chapters({
  id,
  chapters,
  followScroll = false,
  loop = false,
  paused = false,
  className = "",
  children,
}: {
  id: string;
  chapters: readonly Chapter[];
  followScroll?: boolean;
  loop?: boolean;
  paused?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const bars = useRef<(HTMLElement | null)[]>([]);
  const [{ at, turns, ended }, move] = useReducer(moved, {
    at: 0,
    turns: chapters.map(() => 0),
    ended: false,
  });
  const radios = useCallback(
    () => Array.from(box.current?.querySelectorAll<HTMLInputElement>(".chapter > input") ?? []),
    [],
  );
  const manual = useRef(false);
  const pick = useCallback((to: number) => {
    manual.current = true;
    move({ to });
  }, []);

  // CSS supplies the extra distance only when the story fits, scripting is enabled and motion
  // is welcome. The reader can leave the story in either direction by scrolling normally.
  useEffect(() => {
    const track = box.current;
    const pin = track?.querySelector<HTMLElement>("[data-chapter-pin]");
    if (!followScroll || !track || !pin || !("IntersectionObserver" in window)) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (manual.current) return;
      const distance = track.offsetHeight - pin.offsetHeight;
      if (distance <= 1) return;
      const offset = pin.getBoundingClientRect().top - track.getBoundingClientRect().top;
      const next = Math.max(
        0,
        Math.min(chapters.length - 1, Math.floor((offset / distance) * chapters.length)),
      );
      if (!radios()[next]?.checked) move({ to: next });
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const pause = () => {
      window.removeEventListener("scroll", request);
      window.removeEventListener("resize", request);
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) {
        if (!chapters.some(({ id }) => id && location.hash === `#${id}`)) manual.current = false;
        pause();
        return;
      }
      request();
      window.addEventListener("scroll", request, { passive: true });
      window.addEventListener("resize", request);
    });
    observer.observe(track);
    return () => {
      observer.disconnect();
      pause();
    };
  }, [followScroll, chapters, radios]);

  // The radio turns with the scene's new beginning, in the same frame, so neither is seen without
  // the other.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each turn sets it, the first one never.
  useLayoutEffect(() => {
    const radio = radios()[at];
    if (radio && turns[at]) radio.checked = true;
  }, [at, turns]);
  // Somebody was faster than the scripts.
  useEffect(() => {
    const chosen = radios().findIndex((radio) => radio.checked);
    if (chosen > 0) pick(chosen);
  }, [radios, pick]);
  const { hash, key } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: The same link again chooses it again.
  useEffect(() => {
    const linked = chapters.findIndex((chapter) => chapter.id && `#${chapter.id}` === hash);
    if (linked < 0) return;
    pick(linked);
    // The keyboard followed the link: it goes on from the chapter.
    if (document.activeElement?.id === chapters[linked]?.id)
      radios()[linked]?.focus({ preventScroll: true });
  }, [hash, key]);

  const states = useMemo(
    () =>
      chapters.map((_, index) => ({
        on: index === at,
        paused,
        turn: turns[index] ?? 0,
        fill: (to: number, ms: number, from?: number) => {
          move({ ended: false });
          const bar = bars.current[index];
          if (!bar) return;
          if (from !== undefined) {
            bar.style.setProperty("--for", "0ms");
            bar.style.setProperty("--to", String(from));
            void bar.offsetWidth;
          }
          bar.style.setProperty("--for", `${ms}ms`);
          bar.style.setProperty("--to", String(to));
        },
        over: () => move(loop ? { to: (index + 1) % chapters.length } : { ended: true }),
      })),
    [chapters, at, turns, loop, paused],
  );
  const again = ended ? at : null;
  const part = useMemo(
    () => ({ id, chapters, states, again, loop, pick, bars }),
    [id, chapters, states, again, loop, pick],
  );
  return (
    <section
      className={`chapters ${className}`.trim()}
      id={id}
      aria-labelledby={`${id}-title`}
      ref={box}
    >
      {/* Where a link to a chapter goes: the part's own beginning, so all of it is in view. */}
      {chapters.map((chapter) =>
        chapter.id ? <span className="chapter-anchor" id={chapter.id} key={chapter.id} /> : null,
      )}
      <Part value={part}>{children}</Part>
    </section>
  );
}

/**
 * For a group of radios whose ring is drawn round something else: Safari forgets `:focus-visible`
 * when an arrow goes from one to the next, so the group says that the keyboard is at work in it.
 */
export const keys = {
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
    event.currentTarget.dataset.keys = "";
  },
  onPointerDown: (event: PointerEvent<HTMLElement>) => {
    delete event.currentTarget.dataset.keys;
  },
};

/** Selecting a title always starts its scene again. */
export function ChapterList({ className = "" }: { className?: string }) {
  const { id, chapters, again: ended, loop, pick, bars } = usePart();
  return (
    <div
      className={`chapter-list ${className}`.trim()}
      role="radiogroup"
      aria-labelledby={`${id}-title`}
      {...keys}
    >
      {chapters.map(({ name, title, text }, index) => (
        <div className="chapter" key={name}>
          <span className="chapter-bar" aria-hidden="true">
            <i
              ref={(bar) => {
                bars.current[index] = bar;
              }}
            />
          </span>
          <input
            className="sr-only"
            type="radio"
            id={`${id}-${name}`}
            name={`${id}-chapter`}
            value={name}
            defaultChecked={index === 0}
            aria-describedby={`${id}-${name}-text`}
            onClick={() => pick(index)}
          />
          <h3>
            <label htmlFor={`${id}-${name}`}>{title}</label>
          </h3>
          <p id={`${id}-${name}-text`}>{text}</p>
          {!loop && (
            <button
              type="button"
              className="chapter-again"
              data-on={index === ended ? "" : undefined}
              aria-label={`Play it again: ${title}`}
              onClick={() => pick(index)}
            >
              <Glyph name="replay" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** The checked radio reveals a scene. A fresh instance plays on each visit. */
export function ChapterScenes() {
  const { chapters, states } = usePart();
  return (
    <div className="chapter-scenes">
      {chapters.map(({ name, scene }, index) => (
        <div
          className="chapter-scene"
          data-scene={name}
          data-on={states[index]?.on ? "" : undefined}
          key={name}
        >
          <Current value={states[index] ?? null}>
            <Fragment key={states[index]?.turn}>{scene}</Fragment>
          </Current>
        </div>
      ))}
    </div>
  );
}
