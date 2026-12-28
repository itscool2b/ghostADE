import {
  flightPose,
  GHOST_RATIO,
  GHOST_REST,
  type GhostPose,
  ghostPath,
  LOGO_VIEWBOX,
} from "@ghost/ui/graphite";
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
  roundFace,
  type Size,
  trailPath,
  type Wake,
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
  // A card with its scene and a step to do.
  const card: Size = { width: 312, height: 326 };
  const tall = GHOST_SIZE * GHOST_RATIO;
  /** How much of one box lies on another, in square px. */
  const on = (a: Box, b: Box) =>
    Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  /** The box the ghost of a placement takes up. */
  const drawn = ({ ghost }: ReturnType<typeof place>): Box => ({
    left: ghost.x - ghost.size / 2,
    top: ghost.y - tall / 2,
    width: ghost.size,
    height: tall,
  });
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
    expect(right.card.y).toBe(196);
    const button = { left: 700, top: 14, width: 28, height: 28 };
    const below = place(button, "below", card, window);
    expect(below).toMatchObject({ side: "below", covers: 0 });
    expect(below.ghost.x).toBe(714);
    expect(below.ghost.y).toBeCloseTo(42 + 8 + tall / 2);
    expect(below.card).toEqual({ x: 714 - 156, y: Math.round(42 + 16 + tall) });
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
          inside(drawn(placed), window);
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
    // New chat as it is at 1280 by 800, and in narrower and lower windows.
    const chat = (width: number, height = 800) => {
      const box = { left: 256 + (width - 264 - 672) / 2, top: 288, width: 672, height: 100 };
      const pill = { left: box.left + 38, top: 352, width: 140, height: 28 };
      const list = { left: pill.left, top: 388, width: 280, height: 340 };
      return { box, pill, list, room: { width, height } };
    };
    const low = card;
    const free = (placed: ReturnType<typeof place>, ...boxes: readonly Box[]) => {
      expect(placed.covers).toBe(0);
      for (const box of boxes) {
        expect(on({ left: placed.card.x, top: placed.card.y, ...low }, box)).toBe(0);
        expect(on(drawn(placed), box)).toBe(0);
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
    const less = chat(1120);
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
    // The box itself, which opens nothing: under it, and in a lower window round its corner.
    const own = place(less.box, "left", low, less.room);
    free(own, less.box);
    expect(own.side).toBe("below");
    expect(own.ghost.y).toBeGreaterThan(388);
    const lower = chat(1120, 740);
    const corner = place(lower.box, "left", low, lower.room);
    free(corner, lower.box);
    expect(corner.side).toBe("below");
    expect(corner.ghost.x).toBeLessThan(lower.box.left);
    expect(corner.card.x).toBe(lower.box.left);
  });
  it("keeps a card over or under its control in the pane that is in, and off the sidebar", () => {
    // The two ends of a message box in the smallest window, 960 by 640.
    const room = { width: 960, height: 640 };
    const pane = { left: 256, top: 8, width: 696, height: 624 };
    const whole = { left: 272, top: 524, width: 664, height: 92 };
    const plus = { left: 280, top: 580, width: 28, height: 28 };
    const send = { left: 900, top: 580, width: 28, height: 28 };
    const first = place(plus, "above", card, room, { whole, pane });
    expect(first).toMatchObject({ side: "above", covers: 0, card: { x: 268 } });
    // The ghost stays over its control, whatever the card had to do.
    expect(first.ghost.x).toBe(294);
    const last = place(send, "above", card, room, { whole, pane });
    expect(last).toMatchObject({ side: "above", covers: 0, card: { x: 952 - 12 - 312 } });
    expect(last.ghost.x).toBe(914);
    // One in the middle of the pane is not moved, nor is one in a pane it does not fit in.
    const middle = { ...plus, left: 590 };
    expect(place(middle, "above", card, room, { whole, pane }).card.x).toBe(604 - 156);
    const narrow = { ...pane, width: 330 };
    expect(place(plus, "above", card, room, { whole, pane: narrow }).card.x).toBe(294 - 156);
  });
  it("keeps the ghost off the words beside its control, and still beside it", () => {
    // The chat's header with a message under the globe, as it is at 1280 by 800.
    const room = { width: 1280, height: 800 };
    const header = { left: 256, top: 8, width: 1016, height: 40 };
    const globe = { left: 1076, top: 14, width: 28, height: 28 };
    const message = { left: 861, top: 72, width: 263, height: 40 };
    const bare = place(globe, "below", card, room, { whole: header });
    expect(bare.ghost.x).toBe(1090);
    expect(on(drawn(bare), message)).toBeGreaterThan(0);
    const aside = place(globe, "below", card, room, { whole: header, words: [message] });
    expect(aside).toMatchObject({ side: "below", covers: 0 });
    // To the nearer end of the message, with a little air, on the same height and near its control.
    expect(aside.ghost).toEqual({ ...bare.ghost, x: 1124 + 3 + GHOST_SIZE / 2 });
    expect(drawn(aside).left - (globe.left + globe.width)).toBeLessThan(56);
    // Its card is where it was: words may lie under that.
    expect(aside.card).toEqual(bare.card);

    // A message as wide as the pane: the two go to another side of the control.
    const button = { left: 700, top: 400, width: 28, height: 28 };
    const line = { left: 300, top: 440, width: 900, height: 20 };
    const over = place(button, "below", card, room, { words: [line] });
    expect(over).toMatchObject({ side: "above", covers: 0 });
    expect(over.ghost.x).toBe(714);
  });
  it("stands on a box's empty edge before it goes to another row of it", () => {
    // Customize in the sidebar of the smallest window, with the chat's words right beside it.
    const room = { width: 960, height: 640 };
    const sidebar = { left: 0, top: 0, width: 256, height: 640 };
    const row = { left: 12, top: 190, width: 232, height: 30 };
    const words = [176, 200, 228].map((top) => ({ left: 288, top, width: 600, height: 20 }));
    const placed = place(row, "right", card, room, { whole: sidebar, words });
    expect(placed.side).toBe("right");
    expect(placed.covers).toBe(0);
    // Level with its row, a few px over the sidebar's edge and off every word.
    expect(placed.ghost).toEqual({ x: 244 + 8 + GHOST_SIZE / 2, y: 205, size: GHOST_SIZE });
    expect(256 - drawn(placed).left).toBeLessThanOrEqual(6);
    for (const line of words) expect(on(drawn(placed), line)).toBe(0);
    // Without words there it is clear of the sidebar.
    expect(drawn(place(row, "right", card, room, { whole: sidebar })).left).toBe(256 + 8);
  });
  it("covers the fewest words where they are all round, and never leaves the window for them", () => {
    const button = { left: 700, top: 400, width: 28, height: 28 };
    const page = [{ left: 0, top: 0, width: 1440, height: 900 }];
    const placed = place(button, "below", card, window, { words: page });
    expect(placed.covers).toBeCloseTo(GHOST_SIZE * tall);
    inside(drawn(placed), window);
    inside({ left: placed.card.x, top: placed.card.y, ...card }, window);
    // The control itself is never what it stands on instead.
    expect(on(drawn(placed), button)).toBe(0);
    expect(on({ left: placed.card.x, top: placed.card.y, ...card }, button)).toBe(0);
  });
  it("keeps what moves the tour on in reach at high zoom, where no side is clear", () => {
    const zoomed = { width: 400, height: 320 };
    // The same card without its scene.
    const low = { width: 312, height: 326 - 135 };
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

/** Every coordinate pair of a path. */
const pairs = (d: string) => {
  const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  return Array.from({ length: numbers.length / 2 }, (_, i) => ({
    x: numbers[i * 2] as number,
    y: numbers[i * 2 + 1] as number,
  }));
};
type Spot = { readonly x: number; readonly y: number };
const apartBy = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);

describe("the ghost's trail", () => {
  const was = (x: number, y: number, age: number, wide = 1): Wake => ({ x, y, age, wide });
  /** The two edges of a trail, each from the ghost to its end. */
  const edges = (wake: readonly Wake[], width = 20) => {
    const all = pairs(trailPath(wake, width));
    return [all.slice(0, all.length / 2), all.slice(all.length / 2).reverse()] as const;
  };
  /** Once round, in as few places as a machine leaves that draws twenty frames a second. */
  const loop = [0, 0.28, 0.56, 0.84, 1].map((age) =>
    was(200 + 60 * Math.cos(5 * age), 200 + 60 * Math.sin(5 * age), age),
  );

  it("is as wide as it is told where the ghost is, and runs out to nothing", () => {
    const path = trailPath([was(100, 50, 0), was(80, 50, 0.5), was(60, 50, 1)], 20);
    expect(path.startsWith("M100 60") || path.startsWith("M100 40")).toBe(true);
    expect(path).toContain("L60 50");
    expect(path.endsWith("z")).toBe(true);
    // Also when the ghost has only just set out.
    expect(trailPath([was(100, 50, 0), was(60, 50, 0.2)], 20)).toContain("L60 50");
  });
  it("is not there while the ghost stands still", () => {
    expect(trailPath([], 20)).toBe("");
    expect(
      trailPath(
        [0, 0.3, 0.6, 0.9].map((age) => was(10, 10, age)),
        20,
      ),
    ).toBe("");
  });
  it("has no corner, however few places a slow machine leaves", () => {
    for (const edge of edges(loop, 0)) {
      const ways = edge.slice(1).map((to, i) => {
        const from = edge[i] as Spot;
        return Math.atan2(to.y - from.y, to.x - from.x);
      });
      const turns = ways.slice(1).map((way, i) => {
        const turn = Math.abs(way - (ways[i] as number));
        return Math.min(turn, 2 * Math.PI - turn);
      });
      expect(Math.max(...turns) * (180 / Math.PI)).toBeLessThan(14);
    }
  });
  it("goes the way the ghost went, through every place there is", () => {
    const [one, other] = edges(loop);
    const middle = one.map((from, i) => {
      const to = other[i] as Spot;
      return { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    });
    for (const place of loop)
      expect(Math.min(...middle.map((spot) => apartBy(spot, place)))).toBeLessThan(5);
    // Between two places it keeps to the loop too, and does not cut across it.
    for (const spot of middle) {
      const out = apartBy(spot, { x: 200, y: 200 });
      expect(out).toBeGreaterThan(54);
      expect(out).toBeLessThan(66);
    }
  });
  it("is no wider than the ghost shows itself as it turns round", () => {
    const [one, other] = edges([was(100, 50, 0, 0.1), was(80, 50, 0.4), was(60, 50, 1)]);
    expect(apartBy(one[0] as Spot, other[0] as Spot)).toBeCloseTo(2, 1);
  });
  it("runs out behind the ghost once that has landed, and never ahead of it", () => {
    for (const { x } of pairs(trailPath([was(100, 50, 0.6), was(80, 50, 0.8), was(60, 50, 1)], 20)))
      expect(x).toBeLessThanOrEqual(100);
  });
});

describe("the ghost's face, which its trail leaves out", () => {
  // The logo in its own units, upright.
  const [across, down] = LOGO_VIEWBOX;
  const upright = { x: 0, y: 0, lean: 0, wide: 1, tall: 1 };
  const path = roundFace({ x: across / 2, y: down / 2, size: across }, upright);
  const face = pairs(path.slice(path.lastIndexOf("M")));
  /** How far a point is inside every edge of the face, in units. Below nothing it is outside. */
  const inside = ({ x, y }: Spot) =>
    Math.min(
      ...face.map((from, i) => {
        const to = face[(i + 1) % face.length] as Spot;
        const cross = (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x);
        return cross / apartBy(from, to);
      }),
    );
  const drawn = (pose: Partial<GhostPose>) =>
    ghostPath({ ...GHOST_REST, ...pose }, true)
      .split("Z")
      .filter(Boolean);

  it("holds both eyes, wherever they look and however glad they are", () => {
    const sides = [-1, -0.7, 0, 0.7, 1];
    const looks = sides.flatMap((x) => sides.map((y) => [x, y] as const));
    // A curve keeps within its handles, so they are all there is to ask.
    for (const glad of [-1, 0, 0.5, 1])
      for (const shut of [0, 0.5, 1])
        for (const look of looks)
          for (const spot of drawn({ glad, shut, look }).slice(1).flatMap(pairs))
            expect(inside(spot)).toBeGreaterThan(4);
  });
  it("lies under the body, whichever way the wind blows that", () => {
    for (const time of [0, 0.7, 1.4, 2.1])
      for (const wind of [
        [0, 0],
        [-250, 0],
        [250, 0],
        [0, 140],
        [0, -140],
      ] as const) {
        const [outline] = drawn({ time, wind, ripple: 2.1 });
        const [start, ...rest] = pairs(outline as string);
        let from = start as Spot;
        for (let i = 0; i + 2 < rest.length; i += 3) {
          const [a, b, to] = rest.slice(i, i + 3) as [Spot, Spot, Spot];
          for (let k = 0; k <= 1; k += 0.05) {
            const [p, q, r, s] = [(1 - k) ** 3, 3 * k * (1 - k) ** 2, 3 * k * k * (1 - k), k ** 3];
            const spot = {
              x: p * from.x + q * a.x + r * b.x + s * to.x,
              y: p * from.y + q * a.y + r * b.y + s * to.y,
            };
            expect(inside(spot)).toBeLessThan(-10);
          }
          from = to;
        }
      }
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
