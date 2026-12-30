import { boxPath, LineArt, ringPath } from "@ghost/ui/art";
import { Ghost, type GhostMood, LOGO_VIEWBOX } from "@ghost/ui/graphite";
import type { CSSProperties, ReactNode } from "react";
// The drawings carry their own rules, for a page that draws one without the app's entry.
import "../../art.css";

/*
 * The desktop's drawings, in the art kit's line (owner, 9 December 2026: the app takes the website's
 * art style): the thing a page is about, drawn by hand, and the ghost at home in it. The ghost is
 * the one spot of colour. Each is decorative: the words beside it say what it shows. Its lines draw
 * themselves once as it arrives and then stand still (owner, 28 December 2026); only the ghost looks
 * about and blinks.
 */

const turn = (i: number) => ({ "--i": i }) as CSSProperties;

/** A line that draws itself as the drawing arrives, in its turn. */
function Line({ d, i = 0, className }: { d: string; i?: number; className?: string }) {
  return <path d={d} pathLength={1} className={className} style={turn(i)} />;
}

/** Something made of paper: it hides what is behind it, and has a line round it. */
function Sheet({ d, i = 0, className }: { d: string; i?: number; className?: string }) {
  return (
    <>
      <path d={d} className="paper" style={turn(i)} />
      <Line d={d} i={i} className={className} />
    </>
  );
}

/** Where the ghost is: its top left corner and its width, in the drawing's own units. */
interface Haunt {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly mood?: GhostMood;
}

/** Every drawing that stands on an empty page is this large, so they all stand alike. */
const PAGE = [160, 96] as const;

/**
 * Lines behind the ghost, the ghost, and lines before it. It rises into its place once the lines
 * are there. Where it looks over something, what it looks over hides its whole hem (three quarters
 * of its width under its top, and lower): a hem that shows by a hair reads as bitten.
 */
function Drawing({
  size = PAGE,
  className,
  ghost,
  behind,
  children,
}: {
  size?: readonly [number, number];
  className?: string;
  ghost: Haunt;
  behind?: ReactNode;
  children?: ReactNode;
}) {
  const [width, height] = size;
  const viewBox = `0 0 ${width} ${height}`;
  const share = (value: number, of: number) => `${((value / of) * 100).toFixed(2)}%`;
  return (
    <span
      className={className ? `drawing ${className}` : "drawing"}
      style={{ aspectRatio: `${width} / ${height}` }}
      aria-hidden="true"
    >
      {behind ? <LineArt viewBox={viewBox}>{behind}</LineArt> : null}
      <span
        className="drawing-ghost"
        style={{
          left: share(ghost.x, width),
          top: share(ghost.y, height),
          width: share(ghost.width, width),
          aspectRatio: `${LOGO_VIEWBOX[0]} / ${LOGO_VIEWBOX[1]}`,
        }}
      >
        <Ghost look calm mood={ghost.mood} />
      </span>
      {children ? <LineArt viewBox={viewBox}>{children}</LineArt> : null}
    </span>
  );
}

/**
 * Remote access, as it stands: this computer, the relay (the ghost) and what reaches it. Off, the
 * two links are not made and the ghost sleeps. While a phone asks to be paired they are still not
 * made, and the ghost is up and waiting for the answer. On, they are drawn. With someone connected a
 * spot lights on the phone.
 */
export function RemoteDrawing({ state }: { state: "off" | "asking" | "on" | "live" }) {
  const link = state === "off" || state === "asking" ? "dash faded" : undefined;
  return (
    <Drawing
      size={[280, 92]}
      className="remote-drawing"
      ghost={{
        x: 114,
        y: 22,
        width: 52,
        mood: state === "off" ? "asleep" : state === "asking" ? "wait" : "idle",
      }}
      behind={
        <>
          {/* This computer: a screen with a chat on it, on its stand. */}
          <Sheet d={boxPath(6, 10, 78, 52, 6)} i={0} />
          <Line d="M45 62v11M30 75h30" i={1} />
          <Line d="M18 26h30M18 36h20M18 46h36" i={2} className="faded" />
          <Line d="M88 44c7-6 14-6 21 0" i={3} className={link} />
          <Line d="M172 44c8-7 20-7 32 0" i={5} className={link} />
          {/* What reaches it: a phone. */}
          <Sheet d={boxPath(210, 4, 44, 80, 9)} i={6} />
          <Line d="M226 12h12" i={7} />
          <Line d="M220 30h24M220 40h16M220 50h20" i={8} className="faded" />
          {state === "live" ? (
            <path d={ringPath(244, 72, 3)} className="dot live" style={turn(9)} />
          ) : null}
        </>
      }
    />
  );
}

