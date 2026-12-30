import { usePrefersReducedMotion } from "@ghost/ui";
import { BotMark } from "@ghost/ui/bot-mark";
import { AgentMark, ASSISTANTS, BOTS, type GhostHandle } from "@ghost/ui/graphite";
import { Folder, Smartphone } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentEntry } from "../../bindings";
import type { BotChoice } from "../../lib/botCard";
import { send } from "../../lib/send";
import {
  constellation,
  GHOST,
  GHOST_HIGH,
  lineOf,
  PICTURE,
  type Place,
  type Step,
  wayIn,
  wayOut,
  wayRound,
} from "./constellation";
import "./setup-map.css";

/** The part of the picture a step is about. */
export type MapFocus = "agents" | "bots" | "phone" | "project" | "extras";
type Group = Exclude<MapFocus, "extras">;

/** Joined to Ghost, on its way to being, or something that could be. */
type Standing = "joined" | "joining" | "open";

/** The most agents the picture draws; the step's list names them all. */
const AGENTS_SHOWN = 9;
/** With none found: the first few this computer could have. While it is looked for: three rings. */
const COULD_HAVE = 5;
const SEEKING = 3;
/** The ring a place is before its step. */
const RING = 12;

/** The picture's own times, in ms: the ghost is there first, then they come one after another. */
const GHOST_FIRST = 360;
const ONE_BY_ONE = 80;
const COMING = 950;
const LANDED = 0.7;
const DRAWING = 420;
const MOVING = 420;
const FOLDING = 300;

const GLIDE = "cubic-bezier(0.32, 0.72, 0, 1)";

interface Drawn {
  readonly key: string;
  readonly group: Group;
  readonly place: Place;
  /** Its turn when a row of places opens. */
  readonly order?: number;
  readonly standing: Standing;
  readonly title: string;
  readonly mark: (size: number) => ReactNode;
  /** Its step has not come yet: a small ring on the ring, which opens into the tile. */
  readonly shut?: boolean;
  /** How high it lies. A flight goes over every place on its way. */
  readonly over?: number;
  /** An outline of a thing that is not there yet. */
  readonly hollow?: boolean;
  readonly label?: string;
}

export interface SetupMapHandle {
  /** Everything folds into the ghost, as setup closes. Answers once it has. */
  fold(): Promise<void>;
}

const share = (value: number) => `${((value / PICTURE) * 100).toFixed(3)}%`;

const frames = (way: readonly Step[], unit: number): Keyframe[] =>
  way.map(({ x, y, size }) => ({
    transform: `translate(-50%, -50%) translate(${(x * unit).toFixed(2)}px, ${(y * unit).toFixed(2)}px) scale(${size.toFixed(4)})`,
  }));

/**
 * Setup's picture: the living ghost in the middle and, on one ring round it, everything it works
 * with. The coding agents of this computer stand under it, the bots that can hand it work over it
 * (four of them, and any other once it is linked), the phone they test on to its left and the first
 * project to its right. It is the same picture
 * from the second step to the last and fills in as setup goes: a found agent flies in round the ghost
 * and its line runs in to it; a place whose step has not come is a small ring that opens into its
 * tile; and what is added gets its line there and then.
 *
 * The markup is the picture at rest, so reduced motion shows just that. The ghost itself is setup's
 * (SetupGhost.tsx): the picture keeps its perch and tells it what to look at. Whole tiles move;
 * nothing is drawn over a mark or changes it (third-party/brand-marks.md).
 */
