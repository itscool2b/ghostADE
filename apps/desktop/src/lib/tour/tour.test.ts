import { flightPose, GHOST_RATIO } from "@ghost/ui/graphite";
import { describe, expect, it } from "vitest";
import type { SetupAction, SetupSnapshot } from "../../bindings";
import { DEFAULT_GENERAL } from "../setup";
import { chapter, keepWalked, readWalked, type WalkStorage } from "./progress";
import { markTourSeen } from "./seen";
import {
  apart,
  around,
  type Box,
  bowUnder,
  GHOST_SIZE,
  glide,
  type Hole,
  mistPath,
  mixHole,
  type Pose,
  place,
  type Size,
  trailPath,
  wide,
} from "./stand";
import {
  NOT_TOURED,
  offerWords,
  reachable,
  seenAfter,
  TOUR_STOPS,
  TOUR_TOPICS,
  tourOffer,
} from "./stops";

const ids = TOUR_STOPS.map((stop) => stop.id);
const intro = ["projects", "new-chat", "agents", "first-message", "search"];
const outside = TOUR_STOPS.filter((stop) => stop.place !== "chat").map((stop) => stop.id);
const inside = TOUR_STOPS.filter((stop) => stop.place === "chat").map((stop) => stop.id);

describe("the tour's stops", () => {
  it("names each stop once, in the form the profile saves and the core accepts", () => {
    expect(new Set(ids).size).toBe(ids.length);
    // The core keeps at most 64 names of at most 40 lowercase letters, digits and dashes.
    expect(ids.length).toBeLessThanOrEqual(64);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,40}$/);
  });
  it("says what each stop is in a heading and a sentence or two, with no dash for a pause", () => {
    for (const stop of TOUR_STOPS) {
      expect(stop.title.length, stop.id).toBeGreaterThan(2);
      expect(stop.title.length, stop.id).toBeLessThanOrEqual(32);
      expect(stop.body.length, stop.id).toBeGreaterThan(30);
      expect(stop.body.length, stop.id).toBeLessThanOrEqual(190);
      expect(`${stop.title} ${stop.body}`, stop.id).not.toMatch(/[–—]/);
      expect(stop.body.endsWith("."), stop.id).toBe(true);
    }
  });
  it("asks for a thing in a sentence, with keys it can draw and the second step after the first", () => {
    const tries = TOUR_STOPS.filter((stop) => stop.try);
    expect(tries.map((stop) => stop.id)).toEqual([
      "new-chat",
      "agents",
      "first-message",
      "search",
      "chat-view",
      "browser",
      "terminal",
    ]);
    for (const { id, try: step } of tries)
      for (const words of [step?.ask, step?.next]) {
        if (words === undefined) continue;
        expect(words, id).toMatch(/^[A-Z].*\.$/);
        expect(words.length, id).toBeLessThanOrEqual(80);
        expect(words, id).not.toMatch(/[–—]/);
        for (const [, key] of words.matchAll(/\[(.+?)\]/g))
          expect(["mod", "K", "Enter", "Esc"], id).toContain(key);
      }
  });
  it("gives a reason for every control it leaves out, and leaves out no stop", () => {
    for (const [control, why] of Object.entries(NOT_TOURED)) {
      expect(why.length, control).toBeGreaterThan(10);
      expect(ids, control).not.toContain(control);
    }
  });
});

