import { describe, expect, it } from "vitest";
import {
  constellation,
  GHOST,
  lineOf,
  PICTURE,
  type Place,
  type Spot,
  wayIn,
  wayOut,
  wayRound,
} from "./constellation";

const far = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = { x: PICTURE / 2, y: PICTURE / 2 };
const everyone = (agents: number, bots = 4): readonly Place[] => {
  const places = constellation(agents, bots);
  return [...places.agents, ...places.bots, places.phone, places.project];
};
const ends = (line: string) => {
  const [, x1, y1, , , , x2, y2] = line.split(" ").map(Number);
  return { out: { x: x1 as number, y: y1 as number }, in: { x: x2 as number, y: y2 as number } };
};

describe("setup's picture", () => {
  it("has room for every agent there is without two tiles touching or one leaving the picture", () => {
    for (let agents = 0; agents <= 9; agents += 1) {
      const places = everyone(agents);
      for (const [index, place] of places.entries()) {
        const half = place.tile / 2;
        expect(place.x - half).toBeGreaterThan(0);
        expect(place.x + half).toBeLessThan(PICTURE);
        expect(place.y - half).toBeGreaterThan(0);
        expect(place.y + half).toBeLessThan(PICTURE);
        for (const other of places.slice(index + 1))
          expect(far(place, other), `${agents} agents`).toBeGreaterThanOrEqual(
            half + other.tile / 2 + 8,
          );
      }
    }
  });

  // setup-map.css: 8px under the tile, a line of 16px and at most 120px of it. The picture is 400px
  // wide, and 300px in the smallest window.
  it("has room for the words under the phone and the project, however many agents there are", () => {
    for (const wide of [400, 300]) {
      const unit = wide / PICTURE;
      for (let agents = 0; agents <= 9; agents += 1) {
        const places = constellation(agents, 4);
        for (const named of [places.phone, places.project]) {
          const foot = named.y + named.tile / 2 + (8 + 16) / unit;
          for (const other of [...places.agents, ...places.bots]) {
            const beside = Math.abs(other.x - named.x) >= other.tile / 2 + 60 / unit;
            const above = other.y + other.tile / 2 < named.y;
            expect(
              beside || above || other.y - other.tile / 2 - foot >= 6 / unit,
              `${agents} agents, ${wide}px`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("draws the agents under the ghost from left to right and the assistants over it", () => {
    const { agents, bots, phone, project } = constellation(5, 4);
    for (const [index, place] of agents.entries()) {
      expect(place.y).toBeGreaterThan(middle.y);
      if (index) expect(place.x).toBeGreaterThan((agents[index - 1] as Place).x);
    }
    for (const [index, place] of bots.entries()) {
      expect(place.y).toBeLessThan(middle.y);
      if (index) expect(place.x).toBeGreaterThan((bots[index - 1] as Place).x);
    }
    expect(phone.x).toBeLessThan(middle.x);
    expect(project.x).toBeGreaterThan(middle.x);
    expect(phone.y).toBeCloseTo(project.y);
  });

  it("keeps a mark readable in the fullest picture", () => {
    for (const place of everyone(9)) expect(place.tile).toBeGreaterThanOrEqual(40);
  });

  it("runs each line from clear of its tile to clear of the ghost", () => {
    for (const place of everyone(7)) {
      const line = ends(lineOf(place));
      expect(far(line.out, place)).toBeGreaterThan(place.tile / 2 + 4);
      expect(far(line.in, middle)).toBeGreaterThan(GHOST / 2 + 8);
      expect(far(line.in, middle)).toBeLessThan(far(line.out, middle));
    }
  });

  it("brings a tile in from outside the picture and sets it down in its place", () => {
    for (const place of everyone(3)) {
      const way = wayIn(place);
      const first = way[0] as (typeof way)[number];
      const last = way[way.length - 1] as (typeof way)[number];
      const outside = far({ x: place.x + first.x, y: place.y + first.y }, middle);
      expect(outside).toBeGreaterThan((PICTURE / 2) * Math.SQRT2 + place.tile / 2);
      expect(Math.hypot(last.x, last.y)).toBeCloseTo(0);
      expect(last.size).toBeCloseTo(1);
    }
  });

  it("never brings one across the ghost", () => {
    for (const place of everyone(3))
      for (const step of wayIn(place))
        expect(far({ x: place.x + step.x, y: place.y + step.y }, middle)).toBeGreaterThan(
          GHOST / 2 + place.tile / 2,
        );
  });

  it("moves a tile up along the ring, never across it", () => {
    const [before] = constellation(1, 4).agents;
    const [home] = constellation(4, 4).agents;
    const way = wayRound(before as Place, home as Place);
    const ring = far(home as Place, middle);
    for (const step of way)
      expect(
        far({ x: (home as Place).x + step.x, y: (home as Place).y + step.y }, middle),
      ).toBeCloseTo(ring, 3);
    expect(way[0]).toMatchObject({ size: 1 });
    expect(far(way[way.length - 1] as Spot, { x: 0, y: 0 })).toBeCloseTo(0);
  });

  it("folds everything into the ghost as setup closes", () => {
    for (const place of everyone(3)) {
      const way = wayOut(place);
      const last = way[way.length - 1] as (typeof way)[number];
      expect(far({ x: place.x + last.x, y: place.y + last.y }, middle)).toBeLessThan(GHOST / 4);
      expect(last.size).toBeLessThan(0.2);
      expect(way[0]).toMatchObject({ size: 1 });
    }
  });
});
