import {
  type CSSProperties,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import reel from "../film.json";
import { useInView, usePageVisible, useReducedMotion, useWellInView } from "../motion";
import {
  CHAPTERS,
  type Chapter,
  COMING,
  type Coming,
  type LineName,
  type Look,
  type MarkName,
  type PartName,
} from "./film-story";
import { Glyph } from "./Glyph";
import { cheer, Perch, watch } from "./Thread";

/**
 * The film: the app's own window, large, playing one working day (film-story.ts) while a camera
 * moves over it. Its pictures are cut from the real app (scripts/film.mjs) and laid where they were
 * taken, so every moment of it is the app as it is. It plays while it is well on screen and holds
 * where it is otherwise. Its chapters stand under it by name, each a radio: pressing one goes there.
 *
 * The printed page shows the picture each chapter ends on, chosen by the same radios, and that is
 * all there is without scripts and where motion is not welcome.
 */

interface Part {
  readonly box: readonly number[];
  readonly radius?: number;
  readonly shadow?: string;
  /** What lies between it and the window, for a page over the window. */
  readonly over?: string;
}
const PARTS: Readonly<Record<PartName, Part>> = reel.parts;
const MARKS: Readonly<Record<MarkName, readonly number[]>> = reel.marks;
const ENDS: Readonly<Record<LineName, readonly number[]>> = reel.ends;
const TALL: Readonly<Record<string, readonly number[]>> = reel.tall;
const STORY: readonly Chapter[] = CHAPTERS;

type Box = readonly [x: number, y: number, width: number, height: number];
const four = ([x = 0, y = 0, width = 0, height = 0]: readonly number[]): Box => [
  x,
  y,
  width,
  height,
];

const file = (name: string, density: number) => `/product/film/${name}-${density}.webp`;
const files = (name: PartName) =>
  reel.densities
    .map((density) => `${file(name, density)} ${four(PARTS[name].box)[2] * density}w`)
    .join(", ");

// ------------------------------------------------------------------------------- the story, laid out

/** One picture of a chapter: from which of its moments until which it is there. */
interface Layer {
  readonly key: string;
  readonly name: PartName;
  readonly coming: Coming;
  readonly from: number;
  readonly until: number;
  /** Whether it is seen going, as a page is that is closed. */
  readonly closes?: boolean;
}

/** What comes like this hides all that lies under it from its first frame. */
const SOLID: readonly Coming[] = ["cut", "right", "up"];
/** Whether some parts, none of which lies over another, cover one whole. */
function covered(name: PartName, by: readonly PartName[]): boolean {
  const [x, y, width, height] = four(PARTS[name].box);
  const hidden = by.map((other) => {
    const [left, top, w, h] = four(PARTS[other].box);
    const across = Math.min(x + width, left + w) - Math.max(x, left);
    const down = Math.min(y + height, top + h) - Math.max(y, top);
    return Math.max(0, across) * Math.max(0, down);
  });
  return hidden.reduce((sum, one) => sum + one, 0) >= width * height;
}

function layersOf({ base, moments }: Chapter): readonly Layer[] {
  const layers: Layer[] = base.map((name) => ({
    key: name,
    name,
    coming: "cut",
    from: -1,
    until: Number.POSITIVE_INFINITY,
  }));
  for (const [at, { show = [], hide = [], close }] of moments.entries()) {
    const come = show.map((shown): readonly [PartName, Coming] =>
      typeof shown === "string" ? [shown, COMING[shown] ?? "cut"] : shown,
    );
    // Two edges that meet at a size of their own let through a hair of what lies under them, so what
    // is covered whole goes.
    const over = come.flatMap(([name, coming]) =>
      SOLID.includes(coming) && !PARTS[name].radius ? [name] : [],
    );
    for (const [index, layer] of layers.entries()) {
      const closes = layer.name === close;
      if (layer.until > at && (closes || hide.includes(layer.name) || covered(layer.name, over)))
        layers[index] = { ...layer, until: at, closes };
    }
    for (const [name, coming] of come)
      layers.push({
        key: `${name} ${at}`,
        name,
        coming,
        from: at,
        until: Number.POSITIVE_INFINITY,
      });
  }
  return layers;
}
const LAYERS = STORY.map(layersOf);
/** When each moment of a chapter is over, in ms from its beginning. */
const OVER = STORY.map(({ moments }) => {
  let sum = 0;
  return moments.map(({ ms }) => {
    sum += ms;
    return sum;
  });
});

const WHOLE: Look = [0, 0, reel.width];
/** How long the camera takes, and the pointer at the least before a press. */
const GLIDE = 1100;
const REST = 170;

/** All that is true at a moment of a chapter. */
interface Scene {
  readonly look: readonly [wide: Look, near: Look];
  readonly glide: number;
  readonly hand: MarkName | undefined;
  /** The moment the pointer was sent off, -1 before that, and how long it has for the way. */
  readonly sent: number;
  readonly reach: number;
  readonly pressed: boolean;
  readonly down: boolean;
  readonly outline: readonly [MarkName, string] | null;
  readonly caret: LineName | null;
}

/** What the pointer goes to last in a chapter: there it is when the next one begins. */
const LEFT = STORY.map(({ moments }) => moments.findLast(({ hand }) => hand)?.hand);

function sceneAt(chapter: number, moment: number): Scene {
  let scene: Scene = {
    look: [WHOLE, WHOLE],
    glide: GLIDE,
    hand: LEFT.at(chapter - 1),
    sent: -1,
    reach: 0,
    pressed: false,
    down: false,
    outline: null,
    caret: null,
  };
  for (const [at, now] of (STORY[chapter]?.moments ?? []).slice(0, moment + 1).entries()) {
    scene = {
      look: now.look ?? scene.look,
      glide: now.look ? (now.glide ?? GLIDE) : scene.glide,
      hand: now.hand ?? scene.hand,
      sent: now.hand ? at : scene.sent,
      reach: now.hand ? Math.max(240, now.ms - REST) : scene.reach,
      // It lets go once what it pressed has happened.
      pressed: now.hand ? false : scene.pressed || scene.down,
      down: now.press === true,
      outline: now.outline === undefined ? scene.outline : now.outline,
      caret: now.caret === undefined ? scene.caret : now.caret,
    };
  }
  return scene;
}

/** The closest a part is ever seen: how much of the window's width shows then. */
const CLOSEST: ReadonlyMap<PartName, readonly [wide: number, near: number]> = (() => {
  const closest = new Map<PartName, readonly [number, number]>();
  for (const [index, { moments }] of STORY.entries()) {
    const looks = moments.flatMap(({ look }) => (look ? [look] : []));
    const wide = Math.min(...looks.map(([look]) => look[2]));
    const near = Math.min(...looks.map(([, look]) => look[2]));
    for (const { name } of LAYERS[index] ?? []) {
      const [was, before] = closest.get(name) ?? [wide, near];
      closest.set(name, [Math.min(was, wide), Math.min(before, near)]);
    }
  }
  return closest;
})();

// ------------------------------------------------------------------------------------ the projector

/** A chapter being played, or about to be. */
interface Take {
  readonly id: number;
  readonly chapter: number;
  /** Someone asked for it, so it begins without what the chapter before it leaves behind. */
  readonly asked?: boolean;
}
interface Reel {
  readonly on: Take;
  readonly moment: number;
  /** Whether it shows: its pictures are here. */
  readonly come: boolean;
  /** What was seen before it, which stays until then. */
  readonly last: (Take & { readonly moment: number }) | null;
  /** The one after, its pictures fetched and out of sight. */
  readonly next: Take;
}
/** A moment is over, somebody asks for a chapter, or the pictures of the take with this id are here. */
type Act = "tick" | { readonly go: number } | { readonly here: number };

const begin = (on: Take, last: Reel["last"], come: boolean): Reel => ({
  on,
  moment: 0,
  come,
  last,
  next: { id: on.id + 1, chapter: (on.chapter + 1) % STORY.length },
});
const FIRST = begin({ id: 0, chapter: 0 }, null, false);

function step(reel: Reel, act: Act): Reel {
  const { on, moment, come, last, next } = reel;
  const now = { ...on, moment };
  if (act === "tick")
    return moment + 1 < (STORY[on.chapter]?.moments.length ?? 0)
      ? { ...reel, moment: moment + 1 }
      : begin(next, now, true);
  if ("go" in act)
    return begin({ id: next.id + 1, chapter: act.go, asked: true }, come ? now : last, false);
  return act.here === on.id ? { ...reel, come: true } : reel;
}

/** The one before, the one that shows, one that was asked for and is on its way, and the one after. */
type State = "last" | "on" | "comes" | "next";
/** The pictures a chapter begins with: what is there, and what its first moment brings. */
const begins = (state: State) =>
  `[data-state="${state}"] :is([data-from="-1"], [data-from="0"]) img`;
/** All that shows, and what is still seen going. */
const SHOWS = ':is([data-state="last"], [data-state="on"]) :is([data-in], [data-out]) img';

/**
 * Settles once these pictures of the film can be drawn. One that cannot be fetched must not hold up
 * the rest, and a file that shows already is not asked for again: Safari leaves a picture out of what
 * it draws while the same file is being decoded for another place, and the camera may be about to
 * come to it.
 */
function drawable(frame: Element | null, which: string) {
  const all = (which: string) => Array.from(frame?.querySelectorAll<HTMLImageElement>(which) ?? []);
  const shown = new Set(all(SHOWS).map(({ src }) => src));
  return Promise.allSettled(
    all(which)
      .filter(({ src }) => !shown.has(src))
      .map((picture) => picture.decode()),
  );
}

/**
 * How long before a moment its pictures are decoded, in ms. No earlier: what nobody has looked at for
 * a second a browser may have thrown away again.
 */
const AHEAD = 700;

/**
 * Tells when each moment is over while `running`, and the pictures of the next one can be drawn. The
 * time a chapter has had is kept, so a film that was held goes on where it was, and one moment's
 * lateness is not handed on to the next.
 */
function useClock(
  running: boolean,
  frame: RefObject<HTMLElement | null>,
  { on, moment }: Reel,
  tick: () => void,
) {
  const spent = useRef({ id: -1, ms: 0 });
  useEffect(() => {
    if (!running) return;
    const mine = spent.current.id === on.id ? spent.current : { id: on.id, ms: 0 };
    spent.current = mine;
    const began = performance.now() - mine.ms;
    const times = OVER[on.chapter] ?? [];
    const left = () => began + (times[moment] ?? 0) - performance.now();
    let gone = false;
    let timer = setTimeout(() => {
      const next = drawable(
        frame.current,
        moment + 1 < times.length
          ? `[data-state="on"] [data-from="${moment + 1}"] img`
          : begins("next"),
      );
      timer = setTimeout(
        () =>
          next.then(() => {
            if (!gone) tick();
          }),
        left(),
      );
    }, left() - AHEAD);
    return () => {
      gone = true;
      clearTimeout(timer);
      mine.ms = performance.now() - began;
    };
  }, [running, frame, on, moment, tick]);
}

/** The frame's size on the page, and whether it is a phone's. */
interface Size {
  readonly width: number;
  readonly height: number;
}
function useSize(node: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    const box = node.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const sized = new ResizeObserver(() =>
      setSize({ width: box.clientWidth, height: box.clientHeight }),
    );
    sized.observe(box);
    return () => sized.disconnect();
  }, [node]);
  return size;
}

