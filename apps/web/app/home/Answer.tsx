import { useEffect, useMemo, useRef, useState } from "react";
import { clamp, ease, ring, takeAt } from "../ink";
import { drawings, ONES, useReducedMotion, useScene } from "../motion";
import { type Route, route, wake, wingOn } from "./route";
import { Shot } from "./Shot";
import { Wing } from "./Wing";

/** The scene a thousand units wide, once beside the words and once on a phone's own screen. */
interface Scene {
  className: string;
  box: string;
  route: Route;
  /** How wide the wing is, and the line it leaves. */
  wing: number;
  line: number;
}

/** Up from behind the phone, once round beside the heading, and down behind the computer's window. */
const SCENES: readonly Scene[] = [
  {
    className: "answer-air large-sheet",
    box: "0 0 1000 700",
    route: route(
      [900, 70],
      [
        [
          [894, 20],
          [884, -40],
          [894, -92],
        ],
        [
          [908, -165],
          [983, -205],
          [1038, -160],
        ],
        [
          [1088, -118],
          [1068, -45],
          [998, -32],
        ],
        [
          [908, -16],
          [818, -62],
          [708, -52],
        ],
        [
          [588, -40],
          [518, 0],
          [478, 110],
        ],
      ],
    ),
    wing: 130,
    line: 8,
  },
  {
    className: "answer-air small-sheet",
    box: "0 0 1000 1370",
    route: route(
      [800, 80],
      [
        [
          [790, 20],
          [770, -50],
          [785, -110],
        ],
        [
          [800, -180],
          [870, -220],
          [925, -180],
        ],
        [
          [975, -143],
          [955, -70],
          [885, -58],
        ],
        [
          [790, -42],
          [640, -74],
          [520, -64],
        ],
        [
          [370, -50],
          [262, 60],
          [235, 290],
        ],
      ],
    ),
    wing: 170,
    line: 12,
  },
];

/** The ring round Allow once, in the phone's own points. */
const ringed = (drawn = 1, take = 0) =>
  ring([91, 669], 73, 30, { width: 6.5, seed: 21, take, drawn });

/** Everything the hand draws at one moment, as the values of the shapes that hold it. */
function carried(
  { route: way, wing, line }: Scene,
  time: number,
  head: number,
  tail: number,
  take = 0,
) {
  const { body, ink, eyes, transform } = wingOn(way, head, wing, time, {
    take,
    look: () => [-0.7, 0.35],
  });
  return {
    line: wake(way, tail, head - 0.012, { width: line, seed: 7, take }),
    body,
    ink: ink + eyes,
    transform,
  };
}

/** The moment that stands still: nearly there, its whole way behind it. */
const STILL = { time: 4, head: 0.86, tail: 0 };

/** When each thing happens, in seconds from the press. */
const RINGED = 0.5;
const LEAVES = 0.45;
const LANDS = 2.75;
const GONE = 3.35;

/**
 * One chat, on the computer and on the phone in front of it, waiting for the same answer. Allow
 * once is pressed on the phone, a small wing flies the answer round and down behind the computer's
 * window, both chats go on, and the wing looks out over the window's edge. It plays once the scene
 * is well on screen, and again when the phone is pressed. The HTML holds the wing nearly there;
 * where motion is not welcome that is the picture, and a press only changes what the screens show.
 */
