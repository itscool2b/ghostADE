/**
 * The tour as the chats screen has it: when it is offered, what a flight brings up in the window, and
 * what its end puts back. The flight itself is Tour.tsx; this is everything around it.
 *
 * A flight moves the window: it opens New chat and a chat, and asks you to press real things. What
 * the window showed before comes back as the ghost leaves for home. What you did yourself is yours
 * and stays: a chat you went to, a first prompt you began, a pane you used.
 */
import { type SyntheticEvent, useCallback, useEffect, useRef, useState } from "react";
import { restoreFocusSoon } from "../../lib/focusReturn";
import { isDone, markDone, useRequest } from "../../lib/once";
import type { SetupApi } from "../../lib/setup";
import type { TerminalPanels } from "../../lib/terminalPanel";
import { chapter, keepWalked, readWalked } from "../../lib/tour/progress";
import { markTourSeen } from "../../lib/tour/seen";
import {
  FIRST_PROMPT,
  reachable,
  seenAfter,
  TOUR_STOPS,
  type TourOccasion,
  type TourRequest,
  type TourStop,
  type TourTopic,
  tourOffer,
} from "../../lib/tour/stops";
import { focusTyping } from "../../lib/typing";
import type { ChatListView } from "../../lib/workspace";
import type { PromptRehearsal } from "../chat/NewChat";
import type { Tour, TourState } from "./Tour";
import { PaneKeeper } from "./tries";

/** How long the window is left alone before the tour is offered. */
const OFFER_AFTER_MS = 700;

/**
 * The keyboard is back on what held it before the tour (lib/focusReturn.ts). Where that went with a
 * chat the tour had put away for New chat, the one that is back takes it.
 */
function giveBack(): void {
  restoreFocusSoon();
  setTimeout(() => {
    if (document.activeElement === document.body) focusTyping();
  }, 50);
}

/** What the window shows, as far as a flight changes it. */
export interface TourView {
  /** The open chat. */
  readonly selected: string | null;
  /** New chat shows where no chat is open, and not the start screen. */
  readonly composing: boolean;
  readonly collapsed: boolean;
  /** Which of its lists the sidebar shows. */
  readonly list: ChatListView;
}

export interface TourScreen {
  readonly setup: SetupApi;
  /** How far each chapter has been walked is kept for each profile. */
  readonly profile: string;
  /** The chats are in front, and not Settings. */
  readonly active: boolean;
  /** The lists are still being read. */
  readonly opening: boolean;
  /** The chat that stands for all of them where none is open. */
  readonly firstChat: string | null;
  /** Software Factory is on (Settings > Experiments). */
  readonly factory: boolean;
  /** The stops this profile has seen, or null while that is not known. */
  readonly seen: readonly string[] | null;
  readonly onSeen: (seen: readonly string[]) => void;
  readonly view: TourView;
  readonly show: (view: Partial<TourView>) => void;
  readonly terminals: TerminalPanels | null;
  /** Offers itself: to a profile that never met it, and the stops added since to one that has. */
  readonly offers: boolean;
  readonly occasion: TourOccasion;
  /** Settings asks for the chapters, and What's new for the introduction itself. */
  readonly request: TourRequest | undefined;
}

/** The two steps that are only rehearsed: what the real press does is more than showing (tries.ts). */
type Rehearsal = {
  readonly stop: "first-message" | "chat-view";
  /** The tour stands there. */
  readonly placed: boolean;
};

export interface Touring {
  /** The ghost is out, so the one at the sidebar's foot is not drawn twice. */
  readonly out: boolean;
  /** What to hand to `Tour`, or null while there is none. */
  readonly tour: Parameters<typeof Tour>[0] | null;
  readonly showTopics: () => void;
  /** New chat stays mounted out of sight: somebody's words are in it. */
  readonly held: boolean;
  /** The tour only looks at the open chat, so its stopped agent is not started for it. */
  readonly visiting: boolean;
  /** The first prompt is rehearsed: an example, and sending it sends nothing. */
  readonly prompt: PromptRehearsal | undefined;
  /** Terminal is rehearsed: it is shown, and the agent's own interface is not started. */
  readonly rehearsesView: boolean;
  /** New chat was pressed. True where one is already there to show, instead of a new one. */
  readonly keepsDraft: () => boolean;
  /** A chat really was created and opened: the tour makes way for it. */
  readonly created: () => void;
  /** You type, paste or drop something into the window, or press something in New chat. */
  readonly used: (event: SyntheticEvent<Element>) => void;
}

