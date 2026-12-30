import { useEffect, useRef, useState } from "react";
import type { OtherComputer } from "../../bindings";

/** What the place of a chat shows of this computer: a chat, New chat, or neither. */
export interface Place {
  readonly chat: string | null;
  readonly composing: boolean;
}

/** What a computer's page is asked to show. Each is asked once, known by its object (lib/once.ts). */
export interface PageRequest {
  readonly chat: string | null;
}

const EMPTY: Place = { chat: null, composing: false };

/**
 * Which of the person's other computers is in the place of a chat. It is there for as long as no
 * chat and no New chat is: whatever opens one of those makes it go, and opening a computer makes
 * them go, as one chat goes for the next. Back brings what was there before.
 */
export function useOpenComputer({
  computers,
  selected,
  coming,
  composing,
  rests,
  has,
  show,
}: {
  /** The computers there are, or `null` until they were read. */
  readonly computers: readonly OtherComputer[] | null;
  readonly selected: string | null;
  /** The chat on its way to its place. */
  readonly coming: string | null;
  readonly composing: boolean;
  /** Nobody else moves the window: the tour shows chats, and puts back what was there. */
  readonly rests: boolean;
  /** Whether a chat still exists. */
  readonly has: (chat: string) => boolean;
  /** Shows a chat, New chat or neither. A chat takes the place once it can be drawn. */
  readonly show: (place: Place) => void;
}): {
  /** The computer to draw, and what its page is asked for. */
  readonly computer: OtherComputer | null;
  readonly request: PageRequest;
  readonly open: (id: string, chat?: string | null) => void;
  readonly back: () => void;
} {
  const [opened, setOpened] = useState<{
    readonly id: string;
    readonly request: PageRequest;
    readonly before: Place;
  } | null>(null);
  const free = selected === null && !composing;
  const found = computers?.find(({ id }) => id === opened?.id) ?? null;
  const computer = free ? found : null;

  const back = () => {
    if (!opened) return;
    const { before } = opened;
    const chat = before.chat !== null && has(before.chat) ? before.chat : null;
    // It stays until the chat that comes back can be drawn (useOpenChat.ts).
    if (chat === null) setOpened(null);
    show({ chat, composing: before.composing });
  };

  useEffect(() => {
    if (rests && !free) setOpened(null);
  }, [rests, free]);

  // Taken off the list, here or in Settings: what was there before it is there again.
  const gone = opened !== null && computers !== null && found === null;
  const leave = useRef(back);
  leave.current = back;
  useEffect(() => {
    if (gone) leave.current();
  }, [gone]);

  return {
    computer,
    request: opened?.request ?? EMPTY,
    open: (id, chat = null) => {
      setOpened({
        id,
        request: { chat },
        // From one computer to the next, Back still leads to the chat.
        before: computer && opened ? opened.before : { chat: coming ?? selected, composing },
      });
      show(EMPTY);
    },
    back,
  };
}
