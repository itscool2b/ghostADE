import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { StorageStatus } from "../../bindings";
import { openAhead } from "../../lib/chat/ahead";
import type { ChatStore } from "../../lib/chat/chatStore";
import type { Transport } from "../../lib/chat/transport";
import { chatInterfaces } from "../../lib/chatInterface";
import { isWrittenIn, oweTyping } from "../../lib/typing";
import { keyAhead } from "./keysAhead";

/** What the pane shows: a chat, with its store if it was joined ahead of its view, or none. */
interface Shown {
  readonly id: string | null;
  readonly store: ChatStore | null;
}

/** A chat on its way to the pane. */
interface Ahead {
  readonly id: string;
  readonly store: ChatStore;
  /** What else changes with it. */
  readonly also: (() => void)[];
  /** Settles once it is in the pane, or was left. */
  readonly there: Promise<void>;
}

const NONE: Shown = { id: null, store: null };

/** Whoever is writing goes on writing in `chat`, there or on its way. */
const alongTo = (chat: string | null): void =>
  oweTyping(chat, chat !== null && chatInterfaces.of(chat) === "terminal");

export interface OpenChat {
  /** The chat in the pane. */
  readonly selected: string | null;
  /** The chat that was asked for and is on its way there: its row is the chosen one already. */
  readonly coming: string | null;
  /** The store the chat in the pane was joined with, for its view. */
  readonly joined: ChatStore | null;
  /**
   * Opens a chat. What stands in the pane stays until the chat can be drawn, a frame or two, and
   * the one takes the other's place in one step; `also` is what else changes with it. Settles once
   * it is there, or was left for another.
   */
  readonly open: (id: string, also?: () => void, ms?: number) => Promise<void>;
  /** Shows a chat, or none, at once, whatever was on its way. */
  readonly show: (id: string | null, store?: ChatStore) => void;
}

/** The chat the pane shows, and how one makes way for the next (lib/chat/ahead.ts). */
export function useOpenChat(transport: Transport, storage: StorageStatus | null): OpenChat {
  const [shown, setShown] = useState(NONE);
  const [coming, setComing] = useState<string | null>(null);
  const now = useRef(NONE);
  const ahead = useRef<Ahead | null>(null);
  const stored = useRef(storage);
  stored.current = storage;

  /** The chat on its way is not opened any more. */
  const leave = useCallback(() => {
    ahead.current?.store.close();
    ahead.current = null;
  }, []);

  const show = useCallback(
    (id: string | null, store: ChatStore | null = null) => {
      leave();
      setComing(null);
      if (now.current.id === id) {
        if (store !== now.current.store) store?.close();
        alongTo(id);
        return;
      }
      // Its view closes it too, if it ever had one.
      now.current.store?.close();
      now.current = { id, store };
      alongTo(id);
      setShown(now.current);
    },
    [leave],
  );

  const arrive = useCallback(() => {
    const came = ahead.current;
    if (came === null) return;
    ahead.current = null;
    // Drawn here and now: a key pressed before React got round to it would reach the other chat.
    flushSync(() => {
      for (const change of came.also) change();
      show(came.id, came.store);
    });
  }, [show]);

  const open = useCallback(
    (id: string, also?: () => void, ms?: number): Promise<void> => {
      const before = ahead.current;
      if (before?.id === id) {
        // Pressed twice, as a double click does. A second join would only end the first.
        if (also) before.also.push(also);
        return before.there;
      }
      if (now.current.id === id) {
        also?.();
        show(id);
        return Promise.resolve();
      }
      leave();
      const { store, ready } = openAhead(id, transport, stored.current, ms);
      const asked: Ahead = {
        id,
        store,
        also: also ? [also] : [],
        there: ready.then(() => {
          if (ahead.current === asked) arrive();
        }),
      };
      ahead.current = asked;
      setComing(id);
      alongTo(id);
      return asked.there;
    },
    [transport, show, arrive, leave],
  );

  // What is pressed while a chat is on its way is for that chat, not for the one that still stands
  // in the pane (keysAhead.ts).
  useEffect(() => {
    const pressed = (event: KeyboardEvent): void => {
      if (ahead.current === null || document.querySelector("dialog[open]")) return;
      const what = keyAhead(event);
      if (what === "brings") arrive();
      if (what !== "waits") return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    // One that nothing took would stop a turn: that of the chat in sight, which is not the one meant.
    const escaped = (event: KeyboardEvent): void => {
      if (ahead.current !== null && event.key === "Escape") event.stopPropagation();
    };
    // A dialog gives the keyboard back as it closes: Search, out of which the chat was opened, to
    // the message box of the one that is leaving.
    const reached = ({ target }: FocusEvent): void => {
      if (ahead.current !== null && isWrittenIn(target)) alongTo(ahead.current.id);
    };
    window.addEventListener("keydown", pressed, true);
    document.addEventListener("keydown", escaped);
    document.addEventListener("focusin", reached);
    return () => {
      window.removeEventListener("keydown", pressed, true);
      document.removeEventListener("keydown", escaped);
      document.removeEventListener("focusin", reached);
    };
  }, [arrive]);

  // A chat still on its way as the screen goes is not opened any more.
  useEffect(() => leave, [leave]);

  return { selected: shown.id, coming, joined: shown.store, open, show };
}