describe("what the tour offers", () => {
  it("offers a five-stop introduction before any optional topic", () => {
    for (const hasChat of [true, false]) {
      const offer = tourOffer([], hasChat, true);
      expect(offer?.kind).toBe("intro");
      expect(offer?.stops.map((stop) => stop.id)).toEqual(intro);
      expect(offerWords(offer ?? { kind: "intro", stops: [] }).title).toBe("Take a quick tour?");
    }
  });
  it("exposes every stop exactly once through the topic chooser", () => {
    expect(TOUR_TOPICS.map(({ id }) => id)).toEqual(["intro", "agents", "tools", "organize"]);
    const topics = TOUR_TOPICS.map(({ id }) => TOUR_STOPS.filter((stop) => stop.topic === id));
    expect(topics.every((stops) => stops.length > 0)).toBe(true);
    expect(topics.flat()).toEqual(TOUR_STOPS);
    for (const { id, target } of TOUR_STOPS) if (target) expect(ids, id).toContain(target);
  });
  it("keeps the stops inside a chat for when there is a chat", () => {
    expect(reachable(TOUR_STOPS, false, true).map((stop) => stop.id)).toEqual(outside);
    // Having seen the rest, a first chat brings the stops inside it within reach.
    expect(tourOffer(outside, false, true)).toBeNull();
    const later = tourOffer(outside, true, true);
    expect(later?.kind).toBe("more");
    expect(later?.stops.map((stop) => stop.id)).toEqual(inside);
    expect(offerWords(later ?? { kind: "more", stops: [] }).title).toBe("More to see");
  });
  it("offers only a stop added since, by name, and nothing once all are seen", () => {
    const allButOne = ids.filter((id) => id !== "dashboard");
    const offer = tourOffer(allButOne, true, true);
    expect(offer?.kind).toBe("more");
    expect(offer?.stops.map((stop) => stop.id)).toEqual(["dashboard"]);
    const words = offerWords(offer ?? { kind: "more", stops: [] });
    expect(words.title).toBe("One more thing to see");
    expect(words.body).toContain("Dashboard");
    expect(words.take).toBe("Show me");
    expect(tourOffer(ids, true, true)).toBeNull();
    // A name this build does not know (a stop a newer build added) changes nothing.
    expect(tourOffer([...ids, "from-the-future"], true, true)).toBeNull();
    expect(tourOffer(["from-the-future"], true, true)?.kind).toBe("intro");
  });
  it("keeps an experiment's stop for while the experiment is on", () => {
    const off = ids.filter((id) => id !== "software-factory");
    expect(off.length).toBe(ids.length - 1);
    expect(tourOffer([], true)?.stops.map((stop) => stop.id)).toEqual(intro);
    expect(reachable(TOUR_STOPS, true).map((stop) => stop.id)).toEqual(off);
    // Having seen the rest, nothing is offered until the experiment is turned on; then only it.
    expect(tourOffer(off, true)).toBeNull();
    const on = tourOffer(off, true, true);
    expect(on?.kind).toBe("more");
    expect(on?.stops.map((stop) => stop.id)).toEqual(["software-factory"]);
    expect(offerWords(on ?? { kind: "more", stops: [] }).body).toContain("Software Factory");
  });
  it("records the stops reached when a flight finishes, and every stop after a no", () => {
    expect(seenAfter("finished", ["projects", "search"])).toEqual(["projects", "search"]);
    expect(seenAfter("stopped", ["projects"])).toEqual(ids);
    expect(seenAfter("declined", [])).toEqual(ids);
  });
});

describe("saving what the tour showed", () => {
  const snapshot = (revision: number, seen: string[]): SetupSnapshot => ({
    cold_start: false,
    notice: null,
    preferences: {
      revision,
      step: "project",
      motion: "full",
      appearance: "system",
      theme: "claude",
      text_size: "compact",
      completed: true,
      first_project_id: null,
      tour_seen: seen,
      general: { ...DEFAULT_GENERAL },
    },
  });
  it("adds only the stops not yet saved, and nothing when all are", async () => {
    const applied: SetupAction[] = [];
    let saved = snapshot(4, ["projects"]);
    const api = {
      snapshot: async () => saved,
      apply: async (revision: number, action: SetupAction) => {
        expect(revision).toBe(saved.preferences.revision);
        applied.push(action);
        if (action.type === "tour_seen")
          saved = snapshot(revision + 1, [...saved.preferences.tour_seen, ...action.stops]);
        return saved;
      },
    };
    expect(await markTourSeen(api, ["projects", "search"])).toEqual(["projects", "search"]);
    expect(applied).toEqual([{ type: "tour_seen", stops: ["search"] }]);
    expect(await markTourSeen(api, ["search"])).toEqual(["projects", "search"]);
    expect(applied).toHaveLength(1);
  });
  it("reads again and tries once more when another change got there first", async () => {
    let saved = snapshot(1, []);
    let refusals = 1;
    const api = {
      snapshot: async () => saved,
      apply: async (revision: number, action: SetupAction) => {
        if (refusals > 0) {
          refusals -= 1;
          // Another view changed a setting in the same moment.
          saved = snapshot(saved.preferences.revision + 1, saved.preferences.tour_seen);
          throw new Error("Setup changed in another view. Reload it and try again.");
        }
        expect(revision).toBe(saved.preferences.revision);
        if (action.type === "tour_seen") saved = snapshot(revision + 1, action.stops);
        return saved;
      },
    };
    expect(await markTourSeen(api, ["projects"])).toEqual(["projects"]);
    refusals = 2;
    await expect(markTourSeen(api, ["search"])).rejects.toThrow("another view");
  });
});