/** A list of devices with none in it: a phone and a tablet, waiting. */
export function DevicesDrawing() {
  return (
    <Drawing ghost={{ x: 84, y: 7.5, width: 44 }}>
      <Sheet d={boxPath(68, 38, 74, 50, 8)} i={0} />
      <Line d="M98 80h14" i={1} className="faded" />
      <Sheet d={boxPath(22, 16, 40, 72, 9)} i={2} />
      <Line d="M36 24h12" i={3} />
    </Drawing>
  );
}

/** No other computer yet: a laptop here, a larger one elsewhere, and the ghost at home there. */
export function ComputersDrawing() {
  return (
    <Drawing ghost={{ x: 85, y: 5.5, width: 44 }}>
      <Sheet d={boxPath(66, 36, 82, 46, 7)} i={0} />
      <Line d="M107 82v7M94 89h26" i={1} />
      <Sheet d={boxPath(20, 46, 60, 38, 6)} i={2} />
      <Sheet d="M10 84h80l-4 6H14z" i={3} />
      <Line d="M32 58h20M32 67h32" i={4} className="faded" />
    </Drawing>
  );
}

/** A list of bots with none linked: the ghost, and a bot it could talk to. */
export function BotsDrawing() {
  return (
    <Drawing ghost={{ x: 14, y: 28, width: 48 }}>
      <Line d="M68 52h14" i={0} className="dash" />
      <Sheet d={boxPath(90, 30, 50, 44, 12)} i={1} />
      <Line d="M115 30v-9" i={2} />
      <Line d={ringPath(115, 17, 3.4)} i={3} />
      <Line d="M106 47v7M124 47v7" i={4} className="ink" />
      <Line d="M109 64h12" i={5} className="faded" />
    </Drawing>
  );
}

/** Automations with none made: a clock, and the ghost waiting behind it for the hour. */
export function AutomationsDrawing() {
  return (
    <Drawing ghost={{ x: 58, y: 2, width: 46 }}>
      <Sheet d={ringPath(80, 62, 29)} i={0} />
      <Line d="M80 38v3M80 83v3M56 62h3M101 62h3" i={1} className="faded" />
      <Line d="M80 62V46M80 62l11 7" i={2} className="ink" />
    </Drawing>
  );
}

/** Nothing was sent here yet: an open envelope with a letter in it, and the ghost behind it. */
export function EnvelopeDrawing() {
  return (
    <Drawing
      ghost={{ x: 88, y: 6, width: 44 }}
      behind={<Line d="M36 44 80 14l44 30" i={0} className="faded" />}
    >
      <Sheet d="M46 50V25a5 5 0 0 1 5-5h34a5 5 0 0 1 5 5v25" i={1} />
      <Line d="M56 31h22" i={2} className="ink" />
      <Line d="M56 40h16" i={2} className="faded" />
      <Sheet d={boxPath(36, 44, 88, 48, 7)} i={3} />
      <Line d="M37 47l38 25a9 9 0 0 0 10 0l38-25" i={4} />
    </Drawing>
  );
}

/** A chat with nothing said yet: the message box, a few words in it, and an answer to come. */
export function ChatDrawing() {
  return (
    <Drawing ghost={{ x: 28, y: 9, width: 52 }}>
      <Line d="M96 20h38M96 31h24" i={0} className="faded" />
      <Sheet d={boxPath(14, 45, 132, 40, 14)} i={1} />
      <Line d="M30 65h30" i={2} className="ink" />
      <Line d={ringPath(127, 65, 9)} i={3} />
      <Line d="M127 69v-8M123.4 64.4l3.6-3.6 3.6 3.6" i={4} />
    </Drawing>
  );
}

/** Notes with none written: two sheets, and the ghost between them. */
export function NotesDrawing() {
  return (
    <Drawing
      ghost={{ x: 74, y: 30, width: 50 }}
      behind={<Line d={boxPath(70, 8, 58, 70, 8)} i={0} className="faded" />}
    >
      <Sheet d={boxPath(32, 18, 60, 72, 8)} i={1} />
      <Line d="M44 36h34" i={2} className="ink" />
      <Line d="M44 48h26M44 60h32M44 72h18" i={3} className="faded" />
    </Drawing>
  );
}

