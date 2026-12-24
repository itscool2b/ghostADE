import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { type Beats, useBeats } from "../motion";
import { useChapter } from "./Chapters";
import { Glyph } from "./Glyph";
import { cheer, watch } from "./Thread";

/**
 * A scene: a few seconds of the app at work, drawn on the page from its own parts (styles/mock.css,
 * styles/scenes.css), told as moments one after another. A drawing asks whether a moment has come
 * and draws what is true then; the stylesheet carries it from one to the next, on position, scale
 * and opacity. The printed page is the end of it, which is also what stands under reduced motion.
 * In a chapter (Chapters.tsx) it plays while its chapter is chosen, and from its beginning each time.
 */
export interface Moment {
  readonly name: string;
  /** How long it holds, in ms. */
  readonly ms: number;
  /** The part the hand goes to (`data-hand` in the drawing). Left out it stays; null puts it away. */
  readonly hand?: string | null;
  /** The hand presses what it is on. */
  readonly press?: boolean;
  /** The page's ghost is pleased with it. */
  readonly cheer?: boolean;
}

export interface Play extends Beats {
  /** Whether the scene has come to this moment. */
  since(name: string): boolean;
  /** Whether it is between these two moments: from the first, until the second. */
  during(from: string, until: string): boolean;
  /** Plays on from this moment. */
  playFrom(name: string): void;
  /** Where the hand is, and whether it presses. */
  readonly on: string | null;
  readonly down: boolean;
  readonly cheers: boolean;
}

/** The hand goes to a part and presses it: the two moments nearly every scene is made of. */
export const press = (hand: string, reach = 760): readonly Moment[] => [
  { name: `to-${hand}`, ms: reach, hand },
  { name: `press-${hand}`, ms: 190, press: true },
];

/** How long a scene's end stands before the next chapter follows, in ms. */
const REST = 1600;
const sum = (times: readonly number[]) => times.reduce((all, ms) => all + ms, 0);

export function usePlay(
  box: RefObject<Element | null>,
  moments: readonly Moment[],
  { share, ready = true }: { share?: number; ready?: boolean } = {},
): Play {
  const chapter = useChapter();
  /** One more beat after the end, in a part that goes on by itself. */
  const rests = chapter?.held === false;
  const times = useMemo(
    () => [...moments.map(({ ms }) => ms), ...(rests ? [REST] : [])],
    [moments, rests],
  );
  const beats = useBeats(box, times, {
    share,
    ready: ready && (chapter?.on ?? true),
    turn: chapter?.turn,
    waits: chapter?.fresh,
  });
  const { beat, started, runs } = beats;
  const over = started && beat >= times.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each beat tells the bar once.
  useEffect(() => {
    if (!chapter?.on) return;
    if (runs)
      chapter.fill(
        sum(times.slice(0, beat + 1)) / sum(times),
        times[beat] ?? 0,
        beat ? undefined : 0,
      );
    else if (over) chapter.over();
  }, [chapter?.on, runs, over, beat, times]);
  const done = beat >= moments.length;
  const place = (name: string) => moments.findIndex((moment) => moment.name === name);
  let on: string | null = null;
  for (let at = Math.min(beat, moments.length - 1); at >= 0; at -= 1) {
    const hand = moments[at]?.hand;
    if (hand !== undefined) {
      on = hand;
      break;
    }
  }
  return {
    ...beats,
    done,
    replay: () => {
      chapter?.hold();
      beats.replay();
    },
    since: (name) => beat >= place(name),
    during: (from, until) => beat >= place(from) && beat < place(until),
    playFrom: (name) => beats.from(place(name)),
    on: started && !done ? on : null,
    down: moments[beat]?.press === true,
    cheers: started && moments[beat]?.cheer === true,
  };
}

/** One of a scene's parts, unseen until its moment has come. */
export const part = (here: boolean) => ({ "data-part": "", "data-in": here ? "" : undefined });

/**
 * Where the hand points on a part: a little under its middle, so its name can still be read, or at
 * the shares of its width and height it asks for (`data-grip="0.6 0.4"`). Taken from where the part
 * is laid out, whatever its own arrival is doing to it.
 */
function grip(part: HTMLElement, stage: HTMLElement): readonly [x: number, y: number] {
  const [across = 0.5, down = 0.62] = part.dataset.grip?.split(" ").map(Number) ?? [];
  let x = part.offsetWidth * across;
  let y = part.offsetHeight * down;
  for (let at: Element | null = part; at instanceof HTMLElement && at !== stage; ) {
    x += at.offsetLeft;
    y += at.offsetTop;
    at = at.offsetParent;
  }
  return [x, y];
}

/** The ground a scene plays on. What it shows is said once, in `label`, for whoever cannot see it. */
export function Scene({
  box,
  play,
  className,
  label,
  children,
}: {
  box: RefObject<HTMLDivElement | null>;
  play: Play;
  className: string;
  label?: string;
  children: ReactNode;
}) {
  const hand = useRef<HTMLSpanElement>(null);
  /** The hand is on the scene already. */
  const out = useRef(false);
  const { on, down, cheers, started, done, beat, replay } = play;
  // In a chapter the list has the button for once more (Chapters.tsx).
  const alone = useChapter() === null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each moment lays the parts out anew.
  useLayoutEffect(() => {
    const ground = box.current;
    const pointer = hand.current;
    const target = on === null ? null : ground?.querySelector<HTMLElement>(`[data-hand="${on}"]`);
    if (!ground || !pointer || !target) {
      out.current = false;
      return;
    }
    const [x, y] = grip(target, ground);
    if (!out.current) {
      // It comes from nearby, not across everything that is there to be read.
      out.current = true;
      pointer.style.transition = "none";
      pointer.style.translate = `${Math.round(x + 64)}px ${Math.round(y + 44)}px`;
      void pointer.offsetWidth;
      pointer.style.transition = "";
    }
    pointer.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    if (down) target.setAttribute("data-hit", "");
    else watch(target, 1.3);
    return () => target.removeAttribute("data-hit");
  }, [box, on, down, beat]);
  useEffect(() => {
    if (cheers) cheer();
  }, [cheers]);
  return (
    <>
      <div className={`ui scene ${className}`} ref={box} data-started={started ? "" : undefined}>
        {label ? <p className="sr-only">{label}</p> : null}
        {children}
        <span
          className="hand"
          ref={hand}
          data-on={on === null ? undefined : ""}
          data-down={down ? "" : undefined}
          aria-hidden="true"
        >
          <svg viewBox="0 0 22 24" aria-hidden="true" focusable="false">
            <path d="M3.2 2.4 18.6 13.3l-7 1.3-3.7 6.1Z" />
          </svg>
        </span>
      </div>
      {alone && <Replay on={started && done} onClick={replay} />}
    </>
  );
}

/** Once more, at a scene's corner; it comes when the scene has ended. */
export function Replay({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="replay"
      data-on={on ? "" : undefined}
      aria-label="Play it again"
      onClick={onClick}
    >
      <Glyph name="replay" />
    </button>
  );
}

/** Words typed a letter at a time while `on`, and never half a letter. */
export function Typed({ on, children }: { on: boolean; children: string }) {
  return (
    <span className="app-typed" data-on={on ? "" : undefined}>
      {Array.from(children, (letter, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: A letter is its place in the line.
        <span key={at} style={{ "--at": at } as CSSProperties}>
          {letter}
        </span>
      ))}
    </span>
  );
}