export function useTour(screen: TourScreen): Touring {
  const latest = useRef(screen);
  latest.current = screen;
  const { setup, profile, active, opening, factory, seen, view, offers, occasion, request } =
    screen;
  const hasChat = screen.firstChat !== null;
  const [state, setState] = useState<TourState | null>(null);
  const [walked, setWalked] = useState<ReadonlySet<string>>(() => readWalked(profile));
  useEffect(() => setWalked(readWalked(profile)), [profile]);
  const [held, setHeld] = useState(false);
  const [visiting, setVisiting] = useState(false);
  const [rehearsal, setRehearsal] = useState<Rehearsal | null>(null);
  const sent = useRef(false);

  // What the window showed before the flight, with what you have changed since, and what the tour
  // itself showed last: whatever differs from that was your doing.
  const before = useRef<TourView | null>(null);
  const shown = useRef<TourView | null>(null);
  /** The first prompt in New chat is somebody's: it was there before, or you have begun one. */
  const drafted = useRef(false);
  const at = useRef<string | null>(null);

  const [panes] = useState(
    () =>
      new PaneKeeper(() => {
        const { terminals, view } = latest.current;
        const chat = view.selected;
        if (!terminals || chat === null) return null;
        return {
          // A shell of the person's own: setup, Run and the agent's commands have a purpose.
          tabs: () =>
            terminals
              .panel(chat)
              .tabs.filter((tab) => !terminals.getSnapshot().tabs.get(tab)?.purpose),
          close: (tab) => void terminals.closeTab(tab),
        };
      }),
  );

  /** The tour's own hand on the window. */
  const show = useCallback((next: Partial<TourView>) => {
    shown.current = { ...(shown.current ?? latest.current.view), ...next };
    latest.current.show(next);
  }, []);

  const { selected, composing, collapsed, list } = view;
  useEffect(() => {
    const was = before.current;
    const last = shown.current;
    if (!was || !last) return;
    shown.current = { selected, composing, collapsed, list };
    const moved = selected !== last.selected || composing !== last.composing;
    // New chat is where this stop asks you to go, and not where you want to end up.
    const asked = at.current === "new-chat" && selected === null && composing;
    before.current = {
      ...(moved && !asked ? { selected, composing } : was),
      collapsed: collapsed !== last.collapsed ? collapsed : was.collapsed,
      list: list !== last.list ? list : was.list,
    };
    if (moved && !asked) setVisiting(false);
  }, [selected, composing, collapsed, list]);

  /** The window as it was, but for what you did in it yourself. */
  const restore = useCallback(() => {
    panes.leave(null);
    setRehearsal(null);
    setVisiting(false);
    const was = before.current;
    before.current = null;
    shown.current = null;
    at.current = null;
    if (!was) return;
    // A first prompt that is somebody's is never lost: it stays open where no chat was, and waits
    // behind the one that comes back until New chat is pressed.
    latest.current.show(
      was.selected === null ? { ...was, composing: was.composing || drafted.current } : was,
    );
    setHeld(was.selected !== null && drafted.current);
  }, [panes]);

  const available = reachable(TOUR_STOPS, hasChat, factory);
  const start = (stops: readonly TourStop[], first: number, topic?: TourTopic) => {
    if (stops.length === 0) return;
    const { view } = latest.current;
    before.current = view;
    shown.current = view;
    drafted.current = held || (view.composing && view.selected === null);
    setHeld(drafted.current);
    show({ collapsed: false, list: "chats" });
    setState({ phase: "flight", stops, topic, first });
  };
  const showTopics = (finished?: TourTopic) => {
    restore();
    markDone(occasion);
    setState({ phase: "topics", finished });
  };
  /** Saves what a flight or a "Not now" means this profile has seen. */
  const record = (stops: readonly string[]) => {
    if (stops.length === 0) return;
    const { onSeen } = latest.current;
    onSeen([...new Set([...(latest.current.seen ?? []), ...stops])]);
    // A save that fails costs only a second offer on a later launch.
    void markTourSeen(setup, stops).then(onSeen, () => undefined);
  };

  // It is offered, never started by itself, once the window shows its own lists. Where the tour was
  // out already, nothing is left to offer it for.
  useEffect(() => {
    if (!offers || !active || state !== null || seen === null || opening || isDone(occasion))
      return;
    const offer = tourOffer(seen, hasChat, factory);
    if (!offer) return;
    const timer = setTimeout(
      () => {
        markDone(occasion);
        setState({ phase: "offer", offer, arrive: occasion.fromSetup });
      },
      occasion.fromSetup ? 0 : OFFER_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [offers, active, state, seen, opening, hasChat, factory, occasion]);
  // The offer stands in the sidebar: folded, that takes it along. Open again it is left alone for as
  // long as at first, and by then the ghost has long come home.
  const offered = state?.phase === "offer";
  const [tucked, setTucked] = useState(false);
  useEffect(() => {
    if (offered && collapsed) {
      setTucked(true);
      setState((now) => (now?.phase === "offer" ? { ...now, arrive: false } : now));
      return;
    }
    if (!tucked) return;
    const timer = setTimeout(() => setTucked(false), OFFER_AFTER_MS);
    return () => clearTimeout(timer);
  }, [offered, collapsed, tucked]);
  const away = offered && (collapsed || tucked);
  // Leaving the chats does not ask twice, and puts back what an interrupted flight had moved.
  useEffect(() => {
    if (active) return;
    restore();
    setState(null);
  }, [active, restore]);
  useRequest(request, ({ topic }) => {
    if (!topic) {
      showTopics();
      return;
    }
    restore();
    markDone(occasion);
    start(chapter(topic, available, walked).stops, 0, topic);
  });

  const flight = state?.phase === "flight" ? state : null;
  return {
    out: state !== null && active && !away,
    showTopics: () => showTopics(),
    held,
    visiting,
    prompt:
      rehearsal?.stop === "first-message"
        ? {
            example: rehearsal.placed ? FIRST_PROMPT : null,
            onSend: () => {
              sent.current = true;
            },
          }
        : undefined,
    rehearsesView: rehearsal?.stop === "chat-view",
    keepsDraft: () => {
      const { view } = latest.current;
      if (before.current) return held || (view.composing && view.selected === null);
      setHeld(false);
      return held;
    },
    created: () => {
      if (!before.current) return;
      before.current = null;
      drafted.current = false;
      setHeld(false);
      setState((now) => (now?.phase === "flight" ? { ...now, over: true } : now));
    },
    used: (event) => {
      const was = before.current;
      if (!was || !(event.target instanceof Element)) return;
      const { view } = latest.current;
      if (view.selected !== null) {
        // You write in the chat the tour is looking at: it is where you are now.
        if (event.type === "click") return;
        before.current = { ...was, selected: view.selected, composing: view.composing };
        setVisiting(false);
        return;
      }
      if (!view.composing || event.target.closest('[data-tour="agents"]')) return;
      if (event.type === "click") {
        const control = event.target.closest("button, input, select, summary, label");
        if (!control || (rehearsal && control.matches('[type="submit"]'))) return;
      }
      drafted.current = true;
      setHeld(true);
    },
    tour:
      state && active && !away
        ? {
            state,
            available,
            walked,
            setup,
            panes,
            onTake: (topic) => {
              if (topic) {
                const { stops, from } = chapter(topic, available, walked);
                start(stops, from, topic);
              } else if (state.phase === "offer")
                start(state.offer.stops, 0, state.offer.kind === "intro" ? "intro" : undefined);
            },
            onDecline: () => {
              setState(null);
              // Closing the chooser acknowledges the topics it offered. New features, and stops
              // that become available later, can still be offered.
              record(
                state.phase === "topics"
                  ? available.map((stop) => stop.id)
                  : seenAfter("declined", []),
              );
              giveBack();
            },
            sent: () => sent.current,
            onSend: () => {
              sent.current = true;
            },
            onPrepare: (stop) => {
              at.current = stop.id;
              if (stop.place === "new-chat") show({ selected: null, composing: true });
              else if (stop.place === "chat") {
                // The chat that was open, else the first one listed, which is only looked at.
                const own = before.current?.selected ?? null;
                const chat = own ?? latest.current.firstChat;
                if (chat !== null) show({ selected: chat });
                setVisiting(own === null);
              }
              if (stop.id === "first-message" || stop.id === "chat-view") {
                sent.current = false;
                setRehearsal({ stop: stop.id, placed: false });
              }
            },
            // What was rehearsed for the stop before goes once the light is off it.
            onPlaced: (stop) =>
              setRehearsal((now) => (now?.stop === stop.id ? { ...now, placed: true } : null)),
            onWalk: (stops) => setWalked(keepWalked(profile, stops)),
            onLeave: restore,
            onEnd: (outcome, visited) => {
              if (flight?.topic && outcome === "finished") {
                record(visited);
                showTopics(flight.topic);
                return;
              }
              record(seenAfter(outcome, visited));
              setState(null);
              giveBack();
            },
          }
        : null,
  };
}
