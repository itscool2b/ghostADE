import { useEffect, useRef, useState } from "react";
import type { ChatSummary } from "../bindings";

type Standing = Pick<ChatSummary, "id" | "status" | "needs_attention" | "snoozed">;

/** The chats whose agent is on a turn. */
export const onATurn = (chats: readonly Standing[] | null): ReadonlySet<string> =>
  new Set((chats ?? []).filter((chat) => chat.status === "running").map((chat) => chat.id));

/**
 * How many of the chats that were on a turn have come to a good end, leaving out the open one and
 * those still set aside until later.
 */
export function finishedElsewhere(
  before: ReadonlySet<string>,
  chats: readonly Standing[] | null,
  open: string | null,
  second: string | null = null,
): number {
  return (chats ?? []).filter(
    (chat) =>
      before.has(chat.id) &&
      chat.id !== open &&
      chat.id !== second &&
      !chat.needs_attention &&
      !chat.snoozed &&
      (chat.status === "ready" || chat.status === "stopped"),
  ).length;
}

/** How many times an agent has finished in a chat nobody was looking at, since the app opened. */
export function useFinishes(
  chats: readonly Standing[] | null,
  open: string | null,
  second: string | null = null,
): number {
  const before = useRef<ReadonlySet<string>>(new Set());
  const [count, setCount] = useState(0);
  useEffect(() => {
    const ended = finishedElsewhere(before.current, chats, open, second);
    before.current = onATurn(chats);
    if (ended > 0) setCount((total) => total + ended);
  }, [chats, open, second]);
  return count;
}
