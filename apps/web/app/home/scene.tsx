import { type RefObject, useEffect, useMemo } from "react";
import { type Beats, useBeats } from "../motion";
import { useChapter } from "./Chapters";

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
  /** Which control the finger touches. Left out it stays; null puts it away. */
  readonly hand?: string | null;
  /** The hand presses what it is on. */
  readonly press?: boolean;
}

export interface Play extends Beats {
  /** Whether the scene has come to this moment. */
  since(name: string): boolean;
  /** Whether it is between these two moments: from the first, until the second. */
  during(from: string, until: string): boolean;
  /** Where the hand is, and whether it presses. */
  readonly on: string | null;
  readonly down: boolean;
}

/** The hand goes to a part and presses it: the two moments nearly every scene is made of. */
export const press = (hand: string, reach = 760): readonly Moment[] => [
  { name: `to-${hand}`, ms: reach, hand },
  { name: `press-${hand}`, ms: 190, press: true },
];

const sum = (times: readonly number[]) => times.reduce((all, ms) => all + ms, 0);

export function usePlay(box: RefObject<Element | null>, moments: readonly Moment[]): Play {
  const chapter = useChapter();
  const times = useMemo(() => moments.map(({ ms }) => ms), [moments]);
  const beats = useBeats(box, times, {
    ready: chapter?.on ?? true,
    turn: chapter?.turn,
    waits: chapter !== null,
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
    since: (name) => beat >= place(name),
    during: (from, until) => beat >= place(from) && beat < place(until),
    on: started && !done ? on : null,
    down: moments[beat]?.press === true,
  };
}

/** One of a scene's parts, unseen until its moment has come. */
export const part = (here: boolean) => ({ "data-part": "", "data-in": here ? "" : undefined });
