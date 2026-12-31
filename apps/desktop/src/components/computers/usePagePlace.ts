import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { BrowserRect } from "../../bindings";
import { sameRect } from "../../lib/browser";
import { type Box, covered, focusFloats, overlaps } from "../../lib/browserOcclusion";
import type { ComputersApi } from "../../lib/computers";
import { keepLooking, type Looking } from "../../lib/keepLooking";

/** What opens over the page waits this long for the page's picture, and then goes without one. */
const PICTURE_MS = 220;
/** A page that comes back is drawn before its picture goes, so nothing flashes. */
const OVERLAP_MS = 60;
/** After the window comes back to the front: a press that brought it there has been heard by then. */
const SETTLED_MS = 60;

/** Where the page is to be. */
interface Place {
  readonly rect: BrowserRect | null;
  readonly visible: boolean;
}

const NOWHERE: Place = { rect: null, visible: false };

/** The last place that was said, of any page: the next one is said once it has been heard. */
const lines = new WeakMap<ComputersApi, Promise<unknown>>();

/**
 * Says a page's place after every place said before it. Two on their way at once may arrive the
 * other way about, and a page that was to go would stay over the chat that came.
 */
function inTurn(api: ComputersApi, id: string, { rect, visible }: Place): Promise<void> {
  const said = (lines.get(api) ?? Promise.resolve()).then(() => api.place(id, rect, visible));
  lines.set(
    api,
    said.catch(() => {}),
  );
  return said;
}

/** What somebody types in: the keyboard stays there. */
const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** The buttons of the folded sidebar that say their name now, beside it and so over the page. */
const TIPS =
  '.chat-app[data-sidebar-collapsed="true"] .chat-sidebar [data-tip]:is(:hover, :focus-visible)';
/** The most a tip takes: a gap and its largest width (shell.css). */
const TIP_REACH = 250;

/** Whether such a name is over `page`. It is drawn by a style and is no element to be found. */
function tipOver(page: Box): boolean {
  for (const button of document.querySelectorAll(TIPS)) {
    const { opacity, content } = getComputedStyle(button, "::after");
    if (Number(opacity) === 0 || content === "none") continue;
    const { top, bottom, right } = button.getBoundingClientRect();
    if (overlaps({ left: right, right: right + TIP_REACH, top, bottom }, page)) return true;
  }
  return false;
}

/**
 * Keeps a computer's page over `area`, the place of a chat: a native view above everything the
 * window draws, as a page of the browser pane is. So whatever opens over it (a menu, a dialog, a
 * tip, the tour) shows over the page's picture, which this returns, until it closes.
 *
 * The page has the keyboard while Ghost's own focus rests on `area` (`onFocus` is for it), and gets
 * it as it comes up, unless somebody is typing in a field by then.
 */
export function usePagePlace({
  api,
  id,
  area,
  shows,
}: {
  readonly api: ComputersApi;
  readonly id: string;
  readonly area: RefObject<HTMLElement | null>;
  /** The computer's page is there to be shown. */
  readonly shows: boolean;
}): { readonly picture: string | null; readonly onFocus: () => void } {
  const [picture, setPicture] = useState<string | null>(null);
  /** The computer whose page has come up since it was opened. */
  const met = useRef<string | null>(null);
  const looking = useRef<Looking | null>(null);
  // What stands in front of the page may be drawn with this very render.
  useEffect(() => looking.current?.again());

  const onFocus = useCallback(() => {
    if (shows) void api.focus(id).catch(() => {});
  }, [api, id, shows]);

  useEffect(() => {
    if (!shows) return;
    let gone = false;
    let cover: "clear" | "capturing" | "covered" = "clear";
    /** The keyboard was asked back for what is open in front of the page. */
    let asked = false;
    let wanted = NOWHERE;
    let sent = NOWHERE;
    let sending = false;

    /** The page takes the keyboard where nothing else of Ghost's has a use for it. */
    const giveKeyboard = () => {
      const node = area.current;
      const at = document.activeElement;
      const up = !gone && sent.visible && cover === "clear";
      if (!node || !up || !document.hasFocus()) return;
      const own = !at || at === document.body || node.contains(at);
      // Pressed in the list, its row has the focus; opened from elsewhere, whatever was there.
      const opened = at?.closest("[data-computer]")?.getAttribute("data-computer") === id;
      const first = met.current !== id && !focusFloats() && !at?.matches(FIELD);
      met.current = id;
      if (!own && !opened && !first) return;
      if (at === node) {
        void api.focus(id).catch(() => {});
        return;
      }
      // The place itself needs no ring (computers.css): the keyboard only passes through it.
      node.dataset.handed = "";
      node.addEventListener("blur", () => delete node.dataset.handed, { once: true });
      node.focus({ preventScroll: true });
    };

    const send = () => {
      if (sending || gone) return;
      if (sent.visible === wanted.visible && sameRect(sent.rect, wanted.rect)) return;
      const next = wanted;
      const arrives = next.visible && !sent.visible;
      sending = true;
      void inTurn(api, id, next).then(
        () => {
          sending = false;
          sent = next;
          if (arrives) giveKeyboard();
          send();
        },
        () => {
          // The next look tries again.
          sending = false;
          sent = NOWHERE;
        },
      );
    };

    const settle = (image: string | null) => {
      if (gone || cover !== "capturing") return;
      cover = "covered";
      setPicture(image);
      looking.current?.again();
    };

    const look = (): boolean => {
      const node = area.current;
      const box = node?.getBoundingClientRect();
      const seen =
        node !== null &&
        box !== undefined &&
        box.width > 1 &&
        box.height > 1 &&
        document.visibilityState === "visible" &&
        (typeof node.checkVisibility !== "function" || node.checkVisibility());
      const over = seen && (covered(box, document, node) || tipOver(box));
      const before = cover;
      if (over && cover === "clear") {
        if (sent.visible) {
          cover = "capturing";
          const late = window.setTimeout(settle, PICTURE_MS, null);
          api.picture(id).then(
            (image) => {
              window.clearTimeout(late);
              settle(image);
            },
            () => {
              window.clearTimeout(late);
              settle(null);
            },
          );
        } else {
          // It was not up yet, and does not come up in front of what is open.
          cover = "covered";
        }
      } else if (seen && !over && cover !== "clear") {
        cover = "clear";
        window.setTimeout(() => {
          if (cover === "clear") setPicture(null);
        }, OVERLAP_MS);
      }
      const rect = seen ? { x: box.left, y: box.top, width: box.width, height: box.height } : null;
      const visible = seen && cover !== "covered";
      const news = cover !== before || wanted.visible !== visible || !sameRect(wanted.rect, rect);
      if (news) wanted = { rect, visible };
      send();
      // What is typed into something open in front of the page is not the page's.
      const wants = seen && focusFloats();
      if (wants && !asked) void api.takeKeyboard().catch(() => {});
      asked = wants;
      return news;
    };

    // Ghost comes back to the front, and the page had the keyboard or is what was opened last.
    const back = () => window.setTimeout(giveKeyboard, SETTLED_MS);
    window.addEventListener("focus", back);
    const begun = keepLooking(look);
    looking.current = begun;
    return () => {
      gone = true;
      window.removeEventListener("focus", back);
      begun.stop();
      looking.current = null;
      setPicture(null);
      void inTurn(api, id, NOWHERE).catch(() => {});
    };
  }, [api, id, area, shows]);

  return { picture, onFocus };
}
