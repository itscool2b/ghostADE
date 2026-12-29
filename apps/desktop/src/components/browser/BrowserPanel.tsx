import "./browser.css";
import { AgentMark, Keycap } from "@ghost/ui/graphite";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Check,
  Code,
  Copy,
  Crosshair,
  Download,
  Ellipsis,
  ExternalLink,
  Globe,
  History as HistoryIcon,
  Maximize2,
  Minimize2,
  Plus,
  RotateCw,
  SquareDashedMousePointer,
  Trash2,
  TriangleAlert,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { BrowserEvent, BrowserRect, BrowserTab } from "../../bindings";
import {
  type Annotation,
  annotationImage,
  annotationText,
  marks,
  selectionLabel,
} from "../../lib/annotation";
import {
  type BrowserStore,
  clampShare,
  DEFAULT_SHARE,
  MAX_SHARE,
  MIN_SHARE,
  type PanelPlacement,
  sameRect,
  shownAddress,
  tabName,
} from "../../lib/browser";
import { covered, focusFloats } from "../../lib/browserOcclusion";
import { errorMessage } from "../../lib/errors";
import { useModeEscape } from "../../lib/hooks";
import { keepLooking, type Looking } from "../../lib/keepLooking";
import { steady } from "../../lib/steady";
import { BrowserDrawing } from "../art/Drawings";
import { closePopover, Popover } from "../chat/Popover";
import { MakeRoom } from "../MakeRoom";
import { AddressBar, type AddressBarHandle } from "./AddressBar";
import { AnnotationComposer } from "./AnnotationComposer";
import { ClearDataDialog } from "./ClearDataDialog";
import { HistoryView } from "./HistoryView";
import { StartPage } from "./StartPage";

/** What the panel needs from the chat to send an annotation. */
export interface AnnotationTarget {
  /** The chat's agent, model and thinking picker (its compact form). */
  readonly controls?: ReactNode;
  /** Whether the agent sees images (`null` until its session says). */
  readonly images: boolean | null;
  /** Sends the note to the chat now (or queues it): answers why not, or null. */
  readonly onSend: (
    text: string,
    image: Uint8Array | null,
    selection?: { label: string; details: string },
  ) => Promise<string | null>;
  /** Puts the note in the message box instead: answers why not, or null. */
  readonly onAdd: (
    text: string,
    image: Uint8Array | null,
    selection?: { label: string; details: string },
  ) => Promise<string | null>;
}

const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

/** The last media notice the browser showed: each one is said once on this device. */
const MEDIA_NOTICE_KEY = "auracode.browser.media-notice";

function mediaNoticeSeen(notice: string): boolean {
  try {
    return localStorage.getItem(MEDIA_NOTICE_KEY) === notice;
  } catch {
    return false;
  }
}

function rememberMediaNotice(notice: string): void {
  try {
    localStorage.setItem(MEDIA_NOTICE_KEY, notice);
  } catch {
    // A blocked storage says it again next time.
  }
}

