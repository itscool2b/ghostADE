import { usePrefersReducedMotion } from "@ghost/ui";
import { GHOST_RATIO, Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { Bot, ChevronRight, FolderOpen, MessageCircle, Wrench } from "lucide-react";
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { OVER_BROWSER } from "../../lib/browserOcclusion";
import type { SetupApi } from "../../lib/setup";
import { takeGhost } from "../../lib/tour/handover";
import { type Chapter, chapter } from "../../lib/tour/progress";
import type { Pose } from "../../lib/tour/stand";
import {
  offerWords,
  TOUR_TOPICS,
  type TourOffer,
  type TourStop,
  type TourTopic,
} from "../../lib/tour/stops";
import { Flight, type FlightCalls } from "./Flight";
import { useTourKeys } from "./keys";
import { INVITATION, ScenePlayer } from "./scenes";
import { absent, homePose } from "./sight";
import { TourStage } from "./stage";
import "./tour.css";

/** A first invitation, the topic chooser or a flight from the sidebar's foot. */
export type TourState =
  | {
      readonly phase: "offer";
      readonly offer: TourOffer;
      /** Setup just ended: the ghost flies in from where setup left it before it asks. */
      readonly arrive?: boolean;
    }
  | {
      readonly phase: "topics";
      /** The chapter that was just walked to its end. */
      readonly finished?: TourTopic;
    }
  | {
      readonly phase: "flight";
      readonly stops: readonly TourStop[];
      readonly topic?: TourTopic;
      /** Which stop it begins at: a chapter goes on where it was left. */
      readonly first: number;
      /** Something real began meanwhile (a chat was created): the tour makes way. */
      readonly over?: boolean;
    };

const TOPIC_ICONS = {
  intro: MessageCircle,
  agents: Bot,
  tools: Wrench,
  organize: FolderOpen,
};

/** Read out, and seen: over a browser page its picture stands in while one of these is open. */
const over = { [OVER_BROWSER]: "" };

/** What is open in the sidebar: a panel at its foot, or the menu of a project. */
const OPEN_BESIDE = ".chat-popover[open], .row-menu-trigger[aria-expanded=true]";

/**
 * Says on `tour` that something is open in the sidebar. It opens where the card over the ghost
 * stands, and lies under the tour. The sidebar is asked as it changes: a `:has()` that looked for it
 * would have the page styled again with every word of an answer, for as long as the card stands there.
 */
function useMakesWay(tour: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const sidebar = document.querySelector(".chat-sidebar");
    if (!sidebar) return;
    const look = () => {
      tour.current?.toggleAttribute("data-makes-way", sidebar.querySelector(OPEN_BESIDE) !== null);
    };
    look();
    const observer = new MutationObserver(look);
    observer.observe(sidebar, {
      subtree: true,
      childList: true,
      attributeFilter: ["open", "aria-expanded"],
    });
    return () => observer.disconnect();
  }, [tour]);
}

/** Where the ghost comes from when setup did not say: large and high, as on the start screen. */
const aloft = (): Pose => ({ x: innerWidth / 2, y: innerHeight * 0.28, size: 96 });

/**
 * The tour. The ghost lifts off from the logo at the sidebar's foot, flies to one control after
 * another and lands beside each, looking at it; a light glides ahead of it and leaves the rest of
 * the window in a thin mist; a card shows what the control does, and where that is safe asks you to
 * do it on the real thing. Before a flight it sits on the logo and asks, or lets you choose a
 * chapter. The window stays live under it all, and the tour ends at Escape, at its last stop, or
 * when it is told to stop.
 *
 * What moves is the stage's (stage.ts); a flight's stops are Flight.tsx; what the stops say is
 * lib/tour/stops.ts.
 */
