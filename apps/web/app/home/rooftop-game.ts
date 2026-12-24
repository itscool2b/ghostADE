/**
 * Rooftop, the small game on the page (RooftopDemo.tsx): a ghost runs over the roofs of a town at
 * night, jumps the gaps, lands on the demons and takes the coins. It moves in equal steps, so the
 * same jumps at the same steps are the same run again. Everything is painted in whole pixels, and
 * nothing is loaded for it.
 */
export type Paint = (x: number, y: number, w: number, h: number, color: string) => void;
const ink = "#07080c";
const stone = "#2b3242";
const paper = "#e9eff9";
const gold = "#ffcf7d";

/** How tall the picture is, in its own pixels. It is as wide as its box. */
export const TALL = 128;

export function skyline(paint: Paint, width: number, height: number) {
  let seed = 85;
  function random(n: number) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  }
  paint(0, 0, width, height, ink);
  const levels = [
    "#0b0e18",
    "#0e1322",
    "#12192c",
    "#172138",
    "#1d2a46",
    "#263556",
    "#314368",
    "#3e537c",
  ];
  for (const [i, color] of levels.entries()) paint(0, i * 14, width, 14, color);
  for (let i = 0; i < 85; i++) {
    const x = random(240),
      y = random(72);
    paint(x, y, 1, 1, i % 4 === 0 ? paper : "#6f7f9e");
    if (i % 13 === 0) {
      paint(x - 1, y, 3, 1, paper);
      paint(x, y - 1, 1, 3, paper);
    }
  }
  const moon = Math.min(191, width - 44);
  for (let row = -20; row <= 20; row++) {
    const half = Math.floor(Math.sqrt(20 ** 2 - row ** 2));
    paint(moon - half, 34 + row, 2 * half + 1, 1, paper);
  }
  for (const [x, y, w] of [
    [-9, -8, 5],
    [5, -3, 7],
    [-5, 6, 6],
    [8, 10, 3],
  ] as const) {
    paint(moon + x, 34 + y, w, 2, "#cfdaee");
    paint(moon + x + 1, 33 + y, w - 2, 4, "#cfdaee");
  }
  for (let i = 0; i < 18; i++) {
    const x = random(225),
      y = 20 + random(54);
    if (x < 133 && y < 52) continue;
    paint(x, y, 14 + random(19), 1, "#45587f");
    paint(x + 7, y - 1, 12, 1, "#45587f");
  }
  // Distant spires, lit windows and television aerials.
  for (let layer = 0; layer < 3; layer++) {
    const color = ["#2c3a5c", "#1b2540", "#111829"][layer] ?? ink;
    for (let x = -3; x < width; ) {
      const w = 9 + random(21),
        y = 63 + layer * 20 + random(31);
      paint(x, y, w, height - y, color);
      paint(x + 2, y - 3, w - 6, 3, color);
      if (random(3) === 1) {
        paint(x + 4, y - 15, 1, 13, color);
        paint(x + 1, y - 13, 7, 1, color);
        paint(x + 2, y - 9, 5, 1, color);
      } else {
        paint(x + 4, y - 7, 4, 6, color);
      }
      for (let iy = y + 3; iy < height; iy += 5) {
        for (let ix = x + 2; ix < x + w - 2; ix += 4) {
          if (random(5) === 0) paint(ix, iy, 2, 2, random(4) ? "#6d82ab" : gold);
        }
      }
      x += w + 1;
    }
  }
}

export function roof(paint: Paint, x: number, y: number, width: number) {
  paint(x, y, width, 2, "#dbe6f7");
  paint(x, y + 2, width, 2, "#7d90b4");
  paint(x + 2, y + 4, width - 4, 88, ink);
  for (let row = 0; row < 6; row++) {
    for (let i = 3 + (row % 2) * 5; i < width - 5; i += 10) {
      paint(
        x + i,
        y + 5 + row * 5,
        Math.min(width - i - 3, 9),
        4,
        (i + row) % 3 ? "#1a2030" : stone,
      );
    }
  }
  for (let i = 7; i < width - 12; i += 18) {
    paint(x + i, y + 21, 10, 19, ink);
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 2; c++) {
        paint(x + i + 1 + c * 4, y + 22 + r * 4, 3, 3, (i + c + r) % 4 ? "#39435a" : "#c99b55");
      }
  }
}
export function coin(paint: Paint, x: number, y: number) {
  paint(x - 2, y - 4, 5, 9, ink);
  paint(x - 3, y - 3, 7, 7, ink);
  paint(x - 1, y - 3, 3, 7, gold);
  paint(x - 2, y - 2, 5, 5, gold);
  paint(x - 1, y - 2, 2, 4, paper);
  paint(x + 1, y, 1, 3, "#c08a3e");
}
export function flag(paint: Paint, x: number, y: number) {
  paint(x - 1, y - 31, 2, 31, paper);
  for (let i = 0; i < 10; i++) paint(x + 1, y - 30 + i, 14 - Math.min(i, 9 - i), 1, gold);
  paint(x - 2, y - 32, 4, 3, gold);
}