/** A colour from the theme as `rgb()`, for the page's highlight and the annotation's outline. */
function themeColor(token: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const probe = document.createElement("span");
  probe.style.color = `var(${token})`;
  probe.style.display = "none";
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return /^rgba?\(/.test(value) ? value : fallback;
}

interface Notice {
  readonly key: number;
  readonly text: string;
  readonly url?: string;
  /** `outside`: another program's link to open there; `popup`: a window to open as a tab. */
  readonly action?: "outside" | "popup";
  /** A note that went to the chat, said where the chat cannot show it. */
  readonly sent?: boolean;
}

/**
 * The browser beside the chat (docs/superpowers/plans/2026-11-09-browser.md): the chat's tabs, a
 * toolbar with the address bar, Annotate and the menu, and the page itself, a native view Rust
 * places over the page area. Whatever opens over that area (a menu, a dialog, the address bar's
 * suggestions, an annotation) shows over the page's picture until it closes.
 */
export const BrowserPanel = steady(function BrowserPanel({
  chatId,
  store,
  placement,
  narrow,
  onPlacement,
  onClose,
  runUrl,
  agentId,
  agentName,
  annotation: target,
}: {
  readonly chatId: string;
  readonly store: BrowserStore;
  readonly placement: PanelPlacement;
  /** The window is too narrow for two panes: the browser covers the chat. */
  readonly narrow: boolean;
  readonly onPlacement: (change: Partial<PanelPlacement>) => void;
  readonly onClose: () => void;
  /** The chat's Run address, for the start page. */
  readonly runUrl: string | null;
  readonly agentId: string;
  readonly agentName: string;
  readonly annotation?: AnnotationTarget;
}) {
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  const chat = store.chat(chatId);
  const tab = store.active(chatId);
  const status = store.status();
  const agent = store.agent(chatId);
  const page = useRef<HTMLDivElement>(null);
  const address = useRef<AddressBarHandle>(null);
  const panel = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"page" | "history">("page");
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The page's picture, standing in while something opens over it or a note is written.
  const [picture, setPicture] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  const [note, setNote] = useState<Annotation | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const noteRef = useRef(note);
  noteRef.current = note;
  const tabId = tab?.id ?? null;
  const live = Boolean(tab?.url) && !tab?.crashed;
  const annotating = tab?.annotating === true;
  const picking = annotating || note !== null;
  /** The page is the picker's: no note stands in front of it. */
  const choosing = annotating && note === null && !frozen;
  const instructions = note
    ? "Shift-click to add an element. Esc closes the note."
    : "Click an element or drag over an area. The up and down arrows go to its parent or child, and Enter picks it. Esc stops annotating.";

  const fail = useCallback((error: unknown) => setFailure(errorMessage(error)), []);
  useEffect(() => {
    if (!failure) return;
    const clear = window.setTimeout(() => setFailure(null), 8000);
    return () => window.clearTimeout(clear);
  }, [failure]);

  // Pages play no sound or video on this system (Linux without GStreamer's plugins): the panel
  // says so once, until it is dismissed or closes, and not again on this device.
  const mediaNotice = status?.media_notice ?? null;
  const [mediaShown, setMediaShown] = useState<string | null>(null);
  useEffect(() => {
    if (!mediaNotice || mediaNoticeSeen(mediaNotice)) return;
    rememberMediaNotice(mediaNotice);
    setMediaShown(mediaNotice);
  }, [mediaNotice]);

  // A chat whose browser has no tab yet opens one: its start page.
  const opening = useRef(false);
  useEffect(() => {
    if (!chat || chat.tabs.length > 0 || opening.current || !store.usable()) return;
    opening.current = true;
    store.api.open(chatId, null, true).then(
      () => {
        opening.current = false;
      },
      (error) => {
        opening.current = false;
        fail(error);
      },
    );
  }, [chat, chatId, store, fail]);

  // Another tab, or another page: the history view, a note and the page's picture go.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tab's identity is the trigger.
  useEffect(() => {
    setNote(null);
    setNoteError(null);
    setPicture(null);
    setFrozen(false);
  }, [tabId]);

  // ------------------------------------------------------------------ placement

  // What the page should do: Rust is told only when it changes.
  const shown = useRef<{ tab: string | null; rect: BrowserRect | null; visible: boolean }>({
    tab: null,
    rect: null,
    visible: false,
  });
  // Something open over the page: capture its picture, then hide it; show it again once clear.
  const cover = useRef<"clear" | "capturing" | "covered">("clear");
  const holdRef = useRef(false);
  // A note's picture once the note is gone: the page shows first, its picture goes a moment
  // later, so nothing flashes (unless something covers the page by then).
  const releasePicture = useCallback(() => {
    window.setTimeout(() => {
      if (!holdRef.current && cover.current === "clear") setPicture(null);
    }, 80);
  }, []);
  holdRef.current = frozen || note !== null;
  // While Annotate picks, the keyboard is the page's: its script takes the arrows, Enter and Esc.
  // Left in Ghost's own window they were the chat's, and Esc stopped the agent instead. It is handed
  // over only when the person began Annotate in this window: a page can ask for Annotate by itself,
  // and must not get what they are typing in the chat. (With the shortcut really pressed in the
  // page, the page has the keyboard already.) A page that is coming back, its note just closed,
  // takes it once it is on screen, for a hidden view takes none; whoever is back in the chat by
  // then keeps it.
  const begunHere = useRef(false);
  const handover = useRef(false);
  // The keyboard was asked back for what is open in front of the page.
  const asked = useRef(false);
  const giveKeyboard = useCallback(
    (id: string) => {
      handover.current = false;
      const at = document.activeElement;
      if (!at || at === document.body || panel.current?.contains(at))
        store.api.focus(id).catch(() => {});
    },
    [store],
  );
  useEffect(() => {
    if (!choosing || !tabId || !begunHere.current) return;
    if (shown.current.tab === tabId && shown.current.visible) giveKeyboard(tabId);
    else handover.current = true;
    return () => {
      handover.current = false;
    };
  }, [choosing, tabId, giveKeyboard]);
  // Looks at the page's place in the next frame: what stands in front of it may be this panel's own.
  const looking = useRef<Looking | null>(null);
  useEffect(() => looking.current?.again());
  useEffect(() => {
    if (!tabId) return;
    const look = (): boolean => {
      let news = false;
      const node = page.current;
      let rect: BrowserRect | null = null;
      if (node && live && view === "page") {
        const box = node.getBoundingClientRect();
        const visible =
          box.width > 1 &&
          box.height > 1 &&
          document.visibilityState === "visible" &&
          (typeof node.checkVisibility !== "function" || node.checkVisibility());
        if (visible) rect = { x: box.left, y: box.top, width: box.width, height: box.height };
      }
      const over =
        rect !== null &&
        covered(
          {
            left: rect.x ?? 0,
            top: rect.y ?? 0,
            right: (rect.x ?? 0) + (rect.width ?? 0),
            bottom: (rect.y ?? 0) + (rect.height ?? 0),
          },
          document,
          page.current,
        );
      if (over && cover.current === "clear" && !holdRef.current) {
        news = true;
        cover.current = "capturing";
        const settle = (image: string | null) => {
          if (cover.current !== "capturing") return;
          cover.current = "covered";
          setPicture(image);
          looking.current?.again();
        };
        // Never wait long: past this the page hides without its picture.
        const fallback = window.setTimeout(() => settle(null), 220);
        store.api.capture(tabId).then(
          (image) => {
            window.clearTimeout(fallback);
            settle(image);
          },
          () => {
            window.clearTimeout(fallback);
            settle(null);
          },
        );
      } else if (!over && cover.current !== "clear" && !holdRef.current) {
        news = true;
        cover.current = "clear";
        // The page shows first; its picture goes a frame later, so nothing flashes.
        window.setTimeout(() => {
          if (cover.current === "clear" && !holdRef.current) setPicture(null);
        }, 60);
      }
      const visible = rect !== null && cover.current !== "covered" && !holdRef.current;
      const last = shown.current;
      if (last.tab !== tabId || !sameRect(last.rect, rect) || last.visible !== visible) {
        news = true;
        shown.current = { tab: tabId, rect, visible };
        store.api.place(tabId, rect, visible).then(
          () => {
            if (visible && handover.current) giveKeyboard(tabId);
          },
          () => {
            // The next look tries again.
            shown.current = { tab: null, rect: null, visible: false };
          },
        );
      }
      // A page keeps the keyboard when it is hidden, and what the person types into the note in
      // front of it would be lost. So what has the focus in front of the page asks for the
      // keyboard, once. News that only passes by has no focus, and typing in the page goes on.
      const wants = rect !== null && !visible && (noteRef.current !== null || focusFloats());
      if (wants && !asked.current)
        store.api.takeKeyboard().then(
          (had) => {
            // The pick was made in the page, so the page goes on with the keyboard after its note.
            if (had && noteRef.current) begunHere.current = true;
          },
          () => {},
        );
      asked.current = wants;
      return news;
    };
    const begun = keepLooking(look);
    looking.current = begun;
    return () => {
      begun.stop();
      looking.current = null;
      shown.current = { tab: null, rect: null, visible: false };
      cover.current = "clear";
      void store.api.place(tabId, null, false).catch(() => {});
    };
  }, [tabId, live, view, store, giveKeyboard]);

  // ------------------------------------------------------------------ actions

  const openInput = useCallback(
    (input: string) => {
      setView("page");
      if (!tab) {
        store.api.open(chatId, input, true).catch(fail);
        return;
      }
      store.api.navigate(tab.id, input).catch(fail);
    },
    [tab, chatId, store, fail],
  );

  // The address bar is done with. Ghost's own focus rests on the pane, for from nothing it would
  // return to the bar (focusReturn.ts), and the page takes the keyboard where there is one.
  const leaveBar = () => {
    panel.current?.focus({ preventScroll: true });
    if (tab?.url) void store.api.focus(tab.id).catch(() => {});
  };

  const newTab = useCallback(() => {
    setView("page");
    store.api.open(chatId, null, true).then(() => {
      requestAnimationFrame(() => address.current?.focus());
    }, fail);
  }, [chatId, store, fail]);

  const closeTab = useCallback(
    (id: string) => {
      store.api.close(id).catch(fail);
    },
    [store, fail],
  );

  const cycle = useCallback(
    (step: number) => {
      if (!chat || chat.tabs.length < 2 || !tab) return;
      const index = chat.tabs.findIndex((entry) => entry.id === tab.id);
      const next = chat.tabs[(index + step + chat.tabs.length) % chat.tabs.length];
      if (next) store.api.activate(chatId, next.id).catch(fail);
    },
    [chat, tab, chatId, store, fail],
  );

  const toggleAnnotate = useCallback(
    (asked: "here" | "by the page" = "here") => {
      if (!tab || !live) return;
      begunHere.current = asked === "here" && !annotating;
      setNote(null);
      setNoteError(null);
      setFrozen(false);
      releasePicture();
      store.api
        .annotate(
          tab.id,
          !annotating,
          themeColor("--g-volt", "rgb(59, 130, 246)"),
          themeColor("--g-bg", "rgb(255, 255, 255)"),
        )
        .catch(fail);
    },
    [tab, live, annotating, store, fail, releasePicture],
  );

  // Leaving the panel (or the chat) ends Annotate.
  useEffect(
    () => () => {
      if (tabId && store.active(chatId)?.annotating)
        void store.api.annotate(tabId, false, "", "").catch(() => {});
    },
    [tabId, chatId, store],
  );

  // ------------------------------------------------------------------ events from the pages

  useEffect(
    () =>
      store.onEvent((event: BrowserEvent) => {
        if ("chat_id" in event && event.chat_id !== chatId) return;
        switch (event.type) {
          case "pick": {
            if (event.tab_id !== store.active(chatId)?.id) return;
            const current = noteRef.current;
            if (current && event.pick.add) {
              setNote({
                ...current,
                elements: [...current.elements, ...(event.pick.elements ?? [])],
              });
              return;
            }
            setNoteError(null);
            setPicture(event.pick.screenshot ?? null);
            setFrozen(true);
            setNote({ pick: event.pick, elements: event.pick.elements ?? [] });
            return;
          }
          case "annotate_ended":
            setNote(null);
            setFrozen(false);
            releasePicture();
            return;
          case "shortcut":
            switch (event.action) {
              case "address":
                address.current?.focus();
                store.api.takeKeyboard().catch(() => {});
                return;
              case "new-tab":
                newTab();
                return;
              case "close-tab":
                closeTab(event.tab_id);
                return;
              case "toggle":
                onClose();
                return;
              case "annotate":
                toggleAnnotate("by the page");
                return;
              case "next-tab":
                cycle(1);
                return;
              case "previous-tab":
                cycle(-1);
                return;
              default:
                return;
            }
          case "outside":
            setNotice({
              key: Date.now(),
              text: `This page wants to open ${event.url.split(":")[0]}: ${event.url}`,
              url: event.url,
              action: "outside",
            });
            return;
          case "blocked":
            setNotice({
              key: Date.now(),
              text: `This page tried to open a window: ${shownAddress(event.url)}`,
              url: event.url,
              action: "popup",
            });
            return;
          case "download":
            setNotice({
              key: Date.now(),
              text:
                event.state === "started"
                  ? `Downloading ${event.file ?? "a file"} to your Downloads folder.`
                  : event.state === "done"
                    ? `Downloaded ${event.file?.split(/[\\/]/).pop() ?? "a file"} to your Downloads folder.`
                    : "A download failed.",
            });
            return;
          default:
            return;
        }
      }),
    [store, chatId, newTab, closeTab, onClose, toggleAnnotate, cycle, releasePicture],
  );

  useEffect(() => {
    // A choice waits for the person; news goes after a moment.
    if (!notice || notice.action) return;
    const clear = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(clear);
  }, [notice]);

  // The browser's shortcuts while the panel is open and the window has the keyboard. On the
  // document, so they come before the chat's own on the window: Ctrl+Shift+D is Annotate in here
  // and the Device pane everywhere else.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const inside = panel.current?.contains(document.activeElement) ?? false;
      if (modifier && !event.altKey && !event.shiftKey && key === "l") {
        event.preventDefault();
        address.current?.focus();
      } else if (modifier && !event.altKey && !event.shiftKey && key === "t" && inside) {
        event.preventDefault();
        newTab();
      } else if (modifier && !event.altKey && !event.shiftKey && key === "w" && inside && tab) {
        event.preventDefault();
        closeTab(tab.id);
      } else if (
        modifier &&
        event.shiftKey &&
        !event.altKey &&
        key === "d" &&
        (inside || picking)
      ) {
        event.preventDefault();
        toggleAnnotate();
      } else if (inside && tab && ((modifier && key === "r") || event.key === "F5")) {
        event.preventDefault();
        store.api.go(tab.id, "reload").catch(fail);
      } else if (inside && tab && event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        store.api.go(tab.id, "back").catch(fail);
      } else if (inside && tab && event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        store.api.go(tab.id, "forward").catch(fail);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [tab, picking, newTab, closeTab, toggleAnnotate, store, fail]);

  // ------------------------------------------------------------------ the note

  const closeNote = useCallback(() => {
    setNote(null);
    setNoteError(null);
    setFrozen(false);
    releasePicture();
  }, [releasePicture]);

  // One step at a time: the note, then Annotate. A note on its way holds the key until it is gone.
  useModeEscape(panel, picking, () => {
    if (!noteRef.current) toggleAnnotate();
    else if (!sending) closeNote();
  });

  const deliver = async (text: string, how: "send" | "add") => {
    const current = noteRef.current;
    if (!current || !target) return;
    setSending(true);
    setNoteError(null);
    try {
      const image =
        target.images === false
          ? null
          : await annotationImage(
              current,
              themeColor("--g-volt", "rgb(59, 130, 246)"),
              2048,
              themeColor("--g-bg", "rgb(255, 255, 255)"),
            );
      const selection = {
        label: selectionLabel(current),
        details: annotationText("", current, image !== null),
      };
      const why = await (how === "send" ? target.onSend : target.onAdd)(text, image, selection);
      if (why) {
        setNoteError(why);
        return;
      }
      closeNote();
      // Show the draft immediately, even when the page was covering the chat.
      if (how === "add") {
        if (narrow) onClose();
        else if (placement.full) onPlacement({ full: false });
      } else if (full) {
        // The chat is out of sight, so its new message says nothing here.
        setNotice({ key: Date.now(), text: `Sent to ${agentName}.`, sent: true });
      }
    } catch (error) {
      setNoteError(errorMessage(error));
    } finally {
      setSending(false);
    }
  };

  // Shift-click on the page's picture adds the element under the pointer to the note.
  const pickOnPicture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!note || !tab || !event.shiftKey) return;
    const box = event.currentTarget.getBoundingClientRect();
    const scale = note.pick.viewport.width ? box.width / note.pick.viewport.width : 1;
    const x = (event.clientX - box.left) / scale;
    const y = (event.clientY - box.top) / scale;
    store.api.pickAt(tab.id, x, y).then((element) => {
      const current = noteRef.current;
      if (element && current) setNote({ ...current, elements: [...current.elements, element] });
    }, fail);
  };

  // ------------------------------------------------------------------ render

  const tabs = chat?.tabs ?? [];
  const zoom = tab?.zoom ?? 1;
  const setZoom = (next: number) => {
    if (tab) store.api.zoom(tab.id, next).catch(fail);
  };
  const pageSize = page.current
    ? { width: page.current.clientWidth, height: page.current.clientHeight }
    : { width: 800, height: 600 };
  // The note's picture is the page's view in the page's own pixels; it and its marks scale
  // together to the panel's width (the page may be zoomed, or the panel resized since).
  const pickView = note?.pick.viewport;
  const fit = pickView?.width ? pageSize.width / pickView.width : 1;
  const anchor = note
    ? (() => {
        const boxes = marks(note);
        if (!boxes.length) return { x: 0, y: 0, width: 0, height: 0 };
        const left = Math.min(...boxes.map((box) => box.x ?? 0));
        const top = Math.min(...boxes.map((box) => box.y ?? 0));
        const right = Math.max(...boxes.map((box) => (box.x ?? 0) + (box.width ?? 0)));
        const bottom = Math.max(...boxes.map((box) => (box.y ?? 0) + (box.height ?? 0)));
        return {
          x: left * fit,
          y: top * fit,
          width: (right - left) * fit,
          height: (bottom - top) * fit,
        };
      })()
    : null;
  const full = placement.full || narrow;
  return (
    <aside
      ref={panel}
      className="ui-pane browser-panel"
      tabIndex={-1}
      aria-label="Browser"
      data-testid="browser-panel"
      data-full={full ? "" : undefined}
      data-narrow={narrow ? "" : undefined}
    >
      {!full ? (
        <BrowserDivider share={placement.share} save={(share) => onPlacement({ share })} />
      ) : null}
      <MakeRoom list={strip} order={tabs.map((entry) => entry.id).join()} />
      <div ref={strip} className="browser-tabs-row">
        <div className="browser-tabs" data-glide="" role="tablist" aria-label="Tabs">
          {tabs.map((entry) => (
            <TabButton
              key={entry.id}
              tab={entry}
              active={entry.id === tab?.id}
              onActivate={() => {
                setView("page");
                store.api.activate(chatId, entry.id).catch(fail);
              }}
              onClose={() => closeTab(entry.id)}
              onMove={(step) => cycle(step)}
            />
          ))}
        </div>
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          data-room=""
          aria-label="New tab"
          title="New tab (Ctrl+T)"
          onClick={newTab}
        >
          <Plus size={16} />
        </button>
        {/* The native page must stay under the pointer as the mode changes. */}
        <span role="status" className="sr-only">
          {picking ? instructions : ""}
        </span>
        <span
          className="browser-pick-help"
          data-active={picking}
          data-testid={picking ? (note ? "browser-note-hint" : "browser-annotate-hint") : undefined}
          title={instructions}
          aria-hidden="true"
        >
          <span className="browser-pick-keys">
            <span className="browser-pick-how">
              {note ? "Shift-click to add" : "Click or drag"}
            </span>
            {!note ? (
              <span className="browser-pick-levels">
                <Keycap>↑</Keycap> Parent
                <Keycap>↓</Keycap> Child
              </span>
            ) : null}
            <span className="browser-pick-escape">
              <Keycap>Esc</Keycap> {note ? "Close" : "Exit"}
            </span>
          </span>
        </span>
        <span className="browser-tabs-end">
          {!narrow ? (
            <button
              type="button"
              className="g-button g-button-ghost g-button-icon g-button-28"
              aria-label={placement.full ? "Show the chat beside the browser" : "Full view"}
              title={placement.full ? "Show the chat beside the browser" : "Full view"}
              aria-pressed={placement.full}
              onClick={() => onPlacement({ full: !placement.full })}
            >
              {placement.full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          ) : null}
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-28"
            aria-label="Close the browser"
            title="Close the browser (Ctrl+Shift+B)"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </span>
      </div>
      <div className="browser-toolbar" role="toolbar" aria-label="Page">
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          aria-label="Back"
          title="Back (Alt+Left)"
          disabled={!tab?.can_go_back}
          onClick={() => tab && store.api.go(tab.id, "back").catch(fail)}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-28"
          aria-label="Forward"
          title="Forward (Alt+Right)"
          disabled={!tab?.can_go_forward}
          onClick={() => tab && store.api.go(tab.id, "forward").catch(fail)}
        >
          <ArrowRight size={16} />
        </button>
        {tab?.loading ? (
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-28"
            aria-label="Stop loading"
            title="Stop loading"
            onClick={() => store.api.go(tab.id, "stop").catch(fail)}
          >
            <X size={16} />
          </button>
        ) : (
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-28"
            aria-label="Reload"
            title="Reload (Ctrl+R)"
            disabled={!tab?.url}
            onClick={() => tab && store.api.go(tab.id, "reload").catch(fail)}
          >
            <RotateCw size={15} />
          </button>
        )}
        <AddressBar
          ref={address}
          url={tab?.url ?? null}
          loading={tab?.loading ?? false}
          store={store}
          onOpen={(input) => {
            openInput(input);
            leaveBar();
          }}
          onLeave={leaveBar}
          autoFocus={tab !== null && tab.url === null}
        />
        {target ? (
          <button
            type="button"
            className="g-button g-button-ghost g-button-28 browser-annotate"
            aria-pressed={annotating}
            data-testid="browser-annotate"
            title={
              live
                ? annotating
                  ? "Stop annotating (Esc)"
                  : "Annotate: pick part of the page and tell the agent what to change (Ctrl+Shift+D)"
                : "Open a page to annotate it"
            }
            disabled={!live}
            onClick={() => toggleAnnotate()}
          >
            <span className="browser-annotate-icon" aria-hidden="true">
              <SquareDashedMousePointer size={15} />
              <Crosshair size={15} />
            </span>
            <span className="browser-annotate-label">Annotate</span>
          </button>
        ) : null}
        <Popover
          label="Browser menu"
          tip="More"
          className="browser-menu"
          trigger={<Ellipsis size={16} />}
        >
          <div className="browser-menu-actions">
            <button
              type="button"
              className="g-menu-item"
              disabled={!tab?.url}
              onClick={(event) => {
                closePopover(event.currentTarget);
                if (tab?.url) store.api.openOutside(tab.url).catch(fail);
              }}
            >
              <ExternalLink size={14} aria-hidden="true" />
              Open in your browser
            </button>
            <button
              type="button"
              className="g-menu-item"
              disabled={!tab?.url}
              onClick={(event) => {
                closePopover(event.currentTarget);
                if (tab?.url) void navigator.clipboard?.writeText(tab.url).catch(() => {});
              }}
            >
              <Copy size={14} aria-hidden="true" />
              Copy address
            </button>
            <button
              type="button"
              className="g-menu-item"
              disabled={!live}
              onClick={(event) => {
                closePopover(event.currentTarget);
                if (tab) store.api.devtools(tab.id).catch(fail);
              }}
            >
              <Code size={14} aria-hidden="true" />
              Developer tools
            </button>
          </div>
          <fieldset className="browser-zoom" aria-label="Zoom" disabled={!live}>
            <button
              type="button"
              className="g-button g-button-ghost g-button-icon g-button-28"
              aria-label="Zoom out"
              onClick={() => setZoom(ZOOMS.filter((value) => value < zoom - 0.001).pop() ?? zoom)}
            >
              <ZoomOut size={15} />
            </button>
            <button
              type="button"
              className="g-button g-button-ghost g-button-28 browser-zoom-reset"
              title="Actual size"
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="g-button g-button-ghost g-button-icon g-button-28"
              aria-label="Zoom in"
              onClick={() => setZoom(ZOOMS.find((value) => value > zoom + 0.001) ?? zoom)}
            >
              <ZoomIn size={15} />
            </button>
          </fieldset>
          <div className="browser-menu-actions">
            <button
              type="button"
              className="g-menu-item"
              onClick={(event) => {
                closePopover(event.currentTarget);
                setView((current) => (current === "history" ? "page" : "history"));
              }}
            >
              <HistoryIcon size={14} aria-hidden="true" />
              {view === "history" ? "Back to the page" : "History"}
            </button>
            <button
              type="button"
              className="g-menu-item"
              onClick={(event) => {
                closePopover(event.currentTarget);
                setClearing(true);
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              Clear browsing data…
            </button>
          </div>
        </Popover>
      </div>
      {tab?.loading ? <div className="g-progress browser-progress" aria-hidden="true" /> : null}
      {agent ? (
        <output className="ui-pane-bar" data-testid="browser-agent">
          <span className="ui-pane-bar-mark" aria-hidden="true">
            <AgentMark agent={agentId} state="tool" size={14} />
          </span>
          <span className="ui-pane-bar-text">
            {agentName} · {agent.label}
          </span>
        </output>
      ) : null}
      {mediaShown ? (
        <p
          className="ui-pane-bar ui-pane-bar-wrap"
          role="status"
          data-testid="browser-media-notice"
        >
          <span className="ui-pane-bar-text">{mediaShown}</span>
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-24"
            aria-label="Dismiss"
            onClick={() => setMediaShown(null)}
          >
            <X size={14} />
          </button>
        </p>
      ) : null}
      {tab?.error && !tab.loading && view === "page" ? (
        <div className="ui-pane-bar ui-pane-bar-wrap" role="alert" data-tone="warning">
          <TriangleAlert size={14} aria-hidden="true" />
          <span className="ui-pane-bar-text">{tab.error}</span>
          <button
            type="button"
            className="g-button g-button-24"
            onClick={() => store.api.go(tab.id, "reload").catch(fail)}
          >
            Try again
          </button>
        </div>
      ) : null}
      {failure ? (
        <p className="ui-pane-bar ui-pane-bar-wrap ui-error" role="alert">
          <span className="ui-pane-bar-text">{failure}</span>
        </p>
      ) : null}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Shift-click adds the element under the pointer to an open note; keyboard users keep the note's own controls. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the page area only listens for that pointer gesture. */}
      <div
        ref={page}
        className="browser-page"
        data-testid="browser-page"
        data-frozen={picture !== null || frozen ? "" : undefined}
        // The held page is a picture to point at: pressing it leaves the keyboard in the note.
        onMouseDown={(event) => {
          if (note && !(event.target as Element).closest(".browser-note")) event.preventDefault();
        }}
        onClick={pickOnPicture}
      >
        {view === "history" ? (
          <HistoryView
            api={store.api}
            onOpen={(url) => openInput(url)}
            actions={
              <>
                <button
                  type="button"
                  className="g-button g-button-28"
                  onClick={() => setClearing(true)}
                >
                  Clear browsing data…
                </button>
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-icon g-button-28"
                  aria-label="Close history"
                  onClick={() => setView("page")}
                >
                  <X size={16} />
                </button>
              </>
            }
          />
        ) : !status?.enabled || status.unavailable ? (
          <div className="browser-empty">
            <div className="ui-pane-message" role="status">
              <BrowserDrawing />
              <h2>{status?.unavailable ? "The browser cannot run here" : "The browser is off"}</h2>
              <p>{status?.unavailable ?? "Turn it on in Settings > Browser."}</p>
            </div>
          </div>
        ) : !tab ? null : !tab.url ? (
          <StartPage store={store} runUrl={runUrl} onOpen={openInput} />
        ) : tab.crashed ? (
          <div className="browser-empty">
            <div className="ui-pane-message" role="alert">
              <h2>This page stopped working</h2>
              {!tab.media && !status?.media_notice ? (
                <p>It stopped twice in a short time, so it reloads with audio and video off.</p>
              ) : null}
              <button
                type="button"
                className="g-button g-button-primary g-button-28"
                onClick={() => store.api.go(tab.id, "reload").catch(fail)}
              >
                Reload
              </button>
            </div>
          </div>
        ) : picture !== null || frozen ? (
          <div className="browser-picture" aria-hidden={note ? undefined : true}>
            {note && pickView?.width && pickView.height ? (
              <div
                className="browser-picture-frame"
                style={
                  {
                    width: pickView.width,
                    height: pickView.height,
                    transform: `scale(${fit})`,
                  } as CSSProperties
                }
              >
                {picture ? <img src={picture} alt="" draggable={false} /> : null}
                {marks(note).map((box, index) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: marks are positional
                    key={index}
                    className="browser-mark"
                    style={
                      {
                        left: box.x ?? 0,
                        top: box.y ?? 0,
                        width: box.width ?? 0,
                        height: box.height ?? 0,
                      } as CSSProperties
                    }
                  >
                    {marks(note).length > 1 ? (
                      <span className="browser-mark-number">{index + 1}</span>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : picture ? (
              <img src={picture} alt="" draggable={false} />
            ) : null}
          </div>
        ) : tab.asleep ? (
          <div className="browser-empty">
            <div className="ui-pane-message" role="status">
              <span className="g-progress" aria-hidden="true" />
              <p>Loading {shownAddress(tab.url)}…</p>
            </div>
          </div>
        ) : null}
        {note && anchor && target ? (
          <AnnotationComposer
            annotation={note}
            anchor={anchor}
            page={pageSize}
            controls={target.controls}
            agentName={agentName}
            images={target.images}
            sending={sending}
            error={noteError}
            onSend={(text) => void deliver(text, "send")}
            onAdd={(text) => void deliver(text, "add")}
            onCancel={closeNote}
            onRemove={(index) =>
              setNote((current) => {
                if (!current) return current;
                const elements = current.elements.filter((_, at) => at !== index);
                return elements.length ? { ...current, elements } : null;
              })
            }
          />
        ) : null}
      </div>
      {notice ? (
        <div className="ui-pane-bar browser-notice" role="status" key={notice.key}>
          {notice.action === "outside" ? (
            <ExternalLink size={14} aria-hidden="true" />
          ) : notice.action === "popup" ? (
            <AppWindow size={14} aria-hidden="true" />
          ) : notice.sent ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <Download size={14} aria-hidden="true" />
          )}
          <span className="ui-pane-bar-text" title={notice.text}>
            {notice.text}
          </span>
          {notice.action === "outside" && notice.url ? (
            <button
              type="button"
              className="g-button g-button-24"
              onClick={() => {
                const url = notice.url;
                setNotice(null);
                if (url) store.api.openOutside(url).catch(fail);
              }}
            >
              Open
            </button>
          ) : null}
          {notice.action === "popup" && notice.url ? (
            <button
              type="button"
              className="g-button g-button-24"
              onClick={() => {
                const url = notice.url;
                setNotice(null);
                if (url) store.api.open(chatId, url, true).catch(fail);
              }}
            >
              Open as a tab
            </button>
          ) : null}
          <button
            type="button"
            className="g-button g-button-ghost g-button-icon g-button-24"
            aria-label="Dismiss"
            onClick={() => setNotice(null)}
          >
            <X size={14} />
          </button>
        </div>
      ) : null}
      {clearing ? (
        <ClearDataDialog
          api={store.api}
          passwords={status?.passwords ?? false}
          onClose={() => setClearing(false)}
        />
      ) : null}
    </aside>
  );
});

function TabButton({
  tab,
  active,
  onActivate,
  onClose,
  onMove,
}: {
  readonly tab: BrowserTab;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly onClose: () => void;
  readonly onMove: (step: number) => void;
}) {
  const name = tabName(tab);
  return (
    <div className="browser-tab" data-room="" data-active={active ? "" : undefined}>
      <button
        type="button"
        role="tab"
        className="browser-tab-button"
        aria-selected={active}
        aria-keyshortcuts="Delete"
        tabIndex={active ? 0 : -1}
        title={tab.url ? `${name}\n${tab.url}` : name}
        onClick={onActivate}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            onClose();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            onMove(event.key === "ArrowRight" ? 1 : -1);
            const strip = event.currentTarget.closest(".browser-tabs");
            requestAnimationFrame(() =>
              strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus(),
            );
          } else if (event.key === "Delete") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <span className="browser-tab-mark" aria-hidden="true">
          {tab.loading ? <span className="browser-tab-spinner" /> : <Globe size={13} />}
        </span>
        <span className="browser-tab-name">{name}</span>
      </button>
      {/* The pointer's way to close; the tab list owns only tabs, which close with Delete. */}
      <button
        type="button"
        className="browser-tab-close"
        aria-hidden="true"
        title="Close tab (Ctrl+W)"
        tabIndex={-1}
        onClick={onClose}
      >
        <X size={12} />
      </button>
    </div>
  );
}

/** The panel's parent uses display: contents. Measure the grid that owns both columns.
 * Preview width directly on that grid so a drag doesn't write storage or rerender the
 * conversation at pointer frequency. Save the final share once. */
function BrowserDivider({
  share,
  save,
}: {
  readonly share: number;
  readonly save: (value: number) => void;
}) {
  const handle = useRef<HTMLHRElement>(null);
  const drag = useRef<{
    id: number;
    start: number;
    original: number;
    next: number;
    grid: HTMLElement;
    width: number;
  } | null>(null);
  const [range, setRange] = useState({ min: MIN_SHARE, max: MAX_SHARE });
  const bound = (value: number) => Math.min(range.max, Math.max(range.min, clampShare(value)));
  const current = bound(share);
  const describe = (value: number) => {
    const browser = Math.round(value * 100);
    return `Browser ${browser}%, chat ${100 - browser}%`;
  };
  useLayoutEffect(() => {
    const grid = handle.current?.closest<HTMLElement>(".chat-view");
    if (!grid) return;
    const measure = () => {
      const styles = getComputedStyle(grid);
      const width = grid.getBoundingClientRect().width - Number.parseFloat(styles.columnGap);
      if (!(width > 0)) return;
      const minimum = Math.min(
        0.5,
        Number.parseFloat(styles.getPropertyValue("--browser-pane-min")) / width,
      );
      setRange({ min: Math.max(MIN_SHARE, minimum), max: Math.min(MAX_SHARE, 1 - minimum) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => {
      observer.disconnect();
      grid.style.removeProperty("--browser-drag-share");
      drag.current = null;
    };
  }, []);
  const finish = (id: number, commit: boolean) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== id) return;
    drag.current = null;
    gesture.grid.style.removeProperty("--browser-drag-share");
    const node = handle.current;
    node?.removeAttribute("data-dragging");
    if (node?.hasPointerCapture(id)) node.releasePointerCapture(id);
    const value = commit ? gesture.next : current;
    node?.setAttribute("aria-valuenow", String(Math.round(value * 100)));
    node?.setAttribute("aria-valuetext", describe(value));
    if (commit && value !== gesture.original) save(value);
  };
  return (
    <hr
      ref={handle}
      className="browser-resizer"
      data-tour="browser-divider"
      tabIndex={0}
      aria-label="Resize the browser"
      title="Drag to resize. Double-click to split evenly."
      aria-orientation="vertical"
      aria-valuemin={Math.round(range.min * 100)}
      aria-valuemax={Math.round(range.max * 100)}
      aria-valuenow={Math.round(current * 100)}
      aria-valuetext={describe(current)}
      onDoubleClick={() => save(DEFAULT_SHARE)}
      onKeyDown={(event) => {
        if (drag.current && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(drag.current.id, false);
          return;
        }
        if (event.altKey || event.metaKey || event.ctrlKey || drag.current) return;
        const delta = event.shiftKey ? 0.01 : 0.04;
        const next = (
          {
            ArrowLeft: current + delta,
            ArrowRight: current - delta,
            Home: range.min,
            End: range.max,
            Enter: DEFAULT_SHARE,
          } as Record<string, number>
        )[event.key];
        if (typeof next !== "number") return;
        event.preventDefault();
        event.stopPropagation();
        save(bound(next));
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        const grid = event.currentTarget.closest<HTMLElement>(".chat-view");
        if (!grid) return;
        const width =
          grid.getBoundingClientRect().width - Number.parseFloat(getComputedStyle(grid).columnGap);
        if (!(width > 0)) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.dragging = "";
        drag.current = {
          id: event.pointerId,
          start: event.clientX,
          original: current,
          next: current,
          grid,
          width,
        };
      }}
      onPointerMove={(event) => {
        const gesture = drag.current;
        if (!gesture || gesture.id !== event.pointerId) return;
        gesture.next = bound(gesture.original + (gesture.start - event.clientX) / gesture.width);
        gesture.grid.style.setProperty("--browser-drag-share", String(gesture.next));
        event.currentTarget.setAttribute("aria-valuenow", String(Math.round(gesture.next * 100)));
        event.currentTarget.setAttribute("aria-valuetext", describe(gesture.next));
      }}
      onPointerUp={(event) => finish(event.pointerId, true)}
      onPointerCancel={(event) => finish(event.pointerId, false)}
      onLostPointerCapture={(event) => finish(event.pointerId, false)}
    />
  );
}