export function Tour({
  state,
  available,
  walked,
  setup,
  onTake,
  onDecline,
  ...calls
}: FlightCalls & {
  readonly state: TourState;
  /** The stops this window can show now. */
  readonly available: readonly TourStop[];
  /** The stops this profile has walked. */
  readonly walked: ReadonlySet<string>;
  readonly setup: SetupApi;
  readonly onTake: (topic?: TourTopic) => void;
  readonly onDecline: () => void;
}) {
  const tour = useRef<HTMLDivElement>(null);
  const light = useRef<SVGSVGElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const ghost = useRef<GhostHandle>(null);
  const reduced = useRef(false);
  reduced.current = usePrefersReducedMotion();
  const [stage, setStage] = useState<TourStage | null>(null);
  // Setup says where it left the ghost, once.
  const [from] = useState(() =>
    state.phase === "offer" && state.arrive ? (takeGhost() ?? aloft()) : null,
  );
  // Before the first paint it stands exactly on the sidebar's logo, which is away while it is out,
  // or where setup left it.
  useLayoutEffect(() => {
    if (!light.current || !body.current) return;
    const made = new TourStage({
      light: light.current,
      ghost: body.current,
      life: () => ghost.current,
      still: () => reduced.current,
    });
    made.stand(from ?? homePose());
    setStage(made);
    return () => made.dispose();
  }, [from]);
  useMakesWay(tour);
  return (
    // It can hold the keyboard itself, which it does while the ghost is in the air (Flight.tsx).
    <div ref={tour} className="tour" tabIndex={-1} data-phase={state.phase} data-testid="tour">
      <svg ref={light} className="tour-light" aria-hidden="true" focusable="false">
        <clipPath id="tour-round-face">
          <path className="tour-round-face" clipRule="evenodd" />
        </clipPath>
        <path className="tour-mist" fillRule="evenodd" />
        <rect className="tour-ring" />
        <path className="tour-trail" clipPath="url(#tour-round-face)" />
      </svg>
      {stage && state.phase === "offer" ? (
        <Offer
          stage={stage}
          ghost={ghost}
          offer={state.offer}
          onTake={() => onTake()}
          onDecline={onDecline}
        />
      ) : null}
      {stage && state.phase === "topics" ? (
        <Chooser
          stage={stage}
          ghost={ghost}
          available={available}
          walked={walked}
          finished={state.finished}
          onTake={onTake}
          onDecline={onDecline}
        />
      ) : null}
      {stage && state.phase === "flight" ? (
        <Flight
          stage={stage}
          ghost={ghost}
          stops={state.stops}
          first={state.first}
          topic={state.topic}
          over={state.over === true}
          setup={setup}
          {...calls}
        />
      ) : null}
      <div ref={body} className="tour-ghost" data-testid="tour-ghost" aria-hidden="true" {...over}>
        <Ghost ref={ghost} small look />
      </div>
    </div>
  );
}

/** Brings the ghost home, keeps it on the logo there, and says where that is once it stands. */
function useHome(stage: TourStage): Pose | null {
  const [home, setHome] = useState<Pose | null>(null);
  useLayoutEffect(() => {
    let live = true;
    stage.home(homePose, () => {
      if (live) setHome(homePose());
    });
    return () => {
      live = false;
    };
  }, [stage]);
  const there = home !== null;
  useEffect(() => {
    if (!there) return;
    const align = () => {
      const now = homePose();
      stage.stand(now);
      setHome(now);
    };
    const sidebar = document.querySelector(".chat-sidebar");
    const observer = new ResizeObserver(align);
    if (sidebar) observer.observe(sidebar);
    addEventListener("resize", align);
    return () => {
      observer.disconnect();
      removeEventListener("resize", align);
    };
  }, [there, stage]);
  return home;
}

/** A card over the ghost at the sidebar's foot, no higher than the window has room for there. */
const above = (home: Pose): CSSProperties => {
  const foot = home.y - (home.size * GHOST_RATIO) / 2 - 12;
  return {
    left: Math.max(12, home.x - home.size / 2),
    bottom: innerHeight - foot,
    maxHeight: foot - 12,
  };
};

/**
 * The sidebar's chats end above `card` while it stands over the foot of it: it is there until
 * somebody answers it, and a chat under it could not be reached.
 */
function useRoom(card: RefObject<HTMLElement | null>, home: Pose | null): void {
  useLayoutEffect(() => {
    const sidebar = document.querySelector<HTMLElement>(".chat-sidebar");
    const foot = sidebar?.querySelector(".chat-sidebar-footer");
    if (!home || !card.current || !sidebar || !foot) return;
    const room = foot.getBoundingClientRect().top - card.current.offsetTop;
    sidebar.style.setProperty("--tour-room", `${room}px`);
    sidebar.toggleAttribute("data-offer", true);
    return () => {
      sidebar.removeAttribute("data-offer");
      sidebar.style.removeProperty("--tour-room");
    };
  }, [card, home]);
}

/**
 * The invitation. It never takes the keyboard: nobody asked for it. Nor does it leave the sidebar,
 * where it would lie over the message box of a small window, or of a chat with a pane beside it.
 */
function Offer({
  stage,
  ghost,
  offer,
  onTake,
  onDecline,
}: {
  readonly stage: TourStage;
  readonly ghost: RefObject<GhostHandle | null>;
  readonly offer: TourOffer;
  readonly onTake: () => void;
  readonly onDecline: () => void;
}) {
  const id = useId();
  const home = useHome(stage);
  const card = useRef<HTMLElement>(null);
  const there = home !== null;
  useTourKeys({ leave: onDecline });
  useRoom(card, home);
  useEffect(() => {
    if (there) ghost.current?.cheer();
  }, [there, ghost]);
  if (!home) return null;
  const words = offerWords(offer);
  return (
    <section
      ref={card}
      className="tour-card tour-home tour-offer"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      data-testid="tour-offer"
      data-placed=""
      style={above(home)}
      {...over}
    >
      <ScenePlayer scene={INVITATION} />
      <div className="tour-words">
        <h2 id={`${id}-title`} className="tour-title">
          {words.title}
        </h2>
        <p id={`${id}-body`} className="tour-body">
          {words.body}
        </p>
        <div className="tour-actions">
          <button type="button" className="g-button g-button-primary g-button-28" onClick={onTake}>
            {words.take}
          </button>
          <button type="button" className="g-button g-button-ghost g-button-28" onClick={onDecline}>
            Not now
          </button>
        </div>
      </div>
    </section>
  );
}

