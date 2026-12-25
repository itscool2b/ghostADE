import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StorageStatus } from "../../bindings";
import { openAhead } from "../../lib/chat/ahead";
import type { ChatStore } from "../../lib/chat/chatStore";
import type { Transport } from "../../lib/chat/transport";
import { focusTyping, typing } from "../../lib/typing";

/** What the pane shows: a chat, with its store if it was joined ahead of its view, or none. */
interface Shown {
  readonly id: string | null;
  readonly store: ChatStore | null;
}

const NONE: Shown = { id: null, store: null };

export interface OpenChat {
  /** The chat in the pane. */
  readonly selected: string | null;
  /** The chat that was asked for and is on its way there: its row is the chosen one already. */
  readonly coming: string | null;
  /** The store the chat in the pane was joined with, for its view. */
  readonly joined: ChatStore | null;
  /**
   * Opens a chat. What stands in the pane stays until the chat can be drawn, a frame or two, and
   * the one takes the other's place in one step; `then` is what else changes with it.
   */
  readonly open: (id: string, then?: () => void) => void;
  /** Shows a chat, or none, at once, whatever was on its way. */
  readonly show: (id: string | null, store?: ChatStore) => void;
}

/** The chat the pane shows, and how one makes way for the next (lib/chat/ahead.ts). */
export function useOpenChat(transport: Transport, storage: StorageStatus | null): OpenChat {
  const [shown, setShown] = useState(NONE);
  const [coming, setComing] = useState<string | null>(null);
  const now = useRef(NONE);
  /** Every change has a number: a chat that answers after the next one was asked for is left. */
  const turn = useRef(0);
  const written = useRef(false);
  const stored = useRef(storage);
  stored.current = storage;

  const show = useCallback((id: string | null, store: ChatStore | null = null) => {
    turn.current += 1;
    setComing(null);
    if (now.current.id === id) {
      if (store !== now.current.store) store?.close();
      return;
    }
    // Its view closes it too, if it ever had one.
    now.current.store?.close();
    now.current = { id, store };
    written.current = typing();
    setShown(now.current);
  }, []);

  const open = useCallback(
    (id: string, then?: () => void) => {
      if (now.current.id === id) {
        then?.();
        show(id);
        return;
      }
      turn.current += 1;
      const asked = turn.current;
      setComing(id);
      void openAhead(id, transport, stored.current).then((store) => {
        if (turn.current !== asked) {
          store.close();
          return;
        }
        then?.();
        show(id, store);
      });
    },
    [transport, show],
  );

  // Whoever was writing goes on writing: the message box that went away gives the keyboard to the
  // one that takes its place, and it does not fall to nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The view that came is what it follows.
  useLayoutEffect(() => {
    if (written.current && document.activeElement === document.body) focusTyping();
    written.current = false;
  }, [shown]);

  // A chat still on its way as the screen goes is not opened any more.
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  return { selected: shown.id, coming, joined: shown.store, open, show };
}
