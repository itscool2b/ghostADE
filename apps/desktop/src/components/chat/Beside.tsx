import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatSummary, StorageStatus } from "../../bindings";
import { readBeside, saveBeside } from "../../lib/beside";
import type { Transport } from "../../lib/chat/transport";
import { useMediaQuery } from "../../lib/hooks";
import { focusTyping } from "../../lib/typing";
import { type OpenChat, useOpenChat } from "./useOpenChat";
import "./beside.css";

type Position = "left" | "right";
const other = (side: Position) => (side === "left" ? "right" : "left");

export interface Frame {
  readonly side: Position;
  readonly focused: boolean;
  readonly focus: () => void;
  readonly close: () => void;
}

/**
 * A store stays on its side across focus changes. Following a sidebar row replaces
 * only the focused store. A press on a chat already on screen never attaches it twice.
 */
export function useBeside(
  transport: Transport,
  storage: StorageStatus | null,
  profile: string,
  chats: readonly ChatSummary[] | null,
  active: boolean,
) {
  const left = useOpenChat(transport, storage);
  const right = useOpenChat(transport, storage);
  const wide = useMediaQuery("(min-width: 1200px)");
  const [initial] = useState(() => readBeside(profile));
  const [share, setShare] = useState(initial.share);
  const [side, setSide] = useState<Position>("left");
  const focused = side === "left" ? left : right;
  const sibling = side === "left" ? right : left;
  const both = !!left.selected && !!right.selected;
  const restore = useRef(true);
  const [restored, setRestored] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useLayoutEffect(() => {
    if (!chats || !restore.current) return;
    restore.current = false;
    if (
      wide &&
      initial.left &&
      initial.right &&
      !left.selected &&
      !left.coming &&
      chats.some((c) => c.id === initial.left) &&
      chats.some((c) => c.id === initial.right)
    ) {
      left.show(initial.left);
      right.show(initial.right);
      setSide(initial.focus);
    }
    setRestored(true);
  }, [chats, initial, wide, left.selected, left.coming, left.show, right.show]);

  useEffect(() => {
    if (!restored) return;
    saveBeside(profile, {
      share,
      focus: side,
      left: both ? left.selected : null,
      right: both ? right.selected : null,
    });
  }, [both, profile, restored, share, side, left.selected, right.selected]);

  const focus = useCallback((at: Position, keyboard = true) => {
    setSide(at);
    if (keyboard) requestAnimationFrame(() => focusTyping());
  }, []);

  const close = useCallback(
    (at: Position) => {
      const leave = at === "left" ? left.show : right.show;
      leave(null);
      focus(other(at));
    },
    [left.show, right.show, focus],
  );

  useLayoutEffect(() => {
    if (!both) return;
    if (!wide) {
      close(other(side));
      return;
    }
    if (!chats) return;
    // Losing one of two chats to deletion still leaves the other in place.
    if (!chats.some((c) => c.id === left.selected)) close("left");
    else if (!chats.some((c) => c.id === right.selected)) close("right");
  }, [wide, both, side, left.selected, right.selected, close, chats]);

  const open = useCallback<OpenChat["open"]>(
    (id, also, ms) => {
      if (sibling.selected === id || sibling.coming === id) {
        also?.();
        focus(other(side));
        return Promise.resolve();
      }
      return focused.open(id, also, ms);
    },
    [sibling.selected, sibling.coming, focus, side, focused.open],
  );

  const show = useCallback<OpenChat["show"]>(
    (id, store) => {
      if (id === null) {
        left.show(null);
        right.show(null);
        setSide("left");
        return;
      }
      if (id === sibling.selected) {
        store?.close();
        focus(other(side));
        return;
      }
      focused.show(id, store);
    },
    [left.show, right.show, focus, focused.show, sibling.selected, side],
  );

  const beside = useCallback(
    (id?: string) => {
      if (!id && both) {
        close(other(side));
        return;
      }
      const target =
        id && id !== focused.selected
          ? id
          : chats?.find((c) => c.id !== focused.selected && !c.snoozed)?.id;
      if (!target) {
        setNotice("Open another chat first.");
        return;
      }
      if (!focused.selected || !wide) {
        if (!wide) setNotice("Two chats need a window at least 1200 pixels wide.");
        void open(target);
        return;
      }
      if (target === focused.coming || target === sibling.coming) return;
      sibling.show(target);
      focus(other(side));
    },
    [
      both,
      side,
      focused.selected,
      focused.coming,
      chats,
      wide,
      open,
      sibling.show,
      sibling.coming,
      focus,
      close,
    ],
  );

  useEffect(() => {
    if (!active || !focused.selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.altKey ||
        document.querySelector("dialog[open]")
      )
        return;
      if (event.code === "Backslash" || event.key === "\\") {
        event.preventDefault();
        beside();
        return;
      }
      if (both && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        focus(event.key === "ArrowLeft" ? "left" : "right");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, both, focused.selected, beside, focus]);

  const frames = ([left, right] as const).flatMap((pane, index) => {
    const at: Position = index === 0 ? "left" : "right";
    if (!pane.selected) return [];
    const frame: Frame | undefined = both
      ? { side: at, focused: at === side, focus: () => focus(at, false), close: () => close(at) }
      : undefined;
    return [{ id: pane.selected, joined: pane.joined, frame }];
  });
  return {
    selected: focused.selected,
    coming: focused.coming,
    second: sibling.selected,
    frames,
    both,
    side,
    open,
    show,
    beside,
    wide,
    share,
    setShare,
    notice,
  };
}
