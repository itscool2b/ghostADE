import { usePrefersReducedMotion } from "@ghost/ui";
import { AgentMark, PixelLoader } from "@ghost/ui/graphite";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Folder,
  FolderOpen,
  type LucideIcon,
  Plus,
  Shield,
  Square,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import "./scenes.css";

/**
 * A scene: a few seconds of the app at work, drawn from its own parts at the head of a tour card,
 * with a hand that does the thing. It is told as moments, one after another, and starts over.
 *
 * A drawing is a function of the time alone: it asks whether a moment has come (`since`) and draws
 * what is true then. CSS carries everything from one moment to the next, on position, scale, opacity
 * and the edge a thing is cut at. So a scene costs one render a moment, never runs while it cannot be
 * seen, and its `still` moment is a finished picture for whoever asks for less motion.
 */
export interface Moment {
  readonly name: string;
  /** How long it holds, in ms. */
  readonly ms: number;
  /** The part the hand goes to (`data-hand` in the drawing). Left out it stays; null puts it away. */
  readonly hand?: string | null;
  /** The hand presses what it is on. */
  readonly press?: boolean;
}

export interface Play {
  /** Whether the scene has come to this moment. */
  readonly since: (name: string) => boolean;
  /** Whether it is this moment now. */
  readonly at: (name: string) => boolean;
}

export interface Scene {
  readonly moments: readonly Moment[];
  /** The moment that says it all by itself. */
  readonly still: string;
  readonly draw: (play: Play) => ReactNode;
}

/** How long the hand takes to get somewhere, and how long it is down for a press, in ms. */
const REACH = 640;
const PRESS = 170;
/** How long a scene takes to go before it starts over, in ms (`--g-dur-row`). */
const OVER = 240;

/** The hand goes to a part and presses it: the two moments nearly every scene is made of. */
export const press = (hand: string, reach = REACH): readonly Moment[] => [
  { name: `to-${hand}`, ms: reach, hand },
  { name: `press-${hand}`, ms: PRESS, press: true },
];

/** What the hand is doing at a moment: the last part it was sent to, and whether it presses now. */
export function handAt(
  moments: readonly Moment[],
  index: number,
): { readonly on: string | null; readonly press: boolean } {
  for (let at = index; at >= 0; at -= 1) {
    const hand = moments[at]?.hand;
    if (hand !== undefined) return { on: hand, press: moments[index]?.press === true };
  }
  return { on: null, press: false };
}

const showing = () => document.visibilityState === "visible";
const onShowing = (change: () => void) => {
  document.addEventListener("visibilitychange", change);
  return () => document.removeEventListener("visibilitychange", change);
};

/**
 * Where the hand points on a part: a little under its middle, so a name can still be read. Taken
 * from where the part is laid out, whatever its own arrival is doing to it.
 */
function grip(part: HTMLElement, stage: HTMLElement): { readonly x: number; readonly y: number } {
  let x = part.offsetWidth / 2;
  let y = part.offsetHeight * 0.62;
  for (let at: Element | null = part; at instanceof HTMLElement && at !== stage; ) {
    x += at.offsetLeft;
    y += at.offsetTop;
    at = at.offsetParent;
  }
  return { x, y };
}

