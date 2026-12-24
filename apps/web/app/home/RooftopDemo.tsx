import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "../motion";
import { Glyph } from "./Glyph";
import type { Run, RunState, runRooftop } from "./rooftop-game";
import { COINS, LENGTH, SHOWN } from "./rooftop-run";

const LABELS: Record<RunState, string> = {
  ready: "Start run",
  running: "Jump",
  paused: "Resume",
  hit: "Try again",
  missed: "Try again",
  finished: "Play again",
  replaying: "Play again",
};
const SAID: Partial<Record<RunState, string>> = {
  hit: "A demon caught you. ",
  missed: "Missed the roof. ",
  finished: "You reached the flag! ",
  paused: "Paused. ",
};

/**
 * Rooftop, a game to play on the page. Until somebody does it plays a run by itself from that run's
 * jumps, over and over, with the jumps on a tape under the picture; a player's own run can be
 * watched again the same way. Without scripts and under reduced motion a still of it stands there,
 * and under reduced motion it can still be played.
 */
export function RooftopDemo() {
  const [mine, setMine] = useState(false);
  const [load, setLoad] = useState<"waiting" | "done" | "failed">("waiting");
  const [state, setState] = useState<RunState>("ready");
  const [coins, setCoins] = useState(0);
  const [jumps, setJumps] = useState<readonly number[]>(SHOWN);
  const reduced = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const game = useRef<ReturnType<typeof runRooftop> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const screen = useRef<HTMLButtonElement>(null);
  const head = useRef<HTMLSpanElement>(null);
  /** A press that has already jumped, so the click that follows it does not. */
  const jumped = useRef(false);
  const [near, setNear] = useState(false);

  // It is loaded when the page comes near it: nothing of it is needed before.
  useEffect(() => {
    const node = box.current;
    if (!node || near) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  const wanted = mine || (near && !reduced);
  useEffect(() => {
    if (!wanted || !canvas.current) return;
    let gone = false;
    import("./rooftop-game")
      .then(({ runRooftop }) => {
        if (gone || !canvas.current) return;
        let count = -1;
        const tape = (run: Run, live: boolean) => {
          head.current?.style.setProperty("--at", String(Math.min(1, run.at / LENGTH)));
          if (!live || run.jumps.length === count) return;
          count = run.jumps.length;
          setJumps([...run.jumps]);
        };
        game.current = runRooftop(
          canvas.current,
          (next, taken) => {
            setState(next);
            setCoins(taken);
          },
          tape,
        );
        setLoad("done");
      })
      .catch(() => {
        if (!gone) setLoad("failed");
      });
    return () => {
      gone = true;
      game.current?.dispose();
      game.current = null;
      setLoad("waiting");
    };
  }, [wanted]);
  // Whose run it is: the page's own, over and over, or the reader's.
  useEffect(() => {
    if (load !== "done") return;
    setJumps(mine ? [] : SHOWN);
    if (!mine) {
      game.current?.again(SHOWN, true);
      return;
    }
    game.current?.ready();
    screen.current?.focus({ preventScroll: true });
  }, [load, mine]);

  const close = () => {
    setMine(false);
    setJumps(SHOWN);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  /** A jump comes with the press, not when it is let go. */
  const pressed = () => {
    jumped.current = state === "running";
    if (jumped.current) game.current?.act();
  };
  const over = state === "hit" || state === "missed" || state === "finished";
  return (
    <div className="ui rooftop" id="rooftop" ref={box} data-mine={mine ? "" : undefined}>
      <div className="rooftop-screen">
        <img src="/art/rooftop.png" width="240" height="128" alt="" loading="lazy" />
        {wanted ? <canvas ref={canvas} data-on={load === "done" ? "" : undefined} /> : null}
        {mine && load !== "failed" ? (
          <button
            ref={screen}
            type="button"
            className="rooftop-tap"
            data-live={state === "running" || state === "replaying" ? "" : undefined}
            disabled={load !== "done"}
            aria-describedby="rooftop-help"
            onPointerDown={pressed}
            onKeyDown={(event) => {
              if (!event.repeat && (event.key === " " || event.key === "Enter")) pressed();
            }}
            onClick={() => {
              if (!jumped.current) game.current?.act();
              jumped.current = false;
            }}
          >
            <span className="ui-pill">
              {load === "waiting" ? "Loading…" : state === "replaying" ? "Your run" : LABELS[state]}
            </span>
          </button>
        ) : null}
        {mine ? (
          <p className={state === "ready" ? "rooftop-help" : "sr-only"} id="rooftop-help">
            Tap or press Space to jump. Stomp the demons and reach the flag.
          </p>
        ) : null}
      </div>
      <div className="rooftop-foot">
        <span className="rooftop-tape" aria-hidden="true">
          <span className="rooftop-head" ref={head} />
          {jumps.map((step) => (
            <i key={step} style={{ left: `${((step / LENGTH) * 100).toFixed(2)}%` }} />
          ))}
        </span>
        {mine ? (
          <>
            <p className="rooftop-said" role="status">
              {load === "failed"
                ? "The game couldn’t load. Close it and try again."
                : `${SAID[state] ?? ""}${coins} / ${COINS} coins`}
            </p>
            {state === "running" ? (
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => {
                  game.current?.pause();
                  screen.current?.focus();
                }}
              >
                Pause
              </button>
            ) : null}
            {over ? (
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => game.current?.again(jumps)}
              >
                <Glyph name="replay" />
                Watch it again
              </button>
            ) : null}
            <button type="button" className="btn btn-quiet" onClick={close}>
              Close game
            </button>
          </>
        ) : (
          <>
            <p className="rooftop-said">Played back from six jumps</p>
            <button
              type="button"
              ref={trigger}
              className="btn btn-quiet rooftop-play"
              onClick={() => setMine(true)}
            >
              Play Rooftop
            </button>
          </>
        )}
      </div>
    </div>
  );
}