/** The ghost, leaning into its run, and its hem in two drawings. */
const body = [
  "      #####  ",
  "     #bbbbb# ",
  "    #bbbbbbb#",
  "   #bbbb#b#b#",
  "   #bbbb#b#b#",
  "   #bbbbbbbb#",
  "  #bbbbbbbbb#",
  "  #bbbbbbbb# ",
  " #bbbbbbbbb# ",
];
const hems = [
  ["#bbb#bbb#bb# ", "#bb# #b# #b# ", " ##   #   #  "],
  ["#bbbb#bb#bb# ", " #bb# #b# #  ", "  ##   #     "],
];
const horns = [
  "#           #",
  "#w#       #w#",
  "#sa#######as#",
  " #drrrrrrrd# ",
  " #rrddrddrr# ",
  " #d#######d# ",
  " #d#wa#aw#d# ",
  "#rd#######dr#",
  "#dd#w###w#dd#",
  " ##ddddddd## ",
  "   #######   ",
];
const colors: Record<string, string> = {
  "#": ink,
  b: "#8cc3ff",
  w: paper,
  s: "#a4aec2",
  a: gold,
  d: "#8d2f3a",
  r: "#d15a56",
};
function drawSprite(
  paint: Paint,
  rows: string[],
  x: number,
  y: number,
  scale: number,
  origin: number,
) {
  rows.forEach((line, row) => {
    for (const [col, pixel] of [...line].entries()) {
      const color = colors[pixel];
      if (color)
        paint(x + (col - origin) * scale, y + (row - rows.length) * scale, scale, scale, color);
    }
  });
}
export function demon(paint: Paint, x: number, y: number, scale: number, stride: boolean) {
  drawSprite(paint, [...horns, stride ? "  ###   ###  " : "   ### ###   "], x, y, scale, 6);
}
export function ghost(paint: Paint, x: number, y: number, step: boolean) {
  drawSprite(paint, [...body, ...(hems[step ? 1 : 0] ?? [])], x, y, 1, 7);
}

// Horizontal position, height of the landing and roof width, in game pixels.
const course = [
  [0, 98, 116],
  [134, 89, 57],
  [212, 75, 61],
  [297, 93, 60],
  [378, 83, 68],
  [470, 72, 66],
  [561, 87, 82],
] as const;
const pickups = course
  .slice(0, -1)
  .map(([start, top, width]) => ({ x: start + width + 10, y: top - 30 }));
const demons = [course[1], course[3], course[5]].map(([start, top]) => ({ x: start + 7, y: top }));
const finish = 614;
/** Steps in a second of it. */
const RATE = 120;

/** One run: where the ghost is and what has happened. It knows no picture, so a test can play it. */
export interface Run {
  /** Steps taken. */
  at: number;
  x: number;
  y: number;
  vy: number;
  grounded: boolean;
  end: "hit" | "missed" | "finished" | null;
  readonly coins: Set<number>;
  readonly beaten: Set<number>;
  /** The steps at which it jumped: all it takes to run it again. */
  readonly jumps: number[];
}
export const newRun = (): Run => ({
  at: 0,
  x: 27,
  y: 98,
  vy: 0,
  grounded: true,
  end: null,
  coins: new Set(),
  beaten: new Set(),
  jumps: [],
});

export function leap(run: Run) {
  if (!run.grounded || run.end) return;
  run.vy = -112;
  run.grounded = false;
  run.jumps.push(run.at);
}

/** One step on. */
export function advance(run: Run) {
  const before = run.y;
  run.at += 1;
  run.x += 58 / RATE;
  run.vy += 252 / RATE;
  run.y += run.vy / RATE;
  run.grounded = false;
  for (const [start, top, width] of course) {
    if (run.x + 3 >= start && run.x - 3 <= start + width && before <= top && run.y >= top) {
      run.grounded = true;
      run.y = top;
      run.vy = 0;
      break;
    }
  }
  for (const enemy of demons) {
    if (run.beaten.has(enemy.x) || Math.abs(run.x - enemy.x) >= 8) continue;
    // The tips of the horns and the trailing hem are outside the hit boxes.
    const crown = enemy.y - 10;
    if (run.y < crown || run.y - 13 >= enemy.y) continue;
    if (run.vy > 0 && before <= crown + 1) {
      run.beaten.add(enemy.x);
      run.grounded = false;
      run.y = crown;
      run.vy = -48;
    } else {
      run.end = "hit";
      return;
    }
  }
  for (const item of pickups)
    if (Math.abs(run.x - item.x) < 7 && Math.abs(run.y - 8 - item.y) < 11) run.coins.add(item.x);
  if (run.y > TALL + 16) run.end = "missed";
  else if (run.x >= finish && run.grounded) run.end = "finished";
}

export type RunState = "ready" | "running" | "paused" | "replaying" | "hit" | "missed" | "finished";

