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
 * A part told in chapters: a short list to choose from, and one stage that shows the chosen
 * chapter's scene.
 *
 *   <Chapters id="handoff" chapters={CHAPTERS} className="…">
 *     …the heading (`id="handoff-title"`), the lead, anything, laid out as the part likes…
 *     <ChapterList />
 *     <ChapterScenes />
 *   </Chapters>
 *
 * The list is a radio group and the stylesheet does the choosing (`:has(:checked)`, stories.css),
 * so it works without scripts: every scene is printed at its end and one is seen at a time. All the
 * words of the list are there all the time, so choosing moves nothing on the page.
 *
 * With scripts the part tells itself. The chosen scene plays, a bar over its chapter fills in step
 * with it, and a while after its end the next chapter follows, round and round while the stage is
 * well in view, until somebody chooses: from then on theirs stays, and `<ChapterList again />` puts
 * a button to play it once more at the end of its line. Going from one to the next is a cut. The old
 * scene is gone at once, and the new one, which stands at its beginning by then, brings its own
 * things in; two are never seen over each other.
 *
 * `fresh` has every scene made anew each time it is chosen, so nothing of the last time is seen
 * going back, and has the first one stand at its beginning before it plays. Without it a scene
 * stays as it is and goes back to its first beat, for a part that moves the scenes themselves.
 *
 * A scene that uses `usePlay` (scene.tsx) needs to do nothing: it plays while it is chosen, begins
 * again each time it is, tells the bar about its beats and says when it is over. One that keeps its
 * own time asks `useChapter()` and does those four things itself. What a reader presses inside a
 * scene calls `hold()`, so the part does not go on from under their hand.
 *
 * Where motion is not welcome nothing follows by itself, the bar is full, and choosing shows the
 * finished picture. A link to a chapter's `id` goes to the part and chooses it. The colours are the
 * part's own to set: --chapter-ink, --chapter-soft, --chapter-line and --chapter-bar.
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
  /** How many times it has been chosen since the page was printed: each is a new beginning. */
  readonly turn: number;
  /** Whether a reader chose. The part no longer goes on by itself. */
  readonly held: boolean;
  /** Whether a scene is made anew for each turn, and stands at its beginning before the first. */
  readonly fresh: boolean;
  /**
   * The bar goes to this share of its length in this many ms, from where it is, or from `from`.
   * Every beat of a scene says where it will have come to and how long it takes.
   */
  readonly fill: (to: number, ms: number, from?: number) => void;
  /** The scene is over, and has stood for a while where the part goes on by itself. */
  readonly over: () => void;
  /** Stay with this one: somebody has a hand in it. */
  readonly hold: () => void;
}

const Current = createContext<ChapterState | null>(null);

/** The chapter a scene is in, or null where it stands on its own. */
export const useChapter = (): ChapterState | null => useContext(Current);

interface Place {
  readonly at: number;
  /** The one before it. */
  readonly left: number | null;
  readonly turns: readonly number[];
  readonly held: boolean;
  /** The chosen scene stands at its end. */
  readonly ended: boolean;
}
type Move = { readonly to?: number; readonly held?: boolean; readonly ended?: boolean };

const moved = (place: Place, move: Move): Place => {
  const { to, held = place.held, ended = place.ended } = move;
  if (to === undefined)
    return held === place.held && ended === place.ended ? place : { ...place, held, ended };
  return {
    at: to,
    left: to === place.at ? place.left : place.at,
    turns: place.turns.map((n, at) => (at === to ? n + 1 : n)),
    held,
    ended: false,
  };
};

const Part = createContext<{
  readonly id: string;
  readonly chapters: readonly Chapter[];
  readonly states: readonly ChapterState[];
  readonly left: number | null;
  /** The one somebody chose and saw to its end. */
  readonly again: number | null;
  readonly fresh: boolean;
  readonly pick: (at: number) => void;
  readonly hold: () => void;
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
  className = "",
  fresh = false,
  children,
}: {
  id: string;
  chapters: readonly Chapter[];
  className?: string;
  fresh?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const bars = useRef<(HTMLElement | null)[]>([]);
  const [{ at, left, turns, held, ended }, move] = useReducer(moved, {
    at: 0,
    left: null,
    turns: chapters.map(() => 0),
    held: false,
    ended: false,
  });
  const radios = useCallback(
    () => Array.from(box.current?.querySelectorAll<HTMLInputElement>(".chapter > input") ?? []),
    [],
  );
  const pick = useCallback((to: number) => move({ to, held: true }), []);
  const hold = useCallback(() => move({ held: true }), []);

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
        turn: turns[index] ?? 0,
        held,
        fresh,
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
        over: () => move(held ? { ended: true } : { to: (index + 1) % chapters.length }),
        hold,
      })),
    [chapters, at, turns, held, fresh, hold],
  );
  const again = held && ended ? at : null;
  const part = useMemo(
    () => ({ id, chapters, states, left, again, fresh, pick, hold, bars }),
    [id, chapters, states, left, again, fresh, pick, hold],
  );
  return (
    <section
      className={`chapters ${className}`.trim()}
      id={id}
      aria-labelledby={`${id}-title`}
      ref={box}
      data-zone=""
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

/** The chapters to choose from. With `again` the one that has come to its end offers itself anew. */
export function ChapterList({
  className = "",
  again = false,
}: {
  className?: string;
  again?: boolean;
}) {
  const { id, chapters, again: ended, pick, hold, bars } = usePart();
  return (
    <div
      className={`chapter-list ${className}`.trim()}
      role="radiogroup"
      aria-labelledby={`${id}-title`}
      {...keys}
      // The keyboard has come to the list: it stays as it is until something is chosen.
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) hold();
      }}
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
          {again && (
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

/**
 * Every chapter's scene, one over the other in one place, of which the chosen one is seen. With
 * scripts it is marked `data-on` and the one before it `data-left`, for a stylesheet that has one
 * slide over the other, and the place itself `data-turned` once another has been chosen.
 */
export function ChapterScenes({ className = "" }: { className?: string }) {
  const { chapters, states, left, fresh } = usePart();
  return (
    <div
      className={`chapter-scenes ${className}`.trim()}
      data-turned={left === null ? undefined : ""}
    >
      {chapters.map(({ name, scene }, index) => (
        <div
          className="chapter-scene"
          data-scene={name}
          data-on={states[index]?.on ? "" : undefined}
          data-left={index === left ? "" : undefined}
          key={name}
        >
          <Current value={states[index] ?? null}>
            <Fragment key={fresh ? states[index]?.turn : 0}>{scene}</Fragment>
          </Current>
        </div>
      ))}
    </div>
  );
}