/** No device chosen yet: a phone with the ghost on it, and the chat it sits next to. */
export function PhoneDrawing() {
  return (
    <Drawing
      ghost={{ x: 70, y: 34, width: 32 }}
      behind={
        <>
          <Line d="M10 32h32M10 43h22M10 54h27" i={0} className="faded" />
          <Sheet d={boxPath(60, 4, 52, 88, 12)} i={1} />
          <Line d="M79 13h14" i={2} />
          <Line d="M74 74h24M74 82h15" i={3} className="faded" />
        </>
      }
    />
  );
}

/** No game here yet: the ghost has the controller. */
export function GameDrawing() {
  return (
    <Drawing ghost={{ x: 56, y: 9, width: 48 }}>
      <Sheet
        d="M48 42h64c14 0 21 11 23.5 26 2.3 15-4.5 23-13.5 23-7 0-11.5-6.5-16-13H54c-4.5 6.5-9 13-16 13-9 0-15.8-8-13.5-23C27 53 34 42 48 42Z"
        i={0}
      />
      <Line d="M50 53v14M43 60h14" i={1} className="ink" />
      <Line d={ringPath(114, 64, 4)} i={2} />
      <Line d={ringPath(103, 55, 3.2)} i={3} className="faded" />
    </Drawing>
  );
}

/** No art or sound yet: a picture in its frame with the ghost over the hills, and a sound beside it. */
export function AssetsDrawing() {
  return (
    <Drawing
      ghost={{ x: 42, y: 20, width: 40 }}
      behind={<Sheet d={boxPath(16, 10, 94, 76, 9)} i={0} />}
    >
      <path
        d="M18 68l20-17 17 14 15-17 21 20 17-8v16a8 8 0 0 1-8 8H26a8 8 0 0 1-8-8Z"
        className="paper"
        style={turn(1)}
      />
      <Line d="M18 68l20-17 17 14 15-17 21 20 17-8" i={1} />
      <Line d="M124 40v16M133 30v36M142 38v20" i={2} className="ink" />
    </Drawing>
  );
}

/** The browser with no page to show: its window, the address bar, and the ghost where a page would be. */
export function BrowserDrawing() {
  return (
    <Drawing
      ghost={{ x: 57, y: 32, width: 46 }}
      behind={
        <>
          <Sheet d={boxPath(16, 6, 128, 84, 11)} i={0} />
          <Line d="M16 23h128" i={1} />
          <Line d={`${ringPath(27, 14.5, 1.8)}${ringPath(35, 14.5, 1.8)}`} i={2} />
          <Line d="M50 14.5h54" i={2} className="faded" />
          <Line d="M68 82h24" i={3} className="faded" />
        </>
      }
    />
  );
}

/** No plan yet: a list of steps, the first one ticked, and the ghost holding it. */
export function PlanDrawing() {
  return (
    <Drawing ghost={{ x: 7, y: 30, width: 52 }}>
      <Sheet d={boxPath(57, 10, 78, 80, 9)} i={0} />
      <Sheet d={boxPath(82, 5, 28, 11, 4.5)} i={1} />
      <Line d={boxPath(68, 27, 10, 10, 3)} i={2} />
      <Line d="M70.5 32l2.5 2.5 4.5-5" i={3} className="ink" />
      <Line d="M86 32h36" i={3} className="ink" />
      <Line d={boxPath(68, 47, 10, 10, 3)} i={4} className="faded" />
      <Line d="M86 52h26" i={4} className="faded" />
      <Line d={boxPath(68, 67, 10, 10, 3)} i={5} className="faded" />
      <Line d="M86 72h32" i={5} className="faded" />
    </Drawing>
  );
}

/** Nothing removed: a folder, and the ghost coming out of it. */
export function FolderDrawing() {
  return (
    <Drawing
      ghost={{ x: 53, y: 13, width: 54 }}
      behind={
        <Sheet
          d="M32 36a7 7 0 0 1 7-7h20l8 8h54a7 7 0 0 1 7 7v38a7 7 0 0 1-7 7H39a7 7 0 0 1-7-7Z"
          i={0}
        />
      }
    >
      <Sheet
        d="M27 50h106a5 5 0 0 1 4.9 6l-5.6 27a7 7 0 0 1-6.9 5.6H34.6a7 7 0 0 1-6.9-5.6l-5.6-27a5 5 0 0 1 4.9-6Z"
        i={1}
      />
      <Line d="M42 64h26" i={2} className="faded" />
    </Drawing>
  );
}

/** No agent on this computer yet: a terminal with a prompt, and the ghost looking over it. */
export function AgentsDrawing() {
  return (
    <Drawing ghost={{ x: 82, y: 6, width: 46 }}>
      <Sheet d={boxPath(18, 38, 124, 50, 10)} i={0} />
      <Line d="M32 56l9 7-9 7" i={1} className="ink" />
      <Line d="M49 70h20" i={2} />
    </Drawing>
  );
}

