import { type CSSProperties, useEffect, useRef, useState } from "react";
import { clamp, ring, takeAt } from "../ink";
import { drawings, ONES, useReducedMotion, useScene } from "../motion";
import pictures from "../product-images.json";
import { Shot } from "./Shot";

/**
 * Where a part of a picture is, for CSS to put something there: in the picture a desktop gets, and
 * in the one a phone gets when it is in that one too.
 */
const at = (wide: readonly number[] = [], small: readonly number[] = []) =>
  Object.fromEntries(
    ["x", "y", "w", "h"].flatMap((side, i) => [
      [`--${side}`, wide[i]],
      [`--small-${side}`, small[i]],
    ]),
  ) as CSSProperties;

const board = pictures.factory;
const typed = pictures["factory-goal"];
const small = pictures["factory-detail"];
const smallTyped = pictures["factory-goal-detail"];
const ratio = ({ width, height }: { width: number; height: number }) => width / height;

/** The box the goal is typed in, and the tasks on the board. */
const [box = [], ...tasks] = board.parts;
const [smallBox = [], ...smallTasks] = small.parts;
const foot = ([, y = 0, , h = 0]: readonly number[]) => y + h;
/** The tasks come out from under the box, the one that has come furthest first. */
const TASKS = tasks.map((part, index) => {
  const turn = tasks.length - 1 - index;
  const narrow = smallTasks[index];
  const style = { ...at(part, narrow), "--i": turn } as CSSProperties;
  return { turn, place: { style, "data-large": narrow ? undefined : "" } };
});

/** The ring round Start chat, in a box a little larger than the button's own. */
const ringed = (drawn = 1, take = 0) => ring([62, 22], 57, 19, { width: 5, seed: 45, take, drawn });
/** How long the hand takes to draw it, and how long after it set out the goal is sent. */
const RINGED = 0.45;
const SENT = 0.6;

/**
 * One goal typed into Software Factory. The hand rings Start chat, the goal is dealt out as tasks
 * that go through To do and on to their lanes, and the two workers that have taken theirs come in.
 * It plays once the scene is well on screen, and again when it is pressed. The HTML holds the end
 * of it, which is also what stands where motion is not welcome; there a press shows the one or the
 * other.
 */
export function Goal() {
  const scene = useRef<HTMLDivElement>(null);
  const play = useRef<() => void>(undefined);
  const [goal, setGoal] = useState<"typed" | "sending" | "sent">();
  const reduced = useReducedMotion();
  const again = useScene(scene, play, reduced);

  useEffect(() => {
    const node = scene.current;
    const mark = node?.querySelector(".goal-ring path");
    if (!node || !mark || reduced || typeof IntersectionObserver === "undefined") return;
    /** Since the hand set out. It has not yet before 0. */
    let time = -1;
    const clock = drawings(node, (passed) => {
      if (time < 0) return 0;
      time += passed;
      mark.setAttribute("d", ringed(clamp(time / RINGED), takeAt(time)));
      if (time < SENT) return ONES;
      time = -1;
      setGoal("sent");
      return 0;
    });
    setGoal("typed");
    play.current = () => {
      time = 0;
      setGoal("sending");
      clock.wake();
    };
    return () => {
      clock.stop();
      play.current = undefined;
      mark.setAttribute("d", ringed());
      setGoal(undefined);
    };
  }, [reduced]);

  const sent = goal === "sent" || goal === undefined;
  const dealing = goal === "sent" && !reduced;
  return (
    <div className="story-media goal" ref={scene} data-goal={goal}>
      <div
        className="goal-window"
        style={
          {
            "--board": ratio(board),
            "--typed": ratio(typed),
            "--small-board": ratio(small),
            "--small-typed": ratio(smallTyped),
          } as CSSProperties
        }
      >
        <div className="goal-frame before-after">
          <Shot
            name="factory-goal"
            detail="factory-goal-detail"
            alt="One goal typed into Software Factory, over an empty board."
          />
          <Shot
            name="factory"
            detail="factory-detail"
            alt="The goal’s five tasks on the board: two to do, one in progress, one in review and one done."
          />
          <svg
            className="goal-ring"
            style={at(typed.parts[0], smallTyped.parts[0])}
            viewBox="0 0 124 44"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d={ringed()} />
          </svg>
          {dealing && TASKS.map(({ turn, place }) => <i key={turn} {...place} />)}
        </div>
        {dealing && (
          <div
            className="goal-tasks"
            style={
              {
                ...at(tasks[0], smallTasks[0]),
                "--slot": foot(box),
                "--small-slot": foot(smallBox),
              } as CSSProperties
            }
            aria-hidden="true"
          >
            {TASKS.map(({ turn, place }) => (
              <picture key={turn} {...place}>
                <source media="(max-width: 767px)" srcSet="/product/factory-detail.webp" />
                <img src="/product/factory.webp" alt="" decoding="sync" />
              </picture>
            ))}
          </div>
        )}
        <button
          type="button"
          className="goal-press"
          aria-label={sent ? "Start again" : "Start chat, with this goal"}
          onClick={() => {
            if (reduced) return setGoal(sent ? "typed" : "sent");
            if (goal === "sending") return;
            setGoal("typed");
            again();
          }}
        />
      </div>
      <Shot
        className="goal-team"
        name="team"
        alt="Codex is writing contract tests. Grok Build has reported on the runbook."
      />
    </div>
  );
}
