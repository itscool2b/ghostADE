import { useEffect, useRef } from "react";

/**
 * What a screen is asked to do once: open this chat, take the tour. Whoever asks keeps the request in
 * its state, where the screen finds it again when it comes back (the chats make way for Diagnostics
 * and for setup), and StrictMode mounts every screen twice. So what is done is kept here, outside
 * every screen. A request is known by its object: to ask for the same again is to make another one.
 */
const done = new WeakSet<object>();

export const isDone = (request: object): boolean => done.has(request);

export function markDone(request: object): void {
  done.add(request);
}

/**
 * Does what is asked, at once and once for each request. One that has to wait for something is not
 * for this: the screen may go meanwhile, so it is marked as it is answered (ChatsScreen's
 * `pendingOpen`).
 */
export function useRequest<T extends object>(
  request: T | undefined,
  answer: (request: T) => void,
): void {
  const latest = useRef(answer);
  latest.current = answer;
  useEffect(() => {
    if (!request || isDone(request)) return;
    markDone(request);
    latest.current(request);
  }, [request]);
}
