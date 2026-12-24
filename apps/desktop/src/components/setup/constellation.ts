/**
 * Setup's picture in numbers: who stands where round the ghost, the line from each to it, and the
 * ways in, round and out. Every place is on one ring, so a tile that moves up takes its line with it
 * by turning, and nothing here needs a window (SetupMap.tsx draws it).
 *
 * Angles are in degrees, clockwise from the right, as the window has them.
 */
import { bezierEase } from "@ghost/ui/graphite";

export interface Spot {
  readonly x: number;
  readonly y: number;
}

/** A place on the ring: its middle, where it is on the ring, and how wide its tile is. */
export interface Place extends Spot {
  readonly angle: number;
  readonly tile: number;
}

/** One moment of a way: how far the tile is from its place, and its share of its size. */
export interface Step extends Spot {
  readonly size: number;
}

/** The picture is a square this wide, with the ghost in the middle; it scales with its pane. */
export const PICTURE = 520;
/** How large the ghost stands in it; the logo is 1092 by 1000. */
export const GHOST = 118;
export const GHOST_HIGH = (GHOST * 1000) / 1092;

const MIDDLE = PICTURE / 2;
const RING = 194;
const TILE = 56;
/** What stays free between two tiles, and between a line's end and what it points at. */
const APART = 12;
const CLEAR = 9;
/** Where the lines end round the ghost, and how far on they have turned by then. */
const BRIM = 78;
const SWIRL = 14;
const BOW = 9;

/** The agents' half of the ring: how far apart they like to stand, and how far the row may reach. */
const AGENTS = { middle: 90, apart: 32, reach: 128 } as const;
const BOTS = { middle: 270, apart: 34, reach: 110 } as const;
/** The phone and the project stand this much above the ghost's sides: their words hang under them,
 *  and a full row of agents comes up to there. */
const ABOVE = 10;

const spot = (angle: number, far: number): Spot => {
  const turned = (angle * Math.PI) / 180;
  return { x: MIDDLE + far * Math.cos(turned), y: MIDDLE + far * Math.sin(turned) };
};

const place = (angle: number, tile = TILE): Place => ({ ...spot(angle, RING), angle, tile });

/** A row of places along the ring, centred on its middle; many stand closer and are smaller. */
function row(
  count: number,
  { middle, apart, reach }: { middle: number; apart: number; reach: number },
): readonly Place[] {
  const step = count > 1 ? Math.min(apart, reach / (count - 1)) : 0;
  const between = 2 * RING * Math.sin(((step / 2) * Math.PI) / 180);
  const tile = count > 1 ? Math.min(TILE, Math.floor((between - APART) / 2) * 2) : TILE;
  return Array.from({ length: count }, (_, index) =>
    // The first stands on the left, as the list reads.
    place(middle + (middle < 180 ? -1 : 1) * (index - (count - 1) / 2) * step, tile),
  );
}

/** The agents stand under the ghost, the assistants over it, the phone and the project beside it. */
export function constellation(agents: number, bots: number) {
  return {
    agents: row(agents, AGENTS),
    bots: row(bots, BOTS),
    phone: place(180 + ABOVE),
    project: place(-ABOVE),
  };
}

const at = ({ x, y }: Spot) => `${x.toFixed(1)} ${y.toFixed(1)}`;

/** The line from a place in toward the ghost. All of them bend the same way. */
export function lineOf({ angle, tile }: Place): string {
  const from = spot(angle, RING - tile / 2 - CLEAR);
  const to = spot(angle + SWIRL, BRIM);
  const aside = spot(angle + SWIRL / 2 + 90, BOW);
  const bend = {
    x: (from.x + to.x) / 2 + aside.x - MIDDLE,
    y: (from.y + to.y) / 2 + aside.y - MIDDLE,
  };
  return `M ${at(from)} Q ${at(bend)} ${at(to)}`;
}

/** The way in goes this far round the ghost, from this many rings out. */
const TURN = 230;
const FAR = 2.3;
const STEPS = 60;

const glide = bezierEase(0.32, 0.72, 0, 1);
const settle = bezierEase(0.16, 1, 0.3, 1);

const steps = (step: (t: number) => Step, count = STEPS): readonly Step[] =>
  Array.from({ length: count + 1 }, (_, index) => step(index / count));

const from = (home: Spot, there: Spot, size: number): Step => ({
  x: there.x - home.x,
  y: there.y - home.y,
  size,
});

/** From outside the picture, most of a turn round the ghost, into its place. */
export const wayIn = (home: Place): readonly Step[] =>
  steps((t) => {
    const near = settle(t);
    // It comes a little too close and is let out again, as something caught.
    const dip = 0.07 * Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 2 * t;
    const reach = 1 + (FAR - 1) * (1 - near) - dip;
    const turned = 1 - (1 - t) ** 3;
    return from(home, spot(home.angle - TURN * (1 - turned), RING * reach), 0.5 + 0.5 * near);
  });

/** Along the ring from where it stood, when the row makes room for another. */
export const wayRound = (before: Place, home: Place): readonly Step[] =>
  steps((t) => {
    const k = glide(t);
    const angle = before.angle + (home.angle - before.angle) * k;
    const size = (before.tile + (home.tile - before.tile) * k) / home.tile;
    return from(home, spot(angle, RING), size);
  }, 24);

/** Round and into the ghost, as setup closes. Gone by then: its eyes can be seen through. */
export const wayOut = (home: Place): readonly Step[] =>
  steps((t) => {
    const k = t * t * (1.6 - 0.6 * t);
    return from(home, spot(home.angle + 110 * k, RING * (1 - 0.94 * k)), Math.max(0, 1 - 1.08 * k));
  }, 24);