/** The camera never goes so close that the app's words are larger than the page's own. */
const CLOSE = 0.97;
const [, , SIDEBAR] = four(PARTS.side.box);
const within = (at: number, room: number) => Math.max(0, Math.min(at, Math.max(0, room)));

/** What the camera shows of the window in a frame of this size: the story's look, and what is around it. */
function framed([x, y, w]: Look, { width, height }: Size): Look {
  const ratio = width ? height / width : reel.height / reel.width;
  const panes = reel.width - SIDEBAR;
  // Once both panes fit at the closest zoom, leave the whole sidebar in view too.
  if (width / CLOSE > panes) return WHOLE;
  let wide = Math.max(w, width / CLOSE);
  // Between the sidebar and the window's edge a larger frame shows more of the panes, then both of
  // them whole: never a strip of the sidebar, and never all of the chat but its first letters.
  const inside = (x === SIDEBAR || x + w === reel.width) && x >= SIDEBAR && wide <= panes;
  if (inside && wide > w && panes - wide < 100) wide = panes;
  const from = inside ? SIDEBAR : 0;
  return [
    from + within(x - (wide - w) / 2 - from, reel.width - from - wide),
    within(y - ((wide - w) * ratio) / 2, reel.height - wide * ratio),
    wide,
  ];
}