describe("where the ghost and the card stand", () => {
  const window: Size = { width: 1440, height: 900 };
  const card: Size = { width: 360, height: 400 };
  const tall = GHOST_SIZE * GHOST_RATIO;
  const inside = (box: Box, room: Size) => {
    expect(box.left).toBeGreaterThanOrEqual(12);
    expect(box.top).toBeGreaterThanOrEqual(12);
    expect(box.left + box.width).toBeLessThanOrEqual(room.width - 12);
    expect(box.top + box.height).toBeLessThanOrEqual(room.height - 12);
  };
  it("puts the ghost just off the control, with the card beyond it", () => {
    const row = { left: 8, top: 208, width: 240, height: 40 };
    const right = place(row, "right", card, window);
    expect(right).toMatchObject({ side: "right", covers: 0 });
    expect(right.ghost).toEqual({ x: 248 + 8 + GHOST_SIZE / 2, y: 228, size: GHOST_SIZE });
    expect(right.card.x).toBe(248 + 16 + GHOST_SIZE);
    // The card's top is a little over the ghost.
    expect(right.card.y).toBe(188);
    const button = { left: 700, top: 14, width: 28, height: 28 };
    const below = place(button, "below", card, window);
    expect(below).toMatchObject({ side: "below", covers: 0 });
    expect(below.ghost.x).toBe(714);
    expect(below.ghost.y).toBeCloseTo(42 + 8 + tall / 2);
    expect(below.card).toEqual({ x: 714 - 180, y: Math.round(42 + 16 + tall) });
  });
  it("takes another side when the card would cover the control on the one asked for", () => {
    const atRightEdge = { left: 1380, top: 400, width: 40, height: 40 };
    const left = place(atRightEdge, "right", card, window);
    expect(left).toMatchObject({ side: "left", covers: 0 });
    expect(left.card.x + card.width).toBeLessThan(left.ghost.x);
    const atFoot = { left: 400, top: 860, width: 300, height: 30 };
    expect(place(atFoot, "below", card, window).side).toBe("above");
    // With no room above or below it stands beside it.
    const column = { left: 100, top: 20, width: 100, height: 860 };
    expect(place(column, "below", card, window).side).toBe("right");
  });
  it("keeps the ghost and the card on whole pixels inside the window at every edge", () => {
    for (const left of [0, 216.4, 700, 1412])
      for (const top of [0, 433.3, 872])
        for (const side of ["right", "left", "above", "below"] as const) {
          const placed = place({ left, top, width: 28, height: 28 }, side, card, window);
          inside({ left: placed.card.x, top: placed.card.y, ...card }, window);
          inside(
            {
              left: placed.ghost.x - GHOST_SIZE / 2,
              top: placed.ghost.y - tall / 2,
              width: GHOST_SIZE,
              height: tall,
            },
            window,
          );
          expect(Number.isInteger(placed.card.x) && Number.isInteger(placed.card.y)).toBe(true);
          expect(placed.covers).toBe(0);
        }
  });
  it("leaves clear what its control opened, off the two together where nothing else is", () => {
    // A list under its button: the card goes to a side of the button the list is not on.
    const pill = { left: 640, top: 520, width: 120, height: 28 };
    const list = { left: 640, top: 556, width: 260, height: 300 };
    const beside = place(pill, "below", card, window, { open: list });
    expect(beside.covers).toBe(0);
    expect(beside.side).not.toBe("below");
    // A pane that takes the right half: the card moves over, off the page and onto the conversation.
    const globe = { left: 640, top: 10, width: 28, height: 28 };
    const pane = { left: 720, top: 0, width: 720, height: 900 };
    const off = place(globe, "below", card, window, { open: pane });
    expect(off.covers).toBe(0);
    expect(off).toMatchObject({ side: "below", card: { x: 720 - 8 - card.width } });
    expect(around(globe, pane)).toEqual({ left: 640, top: 0, width: 800, height: 900 });
  });
  it("stands beside all of the box a control is a part of", () => {
    // A button in the sidebar, with another next to it: the ghost is not over that one.
    const sidebar = { left: 0, top: 0, width: 256, height: 900 };
    const button = { left: 12, top: 52, width: 190, height: 32 };
    const placed = place(button, "right", card, window, { whole: sidebar });
    expect(placed).toMatchObject({ side: "right", covers: 0 });
    expect(placed.ghost).toEqual({ x: 256 + 8 + GHOST_SIZE / 2, y: 68, size: GHOST_SIZE });
    // A button in a header is as far from its foot as from the button.
    const header = { left: 256, top: 0, width: 1184, height: 48 };
    const globe = { left: 1000, top: 10, width: 28, height: 28 };
    expect(place(globe, "below", card, window, { whole: header }).ghost.y).toBeCloseTo(
      48 + 8 + tall / 2,
    );
  });
  it("stands beside a message box and off the list its control is about to open", () => {
    // New chat as it is at 1280 by 800, and in narrower windows.
    const chat = (width: number) => {
      const box = { left: 256 + (width - 256 - 672) / 2, top: 316, width: 672, height: 98 };
      const pill = { left: box.left + 36, top: 378, width: 142, height: 30 };
      const list = { left: pill.left, top: 416, width: 280, height: 340 };
      return { box, pill, list, room: { width, height: 800 } };
    };
    const low = { width: 360, height: 366 };
    const free = (placed: ReturnType<typeof place>, ...boxes: readonly Box[]) => {
      expect(placed.covers).toBe(0);
      for (const box of boxes) {
        const { x, y } = placed.card;
        const clear =
          x + low.width <= box.left ||
          x >= box.left + box.width ||
          y + low.height <= box.top ||
          y >= box.top + box.height;
        expect(clear).toBe(true);
      }
    };
    const wide = chat(1280);
    const beside = place(wide.pill, "left", low, wide.room, { whole: wide.box, open: wide.list });
    free(beside, wide.box, wide.list);
    expect(beside.side).toBe("left");
    expect(beside.ghost.x).toBeLessThan(wide.box.left);
    // As the list opens, shorter than it might have been, nothing moves.
    const opened = { ...wide.list, height: 171 };
    expect(place(wide.pill, "left", low, wide.room, { whole: wide.box, open: opened })).toEqual(
      beside,
    );
    // No room for both beside it: the ghost stays there and the card goes under it.
    const less = chat(1200);
    const round = place(less.pill, "left", low, less.room, { whole: less.box, open: less.list });
    free(round, less.box, less.list);
    expect(round.ghost.x).toBeLessThan(less.box.left);
    expect(round.card.y).toBeGreaterThan(round.ghost.y + tall / 2);
    expect(round.card.x).toBeLessThan(round.ghost.x);
    expect(round.card.x + low.width).toBeGreaterThanOrEqual(round.ghost.x);
    expect(
      place(less.pill, "left", low, less.room, {
        whole: less.box,
        open: { ...less.list, height: 171 },
      }),
    ).toEqual(round);
    // The box itself, which opens nothing: round its corner.
    const own = place(less.box, "left", low, less.room);
    free(own, less.box);
    expect(own.side).toBe("below");
    expect(own.card.x).toBe(less.box.left);
  });
  it("keeps what moves the tour on in reach at high zoom, where no side is clear", () => {
    const zoomed = { width: 400, height: 320 };
    const low = { width: 360, height: 220 };
    const placed = place({ left: 16, top: 80, width: 340, height: 180 }, "below", low, zoomed);
    inside({ left: placed.card.x, top: placed.card.y, ...low }, zoomed);
    expect(placed.covers).toBeGreaterThan(0);
    // A card taller than the window covers more than the same one without its scene.
    const small = { left: 16, top: 80, width: 40, height: 40 };
    expect(place(small, "below", card, zoomed).covers).toBeGreaterThan(
      place(small, "below", low, zoomed).covers,
    );
  });
});