/** Plays a scene. Decorative: the card says in words what it shows. */
export function ScenePlayer({
  scene,
  playing = true,
}: {
  readonly scene: Scene;
  readonly playing?: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const visible = useSyncExternalStore(onShowing, showing, () => true);
  const { moments } = scene;
  const [time, setTime] = useState({ run: 0, at: 0, over: false });
  const stage = useRef<HTMLDivElement>(null);
  const hand = useRef<HTMLSpanElement>(null);
  const index = reduced ? moments.findIndex(({ name }) => name === scene.still) : time.at;
  useEffect(() => {
    if (reduced || !playing || !visible) return;
    const { run, at, over } = time;
    const timer = setTimeout(
      () => {
        if (over) setTime({ run: run + 1, at: 0, over: false });
        else if (at < moments.length - 1) setTime({ run, at: at + 1, over: false });
        else setTime({ run, at, over: true });
      },
      over ? OVER : (moments[at]?.ms ?? OVER),
    );
    return () => clearTimeout(timer);
  }, [reduced, playing, visible, time, moments]);

  const { on, press: down } = handAt(moments, index);
  // The hand goes to where its part now is. A press shows on the part as well.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new run draws new parts.
  useLayoutEffect(() => {
    const ground = stage.current;
    const pointer = hand.current;
    const part = on === null ? null : ground?.querySelector<HTMLElement>(`[data-hand~="${on}"]`);
    if (!ground || !pointer || !part) return;
    const { x, y } = grip(part, ground);
    pointer.style.setProperty("--x", `${Math.round(x)}px`);
    pointer.style.setProperty("--y", `${Math.round(y)}px`);
    if (down) part.setAttribute("data-hit", "");
    return () => part.removeAttribute("data-hit");
  }, [on, down, time.run, index]);

  const play: Play = {
    since: (name) => index >= moments.findIndex((moment) => moment.name === name),
    at: (name) => moments[index]?.name === name,
  };
  return (
    <div className="scene" data-over={time.over ? "" : undefined} aria-hidden="true" inert>
      <div ref={stage} key={time.run} className="scene-stage">
        {scene.draw(play)}
        <span
          ref={hand}
          className="scene-hand"
          data-away={on === null || reduced ? "" : undefined}
          data-press={down ? "" : undefined}
        >
          <span>
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
              <path d="M4 3.2 16 9.4 10.7 11 8.6 16.4Z" />
            </svg>
          </span>
        </span>
      </div>
    </div>
  );
}

const names = (...all: readonly (string | false | undefined)[]) => all.filter(Boolean).join(" ");

/** A place on the stage, which is 360 by 156: from its top left corner, in px. */
export type At = readonly [x: number, y: number, width?: number, height?: number];

const placed = (at: At | undefined, more?: CSSProperties): CSSProperties | undefined =>
  at
    ? { position: "absolute", left: at[0], top: at[1], width: at[2], height: at[3], ...more }
    : more;

interface Part {
  /** Its name for the hand. */
  readonly hand?: string;
  readonly at?: At;
  readonly className?: string;
  readonly children?: ReactNode;
}

/**
 * What arrives in a scene: not there until `on`, then in from a side, `late` steps after its kin.
 * With `grows` it opens over what is there, out of what was pressed: that point, in its own box.
 * It goes at once, unless it `leaves`: then it is seen off upward.
 */
export function In({
  on,
  from = "below",
  late = 0,
  grows,
  leaves = false,
  hand,
  at,
  className,
  children,
}: Part & {
  readonly on: boolean;
  readonly from?: "below" | "above" | "left" | "right" | "small" | "here";
  readonly late?: number;
  readonly grows?: string;
  readonly leaves?: boolean;
}) {
  const how = { ...(late ? { "--late": late } : null), ...(grows ? { "--grows": grows } : null) };
  return (
    <div
      className={names("scene-in", className)}
      data-from={grows ? "opener" : from}
      data-on={on ? "" : undefined}
      data-leaves={leaves ? "" : undefined}
      data-hand={hand}
      style={placed(at, how as CSSProperties)}
    >
      {children}
    </div>
  );
}

/**
 * What is carried across a scene: `by` so many px from where it is drawn, on the spring, `late`
 * steps after the rest.
 */
export function Carried({
  by = [0, 0],
  scale = 1,
  late = 0,
  hand,
  at,
  className,
  children,
}: Part & {
  readonly by?: readonly [x: number, y: number];
  readonly scale?: number | readonly [x: number, y: number];
  readonly late?: number;
}) {
  const [x, y] = typeof scale === "number" ? [scale, scale] : scale;
  const how = {
    transform: `translate(${by[0]}px, ${by[1]}px) scale(${x}, ${y})`,
    ...(late ? { "--late": late } : null),
  };
  return (
    <div
      className={names("scene-carried", className)}
      data-hand={hand}
      style={placed(at, how as CSSProperties)}
    >
      {children}
    </div>
  );
}

/** A piece of the window, cut out: the pane's own ground, edge and corners. */
export function Sheet({ hand, at, className, children }: Part) {
  return (
    <div className={names("scene-sheet", className)} data-hand={hand} style={placed(at)}>
      {children}
    </div>
  );
}

/** A menu: it `grows` out of what opened it. */
export function Menu({
  className,
  ...menu
}: Part & { readonly on: boolean; readonly grows: string }) {
  return <In className={names("g-menu", className)} {...menu} />;
}

/** A menu's row: what stands before its name, the name, and the check when it is the chosen one. */
export function MenuRow({
  mark,
  chosen,
  hand,
  children,
}: Part & { readonly mark?: ReactNode; readonly chosen?: boolean }) {
  return (
    <span className="g-menu-item" data-hand={hand}>
      {mark}
      <span className="scene-grow">{children}</span>
      {chosen === undefined ? null : <Chosen on={chosen} />}
    </span>
  );
}

/** The check beside what is chosen. */
export function Chosen({ on }: { readonly on: boolean }) {
  return <Check size={14} className="scene-check" data-on={on ? "" : undefined} />;
}

/** Words typed a key at a time once `on`, with the caret after them. */
export function Typed({
  text,
  on,
  caret = true,
}: {
  readonly text: string;
  readonly on: boolean;
  readonly caret?: boolean;
}) {
  return (
    <span
      className="scene-typed"
      data-on={on ? "" : undefined}
      data-caret={caret ? "" : undefined}
      style={{ "--keys": text.length } as CSSProperties}
    >
      <span>{text}</span>
    </span>
  );
}

/** Text that is only there to be text: lines of it, each a share of the width. */
export function Lines({ widths, at }: { readonly widths: readonly number[]; readonly at?: At }) {
  return (
    <span className="scene-lines" style={placed(at)}>
      {widths.map((width, line) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Lines never move.
        <span key={line} style={{ width: `${width}%` }} />
      ))}
    </span>
  );
}