/** Paints a moment of a run. `width` is the picture's, in its own pixels. */
export function paintRun(paint: Paint, run: Run, width: number) {
  const scroll = Math.max(0, Math.min(finish - width + 47, Math.round(run.x) - 52));
  for (const [start, top, wide] of course) {
    if (start + wide >= scroll && start <= scroll + width) roof(paint, start - scroll, top, wide);
  }
  for (const item of pickups)
    if (!run.coins.has(item.x)) coin(paint, item.x - scroll, item.y + (run.at % 80 < 40 ? 0 : 1));
  for (const enemy of demons) {
    const at = enemy.x - scroll;
    if (!run.beaten.has(enemy.x) && at > -7 && at < width + 7)
      demon(paint, at, enemy.y, 1, run.at % 50 < 25);
  }
  flag(paint, finish - scroll, 87);
  ghost(paint, Math.round(run.x) - scroll, Math.round(run.y), !run.grounded || run.at % 24 < 12);
}

/**
 * The game on a canvas. `update` hears of each change of state, and `tape` of the run on every
 * frame, with whether it is being played or played back. It holds while it is off screen or the tab
 * is hidden: the player's own run is paused, and one that plays itself goes on when it is seen again.
 */
export function runRooftop(
  canvas: HTMLCanvasElement,
  update: (state: RunState, coins: number) => void,
  tape: (run: Run, live: boolean) => void,
) {
  const ctx = canvas.getContext("2d");
  const sky = document.createElement("canvas");
  const background = sky.getContext("2d");
  if (!ctx || !background) throw Error("Canvas unavailable");
  const painter =
    (surface: CanvasRenderingContext2D): Paint =>
    (x, y, w, h, color) => {
      surface.fillStyle = color;
      surface.fillRect(x, y, w, h);
    };
  const paint = painter(ctx);
  let state: RunState = "ready";
  let run = newRun();
  /** The jumps still to come of a run that is played again, and whether it starts over at its end. */
  let script: readonly number[] = [];
  let loops = false;
  let coins = 0;
  let last = 0;
  let owed = 0;
  let rested = 0;
  /** When the player's run ended: a jump pressed a moment too late does not start the next one. */
  let ended = 0;
  let frame = 0;
  let onScreen = true;

  function set(next: RunState) {
    state = next;
    coins = run.coins.size;
    update(next, coins);
  }
  function draw() {
    ctx?.drawImage(sky, 0, 0);
    paintRun(paint, run, canvas.width);
    tape(run, state !== "replaying");
  }
  function tick(now: number) {
    frame = 0;
    const passed = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (run.end) {
      // It stands at its end for a moment, then goes again.
      rested += passed;
      if (loops && rested > 1.8) again(script, true);
      else if (loops) queue();
      return;
    }
    for (owed += passed * RATE; owed >= 1 && !run.end; owed -= 1) {
      if (state === "replaying" && script.includes(run.at)) leap(run);
      advance(run);
    }
    draw();
    if (run.end) {
      rested = 0;
      ended = now;
      set(loops ? "replaying" : run.end);
      if (loops) queue();
      return;
    }
    if (run.coins.size !== coins) set(state);
    queue();
  }
  function queue() {
    if (!frame && onScreen && !document.hidden && (state === "running" || state === "replaying"))
      frame = requestAnimationFrame(tick);
  }
  function go(next: "running" | "replaying") {
    last = performance.now();
    set(next);
    queue();
  }
  function hold() {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function pause() {
    if (state !== "running") return;
    hold();
    set("paused");
  }
  function restart() {
    hold();
    run = newRun();
    owed = 0;
    rested = 0;
  }
  function again(jumps: readonly number[], loop = false) {
    restart();
    script = jumps;
    loops = loop;
    go("replaying");
  }
  /** As many of its own pixels as fit in the box it has. */
  function fit() {
    const width = Math.max(120, Math.ceil(canvas.clientWidth / (canvas.clientHeight / TALL || 1)));
    if (width === canvas.width && sky.width === width) return;
    canvas.width = width;
    canvas.height = TALL;
    sky.width = width;
    sky.height = TALL;
    if (background) skyline(painter(background), width, TALL);
    draw();
  }

  const visibility = () => {
    if (document.hidden || !onScreen) {
      if (state === "running") pause();
      else hold();
      return;
    }
    last = performance.now();
    queue();
  };
  const watch = new IntersectionObserver(([entry]) => {
    onScreen = entry?.isIntersecting ?? true;
    visibility();
  });
  watch.observe(canvas);
  const sized = new ResizeObserver(fit);
  sized.observe(canvas);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("blur", pause);
  fit();
  return {
    pause,
    again,
    /** What the player does: starts, jumps, goes on, tries again. */
    act() {
      if (state === "running") {
        leap(run);
        return;
      }
      if (run.end && performance.now() - ended < 450) return;
      if (state !== "paused") {
        restart();
        loops = false;
        script = [];
      }
      go("running");
    },
    /** Back to the start, waiting for the player. */
    ready() {
      restart();
      loops = false;
      set("ready");
      draw();
    },
    dispose() {
      hold();
      watch.disconnect();
      sized.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", pause);
    },
  };
}