/** Where the pointer stands on something: a little under its middle, so its name can be read. */
const grip = (mark: MarkName): readonly [x: number, y: number] => {
  const [x, y, width, height] = four(MARKS[mark]);
  return [x + width / 2, y + height * 0.62];
};

// ------------------------------------------------------------------------------------- the pictures

type Style = CSSProperties & Record<`--${string}`, string | number>;
const place = ([left, top, width, height]: Box): CSSProperties => ({ left, top, width, height });

function Picture({ name, size }: { name: PartName; size: Size }) {
  const [, , width, height] = four(PARTS[name].box);
  const [wide, near] = CLOSEST.get(name) ?? [reel.width, reel.width];
  const seen = Math.max(size.height > size.width ? near : wide, size.width / CLOSE);
  return (
    <img
      src={file(name, 2)}
      srcSet={files(name)}
      // A browser takes the smaller of two files until it lacks more than a fifth of the dots.
      sizes={`${Math.ceil((size.width / seen) * width * 1.23)}px`}
      width={width}
      height={height}
      alt=""
      decoding="sync"
      draggable={false}
    />
  );
}

/** How the time of a line is spread over its letters: never quite evenly, as nobody types so. */
function rhythm(count: number): readonly number[] {
  const waits = Array.from({ length: count }, (_, index) => 1 + 0.5 * Math.sin(index * 12.9898));
  const all = waits.reduce((sum, wait) => sum + wait, 0);
  let sum = 0;
  return waits.map((wait) => {
    sum += wait;
    return (sum / all) * 0.94;
  });
}
/** When each line of a test run is printed, of all the time it has: it starts, works, and sums up. */
const PRINTED = [0.02, 0.05, 0.08, 0.4, 0.46, 0.64, 0.68, 0.86, 0.9];