/** A sidebar's own entry: its icon and its name, and a count or a key after them. */
export function NavRow({
  icon: Icon,
  hand,
  end,
  children,
}: Part & { readonly icon: LucideIcon; readonly end?: ReactNode }) {
  return (
    <span className="chat-nav-action" data-hand={hand}>
      <Icon size={16} />
      <span>{children}</span>
      {end}
    </span>
  );
}

/** A project in the sidebar: its folder and its name. */
export function ProjectRow({
  name,
  open = true,
  hand,
}: {
  readonly name: string;
  readonly open?: boolean;
  readonly hand?: string;
}) {
  const Icon = open ? FolderOpen : Folder;
  return (
    <span className="chat-project-heading">
      <span className="chat-project-fold">
        <Icon size={16} />
      </span>
      <span className="chat-project-name" data-hand={hand}>
        <span className="chat-project-label">{name}</span>
      </span>
    </span>
  );
}

/**
 * A project's chats, on the stem under its folder. `missing` of them are not there (yet, or any
 * more), and the stem ends that much higher.
 */
export function Chats({
  missing = 0,
  late = 0,
  children,
}: {
  readonly missing?: number;
  readonly late?: number;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="chat-chats scene-chats"
      style={{ "--missing": missing, "--late": late } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** A chat in the sidebar: the app's own row. */
export function ChatRow({
  title,
  time,
  on = false,
  state,
  hand,
}: {
  readonly title: string;
  readonly time?: string;
  readonly on?: boolean;
  readonly state?: ReactNode;
  readonly hand?: string;
}) {
  return (
    <span className="chat-row" aria-current={on} data-hand={hand}>
      <span className="chat-row-title">{title}</span>
      {state ? <span className="chat-row-status">{state}</span> : null}
      {time && !state ? <span className="chat-row-time">{time}</span> : null}
    </span>
  );
}

/** The message box, with what stands in it, the controls at its foot and its send button. */
export function Box({
  at,
  children,
  controls,
  ready = false,
  working = false,
  send,
  hand,
}: Part & {
  /** What is chosen for this chat, at the foot's right end. */
  readonly controls?: ReactNode;
  /** What stands in the send button's place. */
  readonly send?: ReactNode;
  /** Something is written, so the send button can act. */
  readonly ready?: boolean;
  /** An agent is at work and nothing is written: the button stops it. */
  readonly working?: boolean;
}) {
  return (
    <div className="scene-box" style={placed(at)}>
      <div className="scene-box-words">{children}</div>
      <div className="scene-box-foot">
        <span className="scene-tool" data-hand="plus">
          <Plus size={16} />
        </span>
        <span className="scene-tool">
          <Shield size={14} />
        </span>
        <span className="scene-box-end">{controls}</span>
        {send ?? (
          <span
            className="scene-send"
            data-ready={ready ? "" : undefined}
            data-working={working ? "" : undefined}
            data-hand={hand}
          >
            {working ? (
              <Square size={9} fill="currentColor" />
            ) : (
              <ArrowUp size={14} strokeWidth={2.25} />
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** What the box says while nothing is written, until something is. */
export function Ask({
  gone = false,
  children,
}: {
  readonly gone?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="scene-ask" data-gone={gone ? "" : undefined}>
      {children}
    </span>
  );
}

/** An agent as the message box names it. */
export function AgentName({
  agent,
  name,
  more = false,
  hand,
}: {
  readonly agent: string;
  readonly name: string;
  readonly more?: boolean;
  readonly hand?: string;
}) {
  return (
    <span className="scene-agent" data-hand={hand}>
      <AgentMark agent={agent} size={16} />
      {name}
      {more ? <ChevronDown size={12} /> : null}
    </span>
  );
}

/** One thing changing into another in the same place: the first until `turned`, then the second. */
export function Turned({
  turned,
  children,
}: {
  readonly turned: boolean;
  readonly children: readonly [ReactNode, ReactNode];
}) {
  return (
    <span className="scene-turned" data-turned={turned ? "" : undefined}>
      <span>{children[0]}</span>
      <span>{children[1]}</span>
    </span>
  );
}

/** A card's row in a page of settings: a name, one line under it and what it offers. */
export function SettingRow({
  mark,
  name,
  line,
  children,
}: Part & { readonly mark?: ReactNode; readonly name: string; readonly line: string }) {
  return (
    <span className="g-card-row">
      <span className="g-card-text">
        {mark}
        <span>
          <span className="g-card-name">{name}</span>
          <span className="g-card-line">{line}</span>
        </span>
      </span>
      {children}
    </span>
  );
}

/** One of a few to choose between: a tab, or a part of a segmented control. */
export function Segment({ on, hand, children }: Part & { readonly on: boolean }) {
  return (
    <button type="button" className="g-segment" aria-pressed={on} data-hand={hand}>
      {children}
    </button>
  );
}

/** The app's switch, turned by the scene. */
export function Switch({ on, hand }: { readonly on: boolean; readonly hand?: string }) {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-checked={on}
      className="g-switch"
      checked={on}
      readOnly
      data-hand={hand}
    />
  );
}

/** What an agent is doing now, in one line. */
export function Working({ words, agent }: { readonly words: string; readonly agent?: string }) {
  return (
    <span className="scene-working">
      {agent ? (
        <AgentMark agent={agent} size={16} state="tool" />
      ) : (
        <PixelLoader size={12} tempo="tool" />
      )}
      <span>{words}</span>
    </span>
  );
}

/** A message you sent. */
export function Said({ children }: { readonly children: ReactNode }) {
  return <span className="scene-said">{children}</span>;
}
