import {
  type CSSProperties,
  memo,
  type RefObject,
  useCallback,
  useEffect,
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
}

function layersOf({ base, moments }: Chapter): readonly Layer[] {
  const layers: Layer[] = base.map((name) => ({
    key: name,
    name,
    coming: "fade",
    from: -1,
    until: Number.POSITIVE_INFINITY,
  }));
  for (const [at, { show = [], hide = [] }] of moments.entries()) {
    for (const [index, layer] of layers.entries())
      if (hide.includes(layer.name) && layer.until > at) layers[index] = { ...layer, until: at };
    for (const shown of show) {
      const [name, coming] =
        typeof shown === "string" ? ([shown, COMING[shown] ?? "fade"] as const) : shown;
      layers.push({
        key: `${name} ${at}`,
        name,
        coming,
        from: at,
        until: Number.POSITIVE_INFINITY,
      });
    }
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
  readonly hand: MarkName | null;
  /** The moment the pointer was sent off, and how long it has for the way. */
  readonly sent: number;
  readonly reach: number;
  readonly pressed: boolean;
  readonly down: boolean;
  readonly outline: readonly [MarkName, string] | null;
  readonly caret: LineName | null;
}

function sceneAt(chapter: number, moment: number): Scene {
  let scene: Scene = {
    look: [WHOLE, WHOLE],
    glide: GLIDE,
    hand: null,
    sent: 0,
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
}
interface Reel {
  readonly on: Take;
  readonly moment: number;
  /** The one before, until this one has come in over it. */
  readonly last: (Take & { readonly moment: number }) | null;
  /** The one after, its pictures fetched and out of sight. */
  readonly next: Take;
}
type Act = "tick" | "settled" | { readonly go: number };

const FIRST: Reel = {
  on: { id: 0, chapter: 0 },
  moment: 0,
  last: null,
  next: { id: 1, chapter: 1 },
};

function begin({ on, moment, next }: Reel, chapter: number): Reel {
  const take = chapter === next.chapter ? next : { id: next.id + 1, chapter };
  return {
    on: take,
    moment: 0,
    last: { ...on, moment },
    next: { id: take.id + 1, chapter: (chapter + 1) % STORY.length },
  };
}

function step(now: Reel, act: Act): Reel {
  if (act === "settled") return now.last ? { ...now, last: null } : now;
  if (act !== "tick") return begin(now, act.go);
  const count = STORY[now.on.chapter]?.moments.length ?? 0;
  if (now.moment + 1 < count) return { ...now, moment: now.moment + 1 };
  return begin(now, (now.on.chapter + 1) % STORY.length);
}

/**
 * Tells when each moment is over while `running`. The time a chapter has had is kept, so a film that
 * was held goes on where it was, and one moment's lateness is not handed on to the next.
 */
function useClock(running: boolean, { on, moment }: Reel, tick: () => void) {
  const spent = useRef({ id: -1, ms: 0 });
  useEffect(() => {
    if (!running) return;
    const mine = spent.current.id === on.id ? spent.current : { id: on.id, ms: 0 };
    spent.current = mine;
    const began = performance.now() - mine.ms;
    const over = OVER[on.chapter]?.[moment] ?? 0;
    const timer = setTimeout(tick, began + over - performance.now());
    return () => {
      clearTimeout(timer);
      mine.ms = performance.now() - began;
    };
  }, [running, on, moment, tick]);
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

/** The app is never drawn at more than this many times its size: its pictures end there. */
const CLOSE = 1.5;
const within = (at: number, room: number) => Math.max(0, Math.min(at, Math.max(0, room)));

/** What the camera shows of the window in a frame of this size, its middle where the story says. */
function framed([x, y, w]: Look, { width, height }: Size): Look {
  const wide = Math.max(w, Math.min(reel.width, width / CLOSE));
  const ratio = width ? height / width : reel.height / reel.width;
  return [
    within(x - (wide - w) / 2, reel.width - wide),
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

const place = ([left, top, width, height]: Box): CSSProperties => ({ left, top, width, height });

function Picture({ name, size }: { name: PartName; size: Size }) {
  const [, , width, height] = four(PARTS[name].box);
  const [wide, near] = CLOSEST.get(name) ?? [reel.width, reel.width];
  const seen = Math.max(size.height > size.width ? near : wide, size.width / CLOSE);
  return (
    <img
      src={file(name, 2)}
      srcSet={files(name)}
      // A browser takes the smaller of two files a little too soon for sharp letters.
      sizes={`${Math.ceil((size.width / seen) * width * 1.1)}px`}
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: It is written once, in the time it had then.
  useEffect(() => {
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
  const { name, coming, from, until } = layer;
  const { box, radius, shadow, over } = PARTS[name];
  const here = moment >= from && moment < until;
  const written = coming === "type" || coming === "print";
  const { caret, hand } = sceneAt(chapter, moment);
  const style: CSSProperties & Record<`--${string}`, string | number> = {
    ...place(four(box)),
    borderRadius: radius,
    boxShadow: shadow || undefined,
  };
  if (coming === "turn" && hand) {
    const [x, y] = grip(hand);
    style["--turn"] = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
  }
  return (
    <span
      className="film-part"
      data-coming={coming}
      data-base={from < 0 ? "" : undefined}
      data-in={here ? "" : undefined}
      data-gone={moment >= until ? "" : undefined}
      data-over={over ? "" : undefined}
      style={style}
    >
      {written ? (
        <Written
          layer={layer}
          on={here}
          caret={caret === name}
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

/** A chapter's pictures over one another. It says when those it begins with can be shown. */
const Pictures = memo(function Pictures({
  take,
  moment,
  state,
  running,
  size,
  onReady,
}: {
  take: Take;
  moment: number;
  state: "last" | "on" | "next";
  running: boolean;
  size: Size;
  onReady: (id: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const layers = LAYERS[take.chapter] ?? [];
  // The one shade under every page over the window, however many of them there are.
  const under = layers.findIndex(({ name }) => PARTS[name].over);
  const shade = layers[under];
  const dim = layers.some(
    ({ name, from, until }) => PARTS[name].over && moment >= from && moment < until,
  );
  useEffect(() => {
    let gone = false;
    const first = Array.from(
      box.current?.querySelectorAll<HTMLImageElement>("[data-base] img") ?? [],
    );
    // One that cannot be fetched must not hold up the rest.
    Promise.allSettled(first.map((image) => image.decode())).then(() => {
      if (!gone) onReady(take.id);
    });
    return () => {
      gone = true;
    };
  }, [take.id, onReady]);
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
    <div
      className="film-take"
      data-state={state}
      data-first={take.id === FIRST.on.id ? "" : undefined}
      data-turned={
        layers.some(({ coming, from }) => coming === "turn" && moment >= from) ? "" : undefined
      }
      ref={box}
    >
      {drawn(shade ? layers.slice(0, under) : layers)}
      {shade ? (
        <>
          <span
            className="film-shade"
            data-in={dim ? "" : undefined}
            style={{ backgroundColor: PARTS[shade.name].over }}
          />
          {drawn(layers.slice(under))}
        </>
      ) : null}
    </div>
  );
});

// -------------------------------------------------------------------------------------- the page

/** The corners of what the pointer rests on, in points, where it is not a pill. */
const ROUND: Partial<Record<MarkName, number>> = {
  cadence: 8,
  dashboard: 10,
  light: 16,
  dark: 16,
  row: 12,
  version: 6,
};
/** What shows by itself that the pointer is on it. */
const PLAIN: readonly MarkName[] = ["heading", "lead", "download", "seventh", "value"];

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
  const [ready, setReady] = useState<readonly number[]>([]);

  useEffect(() => {
    if (near && !reduced) setAwake(true);
  }, [near, reduced]);
  const plays = awake && !reduced && size.width > 0;
  const { on, moment, last, next } = now;
  /** The chapter that shows: the one before, until the pictures of this one are here. */
  const come = plays && ready.includes(on.id);
  const running = come && well && visible && !held;
  const tick = useCallback(() => act("tick"), []);
  useClock(running, now, tick);
  const onReady = useCallback((id: number) => setReady((all) => [...all.slice(-3), id]), []);
  // What it comes in over goes once it has: the chapter before, or the printed picture.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Once for every chapter that comes.
  useEffect(() => {
    if (!come) return;
    const timer = setTimeout(() => {
      act("settled");
      setBegun(true);
    }, 420);
    return () => clearTimeout(timer);
  }, [come, on.id]);

  const shown = come || !last ? { ...on, moment } : last;
  const scene = sceneAt(shown.chapter, shown.moment);
  const beat = STORY[shown.chapter]?.moments[shown.moment];
  const tall = size.height > size.width;
  const [x, y, wide] = framed(scene.look[tall ? 1 : 0], size);
  const point = scene.hand ? grip(scene.hand) : null;
  // Once the camera has left the pointer behind it goes, so that no half of it stays at the edge.
  const seen =
    point &&
    within(point[0] - x, wide) === point[0] - x &&
    within(point[1] - y, (wide * size.height) / size.width) === point[1] - y;

  // The ghost on the frame keeps an eye on the pointer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each time the pointer is sent off.
  useEffect(() => {
    if (running && hand.current) watch(hand.current, scene.reach / 1000 + 0.8);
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
    ...(last ? [{ take: last, moment: last.moment, state: "last" as const }] : []),
    { take: on, moment, state: come ? ("on" as const) : ("next" as const) },
    { take: next, moment: 0, state: "next" as const },
  ];

  return (
    <div className="film" data-ground="">
      <div className="film-stage">
        <Perch className="film-perch" />
        <div
          className="film-frame"
          ref={frame}
          data-look="dark"
          data-chapter={STORY[on.chapter]?.name}
          data-moment={plays ? moment : undefined}
          data-plays={come ? "" : undefined}
          data-held={come && !running ? "" : undefined}
        >
          {plays && begun
            ? null
            : STORY.map(({ name, alt, near: crop }) => (
                <Still key={name} name={`still-${name}` as PartName} alt={alt} crop={crop} />
              ))}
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
                      onReady={onReady}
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
                  {scene.hand && !scene.pressed && !PLAIN.includes(scene.hand) ? (
                    <span
                      className="film-hit"
                      key={`hit ${shown.id} ${scene.sent}`}
                      data-down={scene.down ? "" : undefined}
                      data-light={scene.hand === "dark" ? "" : undefined}
                      style={
                        {
                          ...place(four(MARKS[scene.hand])),
                          borderRadius: ROUND[scene.hand] ?? 999,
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
          {STORY.map(({ name, label }, index) => (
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
              <span className="film-name">{label}</span>
            </label>
          ))}
        </div>
        <div className="film-say">
          <div className="film-notes">
            {STORY.map(({ name, title, copy }) => (
              <p className="film-note" key={name} id={`about-${name}`}>
                <strong>{title}</strong> {copy}
              </p>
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

/** The picture a chapter ends on: the whole window, and on a phone the part of it that matters. */
function Still({ name, alt, crop: [x, y, width] }: { name: PartName; alt: string; crop: Look }) {
  return (
    <img
      className="film-still"
      data-still={name.slice("still-".length)}
      src={file(name, 2)}
      srcSet={files(name)}
      sizes={`(max-width: 767px) ${Math.ceil((reel.width / width) * 100)}vw, min(96vw, 1600px)`}
      width={reel.width}
      height={reel.height}
      alt={alt}
      loading="lazy"
      decoding="async"
      style={{ "--x": x, "--y": y, "--w": width } as CSSProperties}
    />
  );
}