/** The chapters, each as far as it has been walked, and going on from there. */
function Chooser({
  stage,
  ghost,
  available,
  walked,
  finished,
  onTake,
  onDecline,
}: {
  readonly stage: TourStage;
  readonly ghost: RefObject<GhostHandle | null>;
  readonly available: readonly TourStop[];
  readonly walked: ReadonlySet<string>;
  readonly finished?: TourTopic;
  readonly onTake: (topic: TourTopic) => void;
  readonly onDecline: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const home = useHome(stage);
  const there = home !== null;
  /** What the open chat has no control for: a flight leaves it out, so it is not counted here. */
  const [none, setNone] = useState<readonly TourStop[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once, as the ghost is home.
  useLayoutEffect(() => {
    if (there) setNone(absent(available));
  }, [there]);
  const chapters = TOUR_TOPICS.map((topic) => ({
    ...topic,
    at: chapter(
      topic.id,
      available.filter((stop) => !none.includes(stop)),
      walked,
    ),
  }));
  const all = chapters.every(({ at }) => at.stops.length > 0 && at.walked === at.stops.length);
  useTourKeys({ leave: onDecline });
  useEffect(() => {
    if (there) heading.current?.focus({ preventScroll: true });
  }, [there]);
  // The ring closes, its check draws itself, and the ghost is glad: with the last of them, its twirl.
  useEffect(() => {
    if (!there || !finished) return;
    const timer = setTimeout(() => {
      if (all) void ghost.current?.twirl();
      else ghost.current?.cheer();
    }, GLAD_MS);
    return () => clearTimeout(timer);
  }, [there, finished, all, ghost]);
  if (!home) return null;
  return (
    <section
      className="tour-card tour-home tour-topics"
      data-placed=""
      data-testid="tour-topics"
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      style={above(home)}
      {...over}
    >
      <div className="tour-words">
        <h2 ref={heading} id={`${id}-title`} tabIndex={-1} className="tour-title">
          Explore Ghost
        </h2>
        <p id={`${id}-body`} className="tour-body">
          Choose a topic or replay the tour later in Settings under General.
        </p>
        <div className="g-card">
          {chapters.map(({ id: topic, title, detail, at }) => (
            <button
              type="button"
              key={topic}
              className="g-card-open"
              disabled={at.stops.length === 0}
              data-testid={`tour-topic-${topic}`}
              onClick={() => onTake(topic)}
            >
              <span className="g-card-text">
                <Walked topic={topic} at={at} fresh={finished === topic} />
                <span className="tour-topic">
                  <strong className="g-card-name">{title}</strong>
                  {at.stops.length ? <span className="tour-count">{walkedWords(at)}</span> : null}
                  <span className="g-card-line">
                    {at.stops.length ? detail : "Start a chat to explore these tools."}
                  </span>
                </span>
              </span>
              <span className="g-card-open-end">
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </button>
          ))}
        </div>
        <div className="tour-actions">
          <button
            type="button"
            className="g-button g-button-primary g-button-28"
            onClick={onDecline}
          >
            Done
          </button>
        </div>
      </div>
    </section>
  );
}

/** When the ring of a chapter just finished has closed (tour.css). */
const GLAD_MS = 620;

const walkedWords = ({ stops, walked }: Chapter): string =>
  walked === 0
    ? `${stops.length} ${stops.length === 1 ? "stop" : "stops"}`
    : walked === stops.length
      ? "Finished"
      : `${walked} of ${stops.length}`;

/**
 * A chapter's icon in a ring that closes as it is walked. Finished, the ring is whole and a check
 * draws itself in it; one `fresh` from its last stop does so before your eyes.
 */
function Walked({
  topic,
  at: { stops, walked },
  fresh,
}: {
  readonly topic: TourTopic;
  readonly at: Chapter;
  readonly fresh: boolean;
}) {
  const Icon = TOPIC_ICONS[topic];
  const total = Math.max(1, stops.length);
  const done = stops.length > 0 && walked === stops.length;
  return (
    <span
      className="tour-walked"
      data-done={done ? "" : undefined}
      data-fresh={done && fresh ? "" : undefined}
      style={
        { "--walked": walked / total, "--before": Math.max(0, walked - 1) / total } as CSSProperties
      }
      aria-hidden="true"
    >
      <svg className="tour-walked-ring" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <circle cx="16" cy="16" r="14.5" />
        {walked > 0 ? <circle cx="16" cy="16" r="14.5" pathLength={1} /> : null}
        {done ? <path d="M10.5 16.6 14.4 20.4 21.6 12" pathLength={1} /> : null}
      </svg>
      {done && !fresh ? null : <Icon size={14} />}
    </span>
  );
}
