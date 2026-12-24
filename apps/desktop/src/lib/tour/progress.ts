/**
 * How far each chapter of the tour has been walked, so one left half way goes on where it was left.
 * It is kept on this device for each profile.
 *
 * What a profile has seen is another thing (seen.ts): that decides what is offered, and a no counts
 * there as all of it. A stop counts as walked once the tour has gone on from it, or could not show
 * it in the chat at hand.
 */
import type { TourStop, TourTopic } from "./stops";

const PREFIX = "ghost.tour-walked.";

export interface WalkStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const device = (): WalkStorage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** The stops `profile` has walked. Nothing kept, or nothing readable, is none. */
export function readWalked(profile: string, storage = device()): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(PREFIX + profile) ?? "[]");
    return new Set(
      Array.isArray(kept) ? kept.filter((stop): stop is string => typeof stop === "string") : [],
    );
  } catch {
    return new Set();
  }
}

/** Adds `stops` to what `profile` has walked, and answers all of it. */
export function keepWalked(
  profile: string,
  stops: readonly string[],
  storage = device(),
): ReadonlySet<string> {
  const walked = new Set([...readWalked(profile, storage), ...stops]);
  try {
    storage?.setItem(PREFIX + profile, JSON.stringify([...walked]));
  } catch {
    // A full or blocked storage costs a chapter its place, not the tour.
  }
  return walked;
}

export interface Chapter {
  readonly stops: readonly TourStop[];
  /** How many of them have been walked. */
  readonly walked: number;
  /** Where it goes on: its first stop not walked yet, and its beginning once all are. */
  readonly from: number;
}

/** A chapter as it stands: the stops it has among those `available`, and how far it has been walked. */
export function chapter(
  topic: TourTopic,
  available: readonly TourStop[],
  walked: ReadonlySet<string>,
): Chapter {
  const stops = available.filter((stop) => stop.topic === topic);
  return {
    stops,
    walked: stops.filter((stop) => walked.has(stop.id)).length,
    from: Math.max(
      0,
      stops.findIndex((stop) => !walked.has(stop.id)),
    ),
  };
}
