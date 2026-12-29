/**
 * One requestAnimationFrame loop shared by what moves with every frame, the ghosts and the tour: a
 * screen full of them costs one browser frame callback, and an empty clock schedules no browser
 * work at all. What moves in steps takes the step clock below.
 */
export interface FrameHost {
  request(callback: (time: number) => void): number;
  cancel(id: number): void;
}

export interface FrameClock {
  /** Calls `listener` with the frame time on every frame until the returned function runs. */
  subscribe(listener: (time: number) => void): () => void;
}

export function createFrameClock(host: FrameHost): FrameClock {
  const listeners = new Set<(time: number) => void>();
  let frame: number | null = null;
  let flushing = false;
  const schedule = (): void => {
    if (frame === null && listeners.size > 0 && !flushing) frame = host.request(tick);
  };
  const tick = (time: number): void => {
    frame = null;
    flushing = true;
    try {
      for (const listener of [...listeners]) {
        if (listeners.has(listener)) listener(time);
      }
    } finally {
      flushing = false;
      schedule();
    }
  };
  return {
    subscribe(listener: (time: number) => void): () => void {
      listeners.add(listener);
      schedule();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && frame !== null) {
          host.cancel(frame);
          frame = null;
        }
      };
    },
  };
}

export interface StepHost extends FrameHost {
  now(): number;
  wait(callback: () => void, ms: number): number;
  leave(id: number): void;
}

export interface StepClock {
  /**
   * Calls `listener` as each step of `ms` begins, with its number, until the returned function
   * runs. Steps are counted from the page's start: everything of one pace moves at once.
   */
  subscribe(ms: number, listener: (step: number) => void): () => void;
}

interface Pace {
  readonly listeners: Set<(step: number) => void>;
  step: number;
  timer: number | null;
  frame: number | null;
}

/**
 * For what moves in steps. A loop of frames asks the browser for sixty of them a second, each of
 * which it styles, paints and hands on, and a light that moves ten times a second changes something
 * in ten: a small mark at work kept the whole page busy for as long as an agent was (December 2026).
 * This asks for the one frame in which a step begins, and for none between.
 */
export function createStepClock(host: StepHost): StepClock {
  const paces = new Map<number, Pace>();
  const schedule = (ms: number, pace: Pace): void => {
    if (pace.timer !== null || pace.frame !== null || pace.listeners.size === 0) return;
    pace.timer = host.wait(
      () => {
        pace.timer = null;
        pace.frame = host.request(() => {
          pace.frame = null;
          const step = Math.floor(host.now() / ms);
          // A timer may be a little early: it is asked again for the rest.
          if (step !== pace.step) {
            pace.step = step;
            for (const listener of [...pace.listeners])
              if (pace.listeners.has(listener)) listener(step);
          }
          schedule(ms, pace);
        });
      },
      ms - (host.now() % ms),
    );
  };
  return {
    subscribe(ms, listener) {
      const pace: Pace = paces.get(ms) ?? {
        listeners: new Set(),
        step: -1,
        timer: null,
        frame: null,
      };
      paces.set(ms, pace);
      pace.listeners.add(listener);
      schedule(ms, pace);
      return () => {
        pace.listeners.delete(listener);
        if (pace.listeners.size > 0) return;
        if (pace.timer !== null) host.leave(pace.timer);
        if (pace.frame !== null) host.cancel(pace.frame);
        pace.timer = null;
        pace.frame = null;
        paces.delete(ms);
      };
    },
  };
}

let browserSteps: StepClock | undefined;

/** The page's shared step clock. As the frame clock, only from a mounted effect. */
export function stepClock(): StepClock {
  browserSteps ??= createStepClock({
    request: (callback) => window.requestAnimationFrame(callback),
    cancel: (id) => window.cancelAnimationFrame(id),
    now: () => performance.now(),
    wait: (callback, ms) => window.setTimeout(callback, ms),
    leave: (id) => window.clearTimeout(id),
  });
  return browserSteps;
}

let browserClock: FrameClock | undefined;

/** The browser's shared clock. Call it only from a mounted effect: server rendering has no window. */
export function frameClock(): FrameClock {
  browserClock ??= createFrameClock({
    request: (callback) => window.requestAnimationFrame(callback),
    cancel: (id) => window.cancelAnimationFrame(id),
  });
  return browserClock;
}