describe("the ghost's way across the window", () => {
  const at = (x: number, y: number) => ({ x, y, size: GHOST_SIZE });
  const highest = (from: Pose, to: Pose) => {
    const bow = bowUnder(from, to);
    let top = Number.POSITIVE_INFINITY;
    for (let k = 0; k <= 1; k += 0.02)
      top = Math.min(
        top,
        flightPose(from, to, k, 1280, { bow }).y - (GHOST_SIZE * GHOST_RATIO) / 2,
      );
    return top;
  };
  it("stays under the window's top along the chat's header, either way", () => {
    expect(highest(at(1080, 75), at(600, 75))).toBeGreaterThanOrEqual(0);
    expect(highest(at(600, 75), at(1080, 75))).toBeGreaterThanOrEqual(0);
    // Without that the same way would leave it.
    expect(flightPose(at(1080, 75), at(600, 75), 0.5, 1280).y).toBeLessThan(18);
    expect(highest(at(300, 30), at(1200, 90))).toBeGreaterThanOrEqual(0);
  });
  it("bows as every flight does where there is room", () => {
    expect(bowUnder(at(300, 600), at(900, 500))).toBe(160);
    expect(bowUnder(at(300, 700), at(320, 60))).toBe(160);
  });
});

describe("the light on a control", () => {
  const window: Size = { width: 100, height: 80 };
  const hole = (left: number, top: number, width: number, height: number, radius = 0): Hole => ({
    left,
    top,
    width,
    height,
    radius,
  });
  /** Whether a point is under the mist: how many of the path's outlines it is in, odd or even. */
  const misty = (path: string, x: number, y: number) =>
    path
      .split("M")
      .slice(1)
      .filter((outline) => {
        // Square outlines, all drawn as M left top H right V foot H left V top z.
        const [left, top, right, foot] = (outline.match(/-?[\d.]+/g) ?? []).map(Number) as [
          number,
          number,
          number,
          number,
        ];
        return x > left && x < right && y > top && y < foot;
      }).length %
      2 ===
    1;
  it("covers the window and leaves the control clear", () => {
    const path = mistPath(window, hole(10, 10, 20, 10), null);
    expect(misty(path, 5, 5)).toBe(true);
    expect(misty(path, 20, 15)).toBe(false);
    expect(misty(path, 50, 50)).toBe(true);
  });
  it("leaves a list clear too, and what the two have in common", () => {
    const path = mistPath(window, hole(10, 10, 30, 20), hole(25, 15, 50, 40));
    for (const [x, y] of [
      [15, 25],
      [30, 20],
      [60, 50],
    ] as const)
      expect(misty(path, x, y), `${x} ${y}`).toBe(false);
    expect(misty(path, 15, 50)).toBe(true);
    // Apart they are two places of their own.
    const two = mistPath(window, hole(10, 10, 10, 10), hole(60, 40, 10, 10));
    expect(misty(two, 15, 15)).toBe(false);
    expect(misty(two, 65, 45)).toBe(false);
    expect(misty(two, 40, 30)).toBe(true);
  });
  it("draws corners no rounder than the control is, and none on nothing", () => {
    expect(mistPath(window, hole(10, 10, 20, 10, 40), null)).toContain("a5 5 0 0 1");
    expect(mistPath(window, hole(10, 10, 0, 0, 8), null)).not.toContain("a");
  });
  it("goes from one place to another, and is no mist at all when it is wide open", () => {
    const open = wide(window);
    expect(open.left + open.radius).toBeLessThanOrEqual(0);
    expect(open.left + open.width - open.radius).toBeGreaterThanOrEqual(window.width);
    const to = hole(10, 20, 30, 40, 8);
    expect(mixHole(open, to, 0)).toEqual(open);
    expect(mixHole(open, to, 1)).toEqual(to);
    expect(apart(open, open)).toBe(0);
    expect(apart(to, hole(10, 20, 36, 40, 8))).toBe(6);
  });
  it("glides from rest to rest, quickly away and slowly in", () => {
    expect([glide(-3), glide(0), glide(1), glide(3)]).toEqual([0, 0, 1, 1]);
    let last = 0;
    for (let step = 1; step <= 20; step += 1) {
      const now = glide(step / 20);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
    expect(glide(0.3)).toBeGreaterThan(0.6);
  });
});

describe("the ghost's trail", () => {
  it("is as wide as it is told where the ghost is, and runs out to nothing", () => {
    const path = trailPath(
      [
        { x: 100, y: 50, age: 0 },
        { x: 80, y: 50, age: 0.5 },
        { x: 60, y: 50, age: 1 },
      ],
      20,
    );
    expect(path.startsWith("M100 60") || path.startsWith("M100 40")).toBe(true);
    expect(path).toContain("L60 50");
    expect(path.endsWith("z")).toBe(true);
  });
  it("is not there while the ghost stands still", () => {
    expect(trailPath([], 20)).toBe("");
    const still = [0, 0.3, 0.6, 0.9].map((age) => ({ x: 10, y: 10, age }));
    expect(trailPath(still, 20)).toBe("");
  });
});

describe("how far a chapter has been walked", () => {
  const storage = (kept: Record<string, string> = {}): WalkStorage => ({
    getItem: (key) => kept[key] ?? null,
    setItem: (key, value) => {
      kept[key] = value;
    },
  });
  it("is kept for each profile, and only ever grows", () => {
    const device = storage();
    expect(readWalked("one", device)).toEqual(new Set());
    keepWalked("one", ["projects", "new-chat"], device);
    expect(keepWalked("one", ["new-chat", "agents"], device)).toEqual(
      new Set(["projects", "new-chat", "agents"]),
    );
    expect(readWalked("one", device)).toEqual(new Set(["projects", "new-chat", "agents"]));
    expect(readWalked("two", device)).toEqual(new Set());
  });
  it("takes what it cannot read or keep for nothing walked", () => {
    expect(readWalked("one", storage({ "ghost.tour-walked.one": "{" }))).toEqual(new Set());
    expect(readWalked("one", storage({ "ghost.tour-walked.one": '{"a":1}' }))).toEqual(new Set());
    expect(readWalked("one", storage({ "ghost.tour-walked.one": '["a",3]' }))).toEqual(
      new Set(["a"]),
    );
    const full: WalkStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("The storage is full.");
      },
    };
    expect(keepWalked("one", ["agents"], full)).toEqual(new Set(["agents"]));
  });
  it("goes on at the first stop not walked, and begins again once all are", () => {
    const topic = (walked: readonly string[]) => chapter("intro", TOUR_STOPS, new Set(walked));
    expect(topic([]).stops.map((stop) => stop.id)).toEqual(intro);
    expect(topic([])).toMatchObject({ walked: 0, from: 0 });
    expect(topic(["projects", "new-chat", "dashboard"])).toMatchObject({ walked: 2, from: 2 });
    // One skipped earlier is not left out.
    expect(topic(["projects", "agents"])).toMatchObject({ walked: 2, from: 1 });
    expect(topic(intro)).toMatchObject({ walked: 5, from: 0 });
    // A profile without a chat has nothing of the tools to walk.
    expect(chapter("tools", reachable(TOUR_STOPS, false), new Set()).stops).toEqual([]);
  });
});