/**
 * Words being typed, or lines being printed: the picture of them all, uncovered one after another,
 * with the caret going along.
 */
function Written({
  layer,
  on,
  caret,
  running,
  ms,
  size,
}: {
  layer: Layer;
  on: boolean;
  caret: boolean;
  running: boolean;
  ms: number;
  size: Size;
}) {
  const words = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLElement>(null);
  const plays = useRef<readonly Animation[]>([]);
  const [, , width, height] = four(PARTS[layer.name].box);
  const typed = layer.coming === "type";
  const ends = ENDS[layer.name as LineName];
  // Covered before it is drawn, or all of it would be there for a frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: It is written once, in the time it had then.
  useLayoutEffect(() => {
    if (!on || !words.current) return;
    const times = typed ? rhythm(ends.length) : PRINTED;
    const held = "steps(1, end)";
    const uncovered = (end: number) =>
      typed ? `inset(0 ${width - end}px 0 0)` : `inset(0 0 ${height - end}px 0)`;
    const frames = (value: (end: number) => Keyframe) => [
      { ...value(0), offset: 0, easing: held },
      ...ends.map((end, index) => ({ ...value(end), offset: times[index], easing: held })),
      { ...value(ends.at(-1) ?? 0), offset: 1 },
    ];
    const timing: KeyframeAnimationOptions = { duration: ms, fill: "both" };
    plays.current = [
      words.current.animate(
        frames((end) => ({ clipPath: uncovered(end) })),
        timing,
      ),
      ...(bar.current
        ? [
            bar.current.animate(
              frames((end) => ({ translate: `${end}px 0` })),
              timing,
            ),
          ]
        : []),
    ];
    return () => {
      for (const play of plays.current) play.cancel();
      plays.current = [];
    };
  }, [on]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: What has only just begun may have to wait at once.
  useEffect(() => {
    for (const play of plays.current)
      if (running && play.playState === "paused") play.play();
      else if (!running && play.playState === "running") play.pause();
  }, [running, on]);
  return (
    <>
      <span ref={words} data-words={on ? "" : undefined}>
        <Picture name={layer.name} size={size} />
      </span>
      {typed ? (
        <i ref={bar} data-on={caret ? "" : undefined} data-waits={on ? undefined : ""} />
      ) : null}
    </>
  );
}

/** One picture where it was taken in the window, with how it comes and whether it is there. */
function LayerPart({
  layer,
  chapter,
  moment,
  running,
  size,
}: {
  layer: Layer;
  chapter: number;
  moment: number;
  running: boolean;
  size: Size;
}) {
  const { name, coming, from, until, closes } = layer;
  const { box, radius, shadow } = PARTS[name];
  const [left, top, width, height] = four(box);
  const here = moment >= from && moment < until;
  const written = coming === "type" || coming === "print";
  const style: Style = {
    left,
    top,
    width,
    "--h": `${height}px`,
    borderRadius: radius,
    boxShadow: shadow || undefined,
  };
  const { hand } = sceneAt(chapter, from);
  if (coming === "turn" && hand) {
    const [x, y] = grip(hand);
    style["--turn"] = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
  }
  return (
    <span
      className="film-part"
      data-coming={coming}
      data-from={from}
      data-in={here ? "" : undefined}
      data-out={closes && moment >= until ? "" : undefined}
      style={style}
    >
      {written ? (
        <Written
          layer={layer}
          on={here}
          caret={sceneAt(chapter, moment).caret === name}
          running={running}
          ms={STORY[chapter]?.moments[from]?.ms ?? 1000}
          size={size}
        />
      ) : (
        <Picture name={name} size={size} />
      )}
    </span>
  );
}

/** A chapter's pictures over one another. */
const Pictures = memo(function Pictures({
  take,
  moment,
  state,
  running,
  size,
}: {
  take: Take;
  moment: number;
  state: State;
  running: boolean;
  size: Size;
}) {
  const layers = LAYERS[take.chapter] ?? [];
  // One shade lies under every page over the window, however many of them there are.
  const under = layers.findIndex(({ name }) => PARTS[name].over);
  const page = layers.findLast(
    ({ name, from, until }) => PARTS[name].over && moment >= from && moment < until,
  );
  const drawn = (list: readonly Layer[]) =>
    list.map((layer) => (
      <LayerPart
        key={layer.key}
        layer={layer}
        chapter={take.chapter}
        moment={moment}
        running={running}
        size={size}
      />
    ));
  return (
    <div className="film-take" data-state={state}>
      {drawn(under < 0 ? layers : layers.slice(0, under))}
      {under < 0 ? null : (
        <>
          <span
            className="film-shade"
            style={{ backgroundColor: page ? PARTS[page.name].over : undefined }}
          />
          {drawn(layers.slice(under))}
        </>
      )}
    </div>
  );
});

// -------------------------------------------------------------------------------------- the page

/** The corners of what the pointer rests on, in points, where it is not a pill. */
const ROUND: Partial<Record<MarkName, number>> = {
  cadence: 8,
  dashboard: 10,
  row: 12,
  version: 6,
};
/** What shows by itself that the pointer is on it. */
const PLAIN: readonly MarkName[] = [
  "heading",
  "lead",
  "download",
  "seventh",
  "value",
  "waiting",
  "command",
];

export function Film() {
  const frame = useRef<HTMLDivElement>(null);
  const hand = useRef<HTMLSpanElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const near = useInView(frame, { rootMargin: "70% 0px" });
  const well = useWellInView(frame, 0.55);
  const visible = usePageVisible();
  const size = useSize(frame);
  const [now, act] = useReducer(step, FIRST);
  const [awake, setAwake] = useState(false);
  const [begun, setBegun] = useState(false);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (near && !reduced) setAwake(true);
  }, [near, reduced]);
  const plays = awake && !reduced && size.width > 0;
  const { on, moment, last, next } = now;
  /** Whether the chapter that is on shows, or still the one before it. */
  const come = plays && now.come;
  const running = come && well && visible && !held;
  const tick = useCallback(() => act("tick"), []);
  useClock(running, frame, now, tick);
  // A chapter that follows by itself has its pictures by then. One that is asked for waits for them.
  useEffect(() => {
    if (plays && !come) drawable(frame.current, begins("comes")).then(() => act({ here: on.id }));
  }, [plays, come, on.id]);
  // The printed picture goes once the film stands over it.
  useEffect(() => {
    if (come) setBegun(true);
  }, [come]);

  const shown = come || !last ? { ...on, moment } : last;
  const scene = sceneAt(shown.chapter, shown.moment);
  const beat = STORY[shown.chapter]?.moments[shown.moment];
  const tall = size.height > size.width;
  const [x, y, wide] = framed(scene.look[tall ? 1 : 0], size);
  const sent = scene.hand && scene.sent >= 0 ? scene.hand : null;
  const point = scene.hand ? grip(scene.hand) : null;
  // Once the camera has left the pointer behind it goes, so that no half of it stays at the edge.
  const seen =
    sent &&
    point &&
    within(point[0] - x, wide) === point[0] - x &&
    within(point[1] - y, (wide * size.height) / size.width) === point[1] - y;

  // The ghost on the frame keeps an eye on the pointer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each time the pointer is sent off.
  useEffect(() => {
    if (running && sent && hand.current) watch(hand.current, scene.reach / 1000 + 0.8);
  }, [shown.id, scene.sent, running]);
  useEffect(() => {
    if (come && beat?.cheer) cheer();
  }, [come, beat]);
  // Whoever is on the chapters by keyboard goes along to the one that begins.
  // biome-ignore lint/correctness/useExhaustiveDependencies: When another chapter begins.
  useEffect(() => {
    const at = document.activeElement;
    if (!(at instanceof HTMLInputElement) || !names.current?.contains(at) || at.checked) return;
    names.current.querySelector<HTMLInputElement>("input:checked")?.focus({ preventScroll: true });
  }, [on.id]);

  const go = (chapter: number) => {
    act({ go: chapter });
    setHeld(false);
  };
  const takes = [
    ...(last && !come ? [{ take: last, moment: last.moment, state: "last" as const }] : []),
    come
      ? { take: on, moment, state: "on" as const }
      : { take: on, moment: on.asked ? 0 : -1, state: "comes" as const },
    { take: next, moment: -1, state: "next" as const },
  ];

  return (
    <div className="film">
      <div className="film-stage">
        <Perch className="film-perch" />
        <div
          className="film-frame"
          ref={frame}
          data-chapter={STORY[on.chapter]?.name}
          data-moment={plays ? moment : undefined}
          data-plays={come ? "" : undefined}
          data-held={come && !running ? "" : undefined}
        >
          {plays && begun
            ? null
            : STORY.map(({ name, alt }) => <Still key={name} name={name} alt={alt} />)}
          {plays ? (
            <>
              <p className="sr-only">{STORY[on.chapter]?.alt}</p>
              <div
                className="film-fit"
                style={{ "--k": size.width / reel.width } as CSSProperties}
                aria-hidden="true"
              >
                <div
                  className="film-world"
                  style={
                    {
                      "--w": wide,
                      "--glide": `${scene.glide}ms`,
                      transform: `scale(${(reel.width / wide).toFixed(5)}) translate(${-x.toFixed(2)}px, ${-y.toFixed(2)}px)`,
                    } as CSSProperties
                  }
                >
                  {takes.map(({ take, moment, state }) => (
                    <Pictures
                      key={take.id}
                      take={take}
                      moment={moment}
                      state={state}
                      running={state === "on" ? running : true}
                      size={size}
                    />
                  ))}
                  {come && beat?.lit ? (
                    <span
                      className="film-glint"
                      key={`lit ${on.id} ${moment}`}
                      style={{
                        ...place(four(MARKS[beat.lit])),
                        borderRadius: ROUND[beat.lit],
                      }}
                    />
                  ) : null}
                  {scene.outline ? (
                    <Outline mark={scene.outline[0]} words={scene.outline[1]} />
                  ) : null}
                  {sent && !scene.pressed && !PLAIN.includes(sent) ? (
                    <span
                      className="film-hit"
                      key={`hit ${shown.id} ${scene.sent}`}
                      data-down={scene.down ? "" : undefined}
                      style={
                        {
                          ...place(four(MARKS[sent])),
                          borderRadius: ROUND[sent] ?? 999,
                          "--reach": `${scene.reach}ms`,
                        } as CSSProperties
                      }
                    />
                  ) : null}
                  <span
                    className="film-hand"
                    data-on={seen ? "" : undefined}
                    data-down={scene.down ? "" : undefined}
                    style={
                      {
                        "--reach": `${scene.reach}ms`,
                        translate: point ? `${point[0].toFixed(1)}px 0` : undefined,
                      } as CSSProperties
                    }
                  >
                    <span
                      style={{ translate: point ? `0 ${point[1].toFixed(1)}px` : undefined }}
                      ref={hand}
                    >
                      <svg viewBox="0 0 22 24" aria-hidden="true" focusable="false">
                        <path d="M3.2 2.4 18.6 13.3l-7 1.3-3.7 6.1Z" />
                      </svg>
                    </span>
                  </span>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
      <div className="film-foot">
        <div
          className="film-names"
          role="radiogroup"
          aria-label="Explore the workspace"
          ref={names}
        >
          {STORY.map(({ name, label, icon }, index) => (
            <label key={name}>
              <input
                className="sr-only"
                type="radio"
                name="workspace"
                value={name}
                checked={index === on.chapter}
                aria-describedby={`about-${name}`}
                onChange={() => go(index)}
                // Pressed once more, the one that is on starts again.
                onClick={() => {
                  if (index === on.chapter) go(index);
                }}
              />
              <span className="film-line" aria-hidden="true">
                {plays && index === on.chapter ? (
                  <i
                    key={on.id}
                    data-hold={running ? undefined : ""}
                    style={{ animationDuration: `${OVER[index]?.at(-1) ?? 0}ms` }}
                  />
                ) : null}
              </span>
              <span className="film-name">
                <Glyph name={icon} />
                {label}
                <span className="film-position" aria-hidden="true">
                  {index + 1} / {STORY.length}
                </span>
              </span>
            </label>
          ))}
        </div>
        {plays ? (
          <button
            type="button"
            className="film-hold"
            aria-label={held ? "Play the film" : "Pause the film"}
            onClick={() => setHeld(!held)}
          >
            <Glyph name={held ? "play" : "pause"} />
          </button>
        ) : null}
        <div className="film-notes">
          {STORY.map(({ name, title, copy }) => (
            <p className="film-note" key={name} id={`about-${name}`}>
              <strong>{title}</strong> {copy}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

/** What Annotate draws round the part of a page the pointer is on, as it does in the app. */
function Outline({ mark, words }: { mark: MarkName; words: string }) {
  const at = four(MARKS[mark]);
  return (
    <span className="film-outline" style={place(at)}>
      <b>{words}</b>
    </span>
  );
}

/** The picture a chapter ends on: the app's window, and on a phone one that stands upright. */
function Still({ name, alt }: { name: string; alt: string }) {
  const part = `still-${name}` as PartName;
  return (
    <picture>
      <source
        media="(max-width: 743px) and (max-aspect-ratio: 4/3)"
        srcSet={`/product/film/tall-${name}.webp`}
        width={TALL[name]?.[0]}
        height={TALL[name]?.[1]}
      />
      <img
        className="film-still"
        data-still={name}
        src={file(part, 2)}
        srcSet={files(part)}
        sizes="min(100vw, 1440px)"
        width={reel.width}
        height={reel.height}
        alt={alt}
        loading="lazy"
        decoding="async"
      />
    </picture>
  );
}
