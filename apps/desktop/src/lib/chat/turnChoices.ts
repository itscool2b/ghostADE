import { useCallback, useRef, useSyncExternalStore } from "react";
import { cutAt } from "../format";
import { keep } from "../same";
import type { ChatStore } from "./chatStore";
import type { Transcript } from "./transcript";

/** A turn as something to choose: the message that began it, cut to one line and whole. */
export interface TurnChoice {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}

/** The loaded turns, the newest first. */
export function turnChoices({ segments, items }: Transcript): readonly TurnChoice[] {
  return segments
    .flatMap(({ turnId, itemKeys }) => {
      if (!turnId) return [];
      const sent = itemKeys.map((key) => items.get(key)).find((item) => item?.kind === "user");
      const text = sent?.kind === "user" ? sent.text : "";
      return [{ id: turnId, label: sent ? cutAt(text, 70) : "Earlier turn", text }];
    })
    .reverse();
}

const NONE: readonly TurnChoice[] = [];

/** A chat's turns, the same list for as long as they read the same: an answer that grows is no news. */
export function useTurnChoices(store: ChatStore): readonly TurnChoice[] {
  const last = useRef(NONE);
  const read = useCallback(() => {
    last.current = keep(last.current, turnChoices(store.getSnapshot().transcript));
    return last.current;
  }, [store]);
  return useSyncExternalStore(store.subscribe, read, read);
}