export function SetupMap({
  focus,
  reached,
  agents,
  linked,
  phone = false,
  project,
  adding = null,
  ghost,
  ref,
}: {
  readonly focus: MapFocus;
  /** How far setup has come: the step whose places stand open, and all before it. */
  readonly reached: "agents" | "project" | "extras";
  readonly agents: readonly AgentEntry[];
  /** The bot of every link there is. */
  readonly linked: readonly BotChoice[];
  /** An Android phone or an iPhone can start here. */
  readonly phone?: boolean;
  /** The first project's name, once one is chosen. */
  readonly project: string | null;
  /** A project on its way: the folder chosen, or the repository being cloned. */
  readonly adding?: string | null;
  readonly ghost?: RefObject<GhostHandle | null>;
  readonly ref?: Ref<SetupMapHandle>;
}) {
  const root = useRef<HTMLElement>(null);
  const reduced = usePrefersReducedMotion();
  // How large the picture is drawn: the marks are laid out at whole pixels, never scaled.
  const [unit, setUnit] = useState(1);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => setUnit(node.clientWidth / PICTURE || 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const found = agents.filter((agent) => agent.availability.state === "ready");
  const looking = agents.filter((agent) => agent.availability.state === "checking").length;
  const none = found.length === 0 && looking === 0;
  const seeking = found.length === 0 && !none;
  const shown = none ? agents.slice(0, COULD_HAVE) : found.slice(0, AGENTS_SHOWN);
  const bots = ASSISTANTS.filter((bot) => BOTS.includes(bot) || linked.includes(bot.id));
  const places = constellation(seeking ? SEEKING : shown.length, bots.length);
  const extras = reached === "extras";
  const drawn: readonly Drawn[] = [
    ...(seeking ? places.agents : []).map((place, index) => ({
      key: `seeking-${index}`,
      group: "agents" as const,
      place,
      order: index,
      standing: "joining" as const,
      title: "",
      shut: true,
      mark: () => null,
    })),
    ...shown.map((agent, index) => ({
      key: `agent-${agent.id}`,
      group: "agents" as const,
      place: places.agents[index] as Place,
      standing: none ? ("open" as const) : ("joined" as const),
      title: agent.name,
      // Its way in leads past the assistants, the project and every agent after it.
      over: shown.length - index,
      mark: (size: number) => (
        <AgentMark agent={agent.id} size={size} label={agent.name} ghost={none} />
      ),
    })),
    ...bots.map((bot, index) => ({
      key: `bot-${bot.id}`,
      group: "bots" as const,
      place: places.bots[index] as Place,
      order: index,
      standing: linked.includes(bot.id) ? ("joined" as const) : ("open" as const),
      title: bot.name,
      shut: !extras && !linked.includes(bot.id),
      mark: (size: number) => <BotMark bot={bot.id} size={size} />,
    })),
    {
      key: "phone",
      group: "phone",
      place: places.phone,
      standing: phone ? "joined" : "open",
      title: phone ? "A phone for your agents" : "A phone for your agents, once set up",
      shut: !extras && !phone,
      hollow: !phone,
      label: "Phone",
      mark: (size) => <Smartphone size={Math.round(size * 0.4)} aria-hidden="true" />,
    },
    {
      key: "project",
      group: "project",
      place: places.project,
      standing: project ? "joined" : adding ? "joining" : "open",
      title: project ?? adding ?? "Your first project",
      shut: reached === "agents" && !project,
      hollow: !project && !adding,
      label: project ?? adding ?? "Project",
      mark: (size) => <Folder size={Math.round(size * 0.4)} aria-hidden="true" />,
    },
  ];

  const active = (group: Group) =>
    group === focus || (focus === "extras" && (group === "phone" || group === "bots"));

  const label = [
    looking || agents.length === 0
      ? "checking for agents"
      : found.length === 1
        ? "1 agent found"
        : `${found.length} agents found`,
    linked.length === 1 ? "1 bot linked" : `${linked.length} bots linked`,
    phone ? "a phone ready" : "no phone yet",
    project ? `first project ${project}` : "no project yet",
  ].join(", ");

  /* ------------------------------------------------------------------ what moves */

  const stood = useRef<ReadonlyMap<string, Drawn> | null>(null);
  const part = (name: "tile" | "line", key: string) =>
    root.current?.querySelector<HTMLElement | SVGElement>(`[data-${name}="${key}"]`) ?? null;
  const go = (
    name: "tile" | "line",
    key: string,
    frames: Keyframe[],
    timing: KeyframeAnimationOptions,
  ) => {
    const drawing = part(name, key);
    if (drawing) send(drawing, frames, timing);
  };
  const known = useRef({ drawn, unit });
  known.current = { drawn, unit };

  // A tile that is new flies in, one that moves up goes along the ring with its line, and a line
  // that has become whole runs in to the ghost. All of it from where the markup already stands.
  useLayoutEffect(() => {
    const before = stood.current;
    stood.current = new Map(drawn.map((item) => [item.key, item]));
    if (reduced || !root.current?.animate) return;
    const size = root.current.clientWidth / PICTURE;
    const run = (key: string, delay: number) =>
      go(
        "line",
        key,
        [
          { strokeDashoffset: 1, opacity: 0 },
          { strokeDashoffset: 0.94, opacity: 1, offset: 0.06 },
          { strokeDashoffset: 0, opacity: 1 },
        ],
        { duration: DRAWING, delay, easing: GLIDE, fill: "backwards" },
      );
    let coming = 0;
    for (const item of drawn) {
      const was = before?.get(item.key);
      const moved = was !== undefined && was.place.angle !== item.place.angle;
      // The four bots stand there from the start, open or linked. Only one more comes in as agents do.
      if (
        !item.shut &&
        (item.group === "agents" || (item.group === "bots" && before && (!was || moved)))
      ) {
        if (!was) {
          const delay = (before ? 0 : GHOST_FIRST) + coming * ONE_BY_ONE;
          coming += 1;
          go("tile", item.key, frames(wayIn(item.place), size), {
            duration: COMING,
            delay,
            fill: "backwards",
          });
          run(item.key, delay + COMING * LANDED);
        } else if (moved) {
          go("tile", item.key, frames(wayRound(was.place, item.place), size), {
            duration: MOVING,
          });
          go(
            "line",
            item.key,
            [
              { transform: `rotate(${was.place.angle - item.place.angle}deg)` },
              { transform: "rotate(0deg)" },
            ],
            { duration: MOVING, easing: GLIDE },
          );
        }
      } else if (item.standing === "joined" && was && was.standing !== "joined") run(item.key, 0);
    }
  });

  // The ghost's part. It looks at what a step is about, and at what has just been added; the agents
  // that are all in get its twirl, once.
  const told = useRef<Set<string>>(new Set());
  const joined = drawn.filter((item) => item.standing === "joined").map((item) => item.key);
  const joinedNow = joined.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: What is joined is told by its keys.
  useEffect(() => {
    const first = told.current.size === 0;
    const added = joined.filter((key) => !told.current.has(key));
    for (const key of added) told.current.add(key);
    if (first || reduced) return;
    const last = added[added.length - 1];
    const tile = last && part("tile", last);
    if (!tile) return;
    ghost?.current?.watch(tile, 1.6);
    if (last.startsWith("agent-")) return;
    const timer = setTimeout(() => ghost?.current?.cheer(), DRAWING);
    return () => clearTimeout(timer);
  }, [joinedNow, reduced, ghost]);
  const all = !looking && found.length > 0;
  const greeted = useRef(false);
  useEffect(() => {
    if (!all || reduced || greeted.current) return;
    // Not marked before it has happened: StrictMode hears this twice.
    const timer = setTimeout(() => {
      greeted.current = true;
      void ghost?.current?.twirl();
    }, GHOST_FIRST + 280);
    return () => clearTimeout(timer);
  }, [all, reduced, ghost]);
  useEffect(() => {
    if (reduced || focus === "agents") return;
    const group = focus === "extras" ? "bots" : focus;
    const tile = root.current?.querySelector(`[data-tile][data-group="${group}"]`);
    if (!tile) return;
    const timer = setTimeout(() => ghost?.current?.watch(tile, 2.2), 120);
    return () => clearTimeout(timer);
  }, [focus, reduced, ghost]);

  useImperativeHandle(ref, () => ({
    fold: async () => {
      if (!root.current?.animate) return;
      const { drawn, unit } = known.current;
      root.current.dataset.folding = "";
      const ways = drawn.flatMap((item, index) => {
        const tile = part("tile", item.key);
        return tile
          ? [
              send(tile, frames(wayOut(item.place), unit), {
                duration: FOLDING,
                delay: (index % 5) * 14,
                fill: "both",
              }).finished,
            ]
          : [];
      });
      await Promise.allSettled(ways);
    },
  }));

  return (
    <figure
      ref={root}
      className="setup-map"
      data-focus={focus}
      aria-label={label}
      data-testid="setup-map"
      style={{ "--unit": unit } as CSSProperties}
    >
      <svg className="setup-map-lines" viewBox={`0 0 ${PICTURE} ${PICTURE}`} aria-hidden="true">
        {drawn.map((item) => {
          const d = lineOf(item.shut ? { ...item.place, tile: RING } : item.place);
          return (
            <g
              key={item.key}
              data-line={item.key}
              data-group={item.group}
              data-state={item.standing}
              data-active={active(item.group) || undefined}
              data-shut={item.shut || undefined}
            >
              {item.standing === "joined" ? (
                <path className="setup-map-line" d={d} pathLength={1} />
              ) : (
                <path className="setup-map-dots" d={d} />
              )}
            </g>
          );
        })}
      </svg>
      <span
        className="setup-map-hub"
        data-perch=""
        aria-hidden="true"
        style={{
          left: share((PICTURE - GHOST) / 2),
          top: share((PICTURE - GHOST_HIGH) / 2),
          width: share(GHOST),
          height: share(GHOST_HIGH),
        }}
      />
      {drawn.map((item) => {
        // A whole and even size, so its middle is on a whole pixel too.
        const size = Math.round((item.place.tile * unit) / 2) * 2;
        return (
          <div
            key={item.key}
            className="setup-map-tile"
            data-tile={item.key}
            data-group={item.group}
            data-state={item.standing}
            data-active={active(item.group) || undefined}
            data-shut={item.shut || undefined}
            data-hollow={item.hollow || undefined}
            title={item.title || undefined}
            style={
              {
                left: share(item.place.x),
                top: share(item.place.y),
                zIndex: item.over,
                "--tile": `${size}px`,
                "--order": item.order ?? 0,
              } as CSSProperties
            }
          >
            <span className="setup-map-mark">{item.mark(size)}</span>
            {item.label && !item.shut ? (
              <span key={item.label} className="setup-map-label">
                {item.label}
              </span>
            ) : null}
          </div>
        );
      })}
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
}
