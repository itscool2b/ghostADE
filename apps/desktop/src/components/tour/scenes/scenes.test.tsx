import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { TOUR_STOPS } from "../../../lib/tour/stops";
import { INVITATION, SCENES, type Scene } from ".";
import { handAt, type Play, press } from "./kit";

const all: readonly (readonly [string, Scene])[] = [
  ["invitation", INVITATION],
  ...Object.entries(SCENES),
];

/** The time at one of a scene's moments. It will not be asked for a moment the scene does not have. */
function playAt({ moments }: Scene, index: number): Play {
  const place = (name: string) => {
    const found = moments.findIndex((moment) => moment.name === name);
    if (found < 0) throw new Error(`there is no moment "${name}"`);
    return found;
  };
  return { since: (name) => index >= place(name), at: (name) => index === place(name) };
}

describe("the tour's scenes", () => {
  test("every stop has a scene, and every scene a stop", () => {
    expect(Object.keys(SCENES).sort()).toEqual(TOUR_STOPS.map(({ id }) => id).sort());
  });

  test.each(all)("%s has moments of its own names, and rests on one of them", (_, scene) => {
    const names = scene.moments.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(scene.still);
  });

  test.each(all)(
    "%s is over in a few seconds, and holds its end long enough to read",
    (_, scene) => {
      const long = scene.moments.reduce((sum, { ms }) => sum + ms, 0);
      expect(long).toBeGreaterThan(3_500);
      expect(long).toBeLessThan(11_000);
      expect(scene.moments.at(-1)?.ms).toBeGreaterThanOrEqual(1_500);
    },
  );

  test.each(all)(
    "%s is drawn at every moment, with the hand on a part that is there",
    (_, scene) => {
      for (const [index, { name }] of scene.moments.entries()) {
        const drawn = renderToStaticMarkup(<>{scene.draw(playAt(scene, index))}</>);
        expect(drawn).not.toBe("");
        expect(drawn, name).not.toMatch(/[\u2013\u2014]/);
        const { on } = handAt(scene.moments, index);
        if (on !== null) expect(drawn, name).toMatch(new RegExp(`data-hand="([^"]* )?${on}[ "]`));
      }
    },
  );
});

describe("the hand", () => {
  const moments = [
    { name: "start", ms: 100, hand: null },
    ...press("send"),
    { name: "sent", ms: 100 },
    { name: "gone", ms: 100, hand: null },
  ];

  test("goes to a part, presses it, and stays until it is sent on or put away", () => {
    expect(moments.map((_, index) => handAt(moments, index))).toEqual([
      { on: null, press: false },
      { on: "send", press: false },
      { on: "send", press: true },
      { on: "send", press: false },
      { on: null, press: false },
    ]);
  });

  test("is away until a moment sends it", () => {
    expect(handAt([{ name: "start", ms: 100 }], 0)).toEqual({ on: null, press: false });
  });
});