export function Answer() {
  const scene = useRef<HTMLDivElement>(null);
  const play = useRef<() => void>(undefined);
  const [state, setState] = useState<"asking" | "flying" | "answered">("asking");
  const answered = state === "answered";
  const reduced = useReducedMotion();
  const again = useScene(scene, play, reduced);
  const stills = useMemo(
    () => SCENES.map((each) => carried(each, STILL.time, STILL.head, STILL.tail)),
    [],
  );

  useEffect(() => {
    const node = scene.current;
    if (!node || reduced || typeof IntersectionObserver === "undefined") return;
    const airs = Array.from(node.querySelectorAll<SVGSVGElement>(".answer-air"));
    const pressed = node.querySelector(".answer-ring path");
    /** Since the press. It has not been pressed yet before 0. */
    let time = -1;
    const put = (at: number, take: number) => {
      // The one of the two that this screen shows.
      const shown = airs.findIndex((air) => air.getBoundingClientRect().width > 0);
      const [line, wing] = Array.from(airs[shown]?.children ?? []);
      const flying = SCENES[shown];
      if (!flying || !line || !wing) return;
      const head = flying.route.after((at - LEAVES) / (LANDS - LEAVES));
      const now = carried(
        flying,
        1 + at * 2.1,
        head,
        ease((at - LANDS + 0.25) / (GONE - LANDS + 0.25)),
        take,
      );
      const seen = at > LEAVES && at < LANDS;
      line.setAttribute("d", at > LEAVES ? now.line : "");
      wing.setAttribute("transform", now.transform);
      wing.children[0]?.setAttribute("d", seen ? now.body : "");
      wing.children[1]?.setAttribute("d", seen ? now.ink : "");
    };
    const clock = drawings(node, (passed) => {
      if (time < 0) return 0;
      const before = time;
      time += passed;
      const take = takeAt(time);
      put(time, take);
      pressed?.setAttribute("d", ringed(clamp(time / RINGED), take));
      node.setAttribute("data-live", "");
      if (time > LANDS && before <= LANDS) setState("answered");
      return time < GONE ? ONES : 0;
    });
    play.current = () => {
      time = 0;
      setState("flying");
      clock.wake();
    };
    return () => {
      clock.stop();
      play.current = undefined;
      // The still again, for a page whose reader has just asked for less motion.
      for (const [index, air] of airs.entries()) {
        const still = stills[index];
        const [line, wing] = Array.from(air.children);
        line?.setAttribute("d", still?.line ?? "");
        wing?.setAttribute("transform", still?.transform ?? "");
        wing?.children[0]?.setAttribute("d", still?.body ?? "");
        wing?.children[1]?.setAttribute("d", still?.ink ?? "");
      }
      pressed?.setAttribute("d", ringed());
      setState("asking");
    };
  }, [reduced, stills]);

  return (
    <div className="story-media answer" ref={scene} data-answer={state}>
      {SCENES.map(({ className, box }, index) => (
        <svg key={box} className={className} viewBox={box} aria-hidden="true" focusable="false">
          <path className="answer-line" d={stills[index]?.line} />
          <g transform={stills[index]?.transform}>
            <path className="wing-body" d={stills[index]?.body} />
            <path d={stills[index]?.ink} />
          </g>
        </svg>
      ))}
      {answered && (
        <div className="answer-peek">
          <Wing effort={0.35} heft={2} drawn />
        </div>
      )}
      <div className="answer-window before-after">
        <Shot
          name="remote-window"
          detail="remote-window-detail"
          alt="A chat in Ghost on the computer waits for you to allow a test."
        />
        <Shot
          name="remote-window-done"
          detail="remote-window-done-detail"
          alt="The chat on the computer has gone on: the small window holds up, and both tests pass."
        />
      </div>
      <div className="answer-phone before-after">
        <Shot name="remote" alt="The same chat on a phone, with Allow once to press." />
        <Shot
          name="remote-done"
          alt="The phone shows the same reply, with nothing left to answer."
        />
        <svg className="answer-ring" viewBox="0 0 390 844" aria-hidden="true" focusable="false">
          <path d={ringed()} />
        </svg>
        <button
          type="button"
          className="answer-press"
          aria-label={answered ? "Ask again" : "Allow once, on the phone"}
          onClick={() => {
            if (reduced) return setState(answered ? "asking" : "answered");
            if (state === "flying") return;
            // The screens ask again, and are seen to, before the phone is pressed.
            setState("asking");
            again();
          }}
        />
      </div>
    </div>
  );
}
