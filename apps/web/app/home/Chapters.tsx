import {
  createContext,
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
 * well in view, until somebody chooses: from then on theirs stays, with a button to play it again.
 * Going from one to the next is a cut. The old scene is gone at once, and the new one, which stands
 * at its beginning by then, brings its own things in; two are never seen over each other.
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
  /** Whether a reader chose. The part no longer goes on by itself, and a scene offers its replay. */
  readonly held: boolean;
  /**
   * The bar goes to this share of its length in this many ms, from where it is, or from `from`.
   * Every beat of a scene says where it will have come to and how long it takes.
   */
  readonly fill: (to: number, ms: number, from?: number) => void;
  /** The scene is over and has stood for a while. */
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
}
type Move = { readonly to?: number; readonly held?: boolean };

const moved = (place: Place, { to, held }: Move): Place => ({
  at: to ?? place.at,
  left: to === undefined || to === place.at ? place.left : place.at,
  turns: to === undefined ? place.turns : place.turns.map((n, at) => (at === to ? n + 1 : n)),
  held: place.held || held === true,
});

const Part = createContext<{
  readonly id: string;
  readonly chapters: readonly Chapter[];
  readonly states: readonly ChapterState[];
  readonly left: number | null;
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
  children,
}: {
  id: string;
  chapters: readonly Chapter[];
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const bars = useRef<(HTMLElement | null)[]>([]);
  const [{ at, left, turns, held }, move] = useReducer(moved, {
    at: 0,
    left: null,
    turns: chapters.map(() => 0),
    held: false,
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
        fill: (to: number, ms: number, from?: number) => {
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
        over: () => {
          if (!held) move({ to: (index + 1) % chapters.length });
        },
        hold,
      })),
    [chapters, at, turns, held, hold],
  );
  const part = useMemo(
    () => ({ id, chapters, states, left, pick, hold, bars }),
    [id, chapters, states, left, pick, hold],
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

/** The chapters to choose from. */
export function ChapterList({ className = "" }: { className?: string }) {
  const { id, chapters, pick, hold, bars } = usePart();
  return (
    <div
      className={`chapter-list ${className}`.trim()}
      role="radiogroup"
      aria-labelledby={`${id}-title`}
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
        </div>
      ))}
    </div>
  );
}

/**
 * Every chapter's scene, one over the other in one place, of which the chosen one is seen. With
 * scripts it is marked `data-on` and the one before it `data-left`, for a stylesheet that has one
 * slide over the other.
 */
export function ChapterScenes({ className = "" }: { className?: string }) {
  const { chapters, states, left } = usePart();
  return (
    <div className={`chapter-scenes ${className}`.trim()}>
      {chapters.map(({ name, scene }, index) => (
        <div
          className="chapter-scene"
          data-scene={name}
          data-on={states[index]?.on ? "" : undefined}
          data-left={index === left ? "" : undefined}
          key={name}
        >
          <Current value={states[index] ?? null}>{scene}</Current>
        </div>
      ))}
    </div>
  );
}