/** A project with no variables yet: the ghost has the key, and the lines of a .env beside it. */
export function KeysDrawing() {
  return (
    <Drawing
      ghost={{ x: 14, y: 22, width: 54 }}
      behind={<Line d="M90 18h46M90 30h28" i={2} className="faded" />}
    >
      <Sheet d={`${ringPath(72, 60, 14)}${ringPath(72, 60, 5.5)}`} i={0} />
      <Line d="M86 60h52M124 60v12M134 60v9" i={1} />
    </Drawing>
  );
}

/** Software Factory with nothing to do yet: the ghost, handing work to three. */
export function FactoryDrawing() {
  return (
    <Drawing ghost={{ x: 8, y: 26, width: 48 }}>
      <Line d="M64 48h14M78 20v56M78 20h12M78 48h12M78 76h12" i={0} />
      <Sheet d={boxPath(92, 9, 56, 22, 7)} i={1} />
      <Sheet d={boxPath(92, 37, 56, 22, 7)} i={2} />
      <Sheet d={boxPath(92, 65, 56, 22, 7)} i={3} />
      <Line d="M102 20h26" i={2} className="ink" />
      <Line d="M102 48h34M102 76h20" i={4} className="faded" />
    </Drawing>
  );
}

/** Nothing decided yet: a signpost with two ways to go, and the ghost at its foot. */
export function DecisionsDrawing() {
  return (
    <Drawing ghost={{ x: 88, y: 42, width: 46 }} behind={<Line d="M72 10v80M52 90h84" i={0} />}>
      <Sheet d="M72 14h44l9 9-9 9H72Z" i={1} />
      <Sheet d="M72 38H36l-9 9 9 9h36Z" i={2} />
      <Line d="M82 23h22" i={3} className="ink" />
      <Line d="M42 47h20" i={3} className="faded" />
    </Drawing>
  );
}

/** No pull request, no issue: a branch that left the line and comes back to it, and who took it. */
export function PullsDrawing() {
  return (
    <Drawing ghost={{ x: 58, y: 12, width: 44 }}>
      <Line d="M10 80h140" i={0} />
      <Line d="M28 80c10 0 8-26 18-26M114 54c10 0 8 26 18 26" i={1} />
      <Sheet d={boxPath(46, 42, 68, 24, 8)} i={2} />
      <Line d="M56 51h26" i={3} className="ink" />
      <Line d="M56 58h40" i={3} className="faded" />
      <Sheet d={ringPath(28, 80, 5)} i={1} />
      <Sheet d={ringPath(132, 80, 5)} i={2} />
    </Drawing>
  );
}

/** No changes: two files, line for line the same, and the ghost between them. */
export function ChangesDrawing() {
  return (
    <Drawing ghost={{ x: 57, y: 27, width: 46 }}>
      <Sheet d={boxPath(4, 16, 46, 64, 8)} i={0} />
      <Sheet d={boxPath(110, 16, 46, 64, 8)} i={1} />
      <Line d="M14 31h22M120 31h22" i={2} className="ink" />
      <Line d="M14 43h15M14 55h26M14 67h18M120 43h15M120 55h26M120 67h18" i={3} className="faded" />
    </Drawing>
  );
}

/** Nothing found: the ghost in the glass. */
export function SearchDrawing() {
  return (
    <Drawing
      ghost={{ x: 48, y: 22, width: 42 }}
      behind={
        <>
          <Line d="M8 34h20M8 46h13" i={2} className="faded" />
          <Sheet d={ringPath(70, 42, 34)} i={0} />
          <Line d="M95 67l24 22" i={1} />
          <Line d="M112 26h36M120 38h22" i={2} className="faded" />
        </>
      }
    />
  );
}

/** Nothing new: a bell that is quiet, and the ghost asleep beside it. */
export function BellDrawing() {
  return (
    <Drawing ghost={{ x: 78, y: 44, width: 48, mood: "asleep" }}>
      <Sheet d="M36 72c7-5 9-11 9-20V44c0-12 8-20 19-20s19 8 19 20v8c0 9 2 15 9 20Z" i={0} />
      <Line d="M64 24v-7" i={1} />
      <Line d="M56 78c1 5 4 7 8 7s7-2 8-7" i={2} />
      <Line d="M124 34h12l-12 13h12" i={3} className="faded" />
      <Line d="M142 17h9l-9 10h9" i={4} className="faded" />
    </Drawing>
  );
}
