/** A while of `ms`, for something that goes on by itself. It is called off with the signal. */
export const pause = (ms: number, over: AbortSignal) =>
  new Promise<void>((next, stop) => {
    if (over.aborted) return stop(over.reason);
    const off = () => {
      clearTimeout(timer);
      stop(over.reason);
    };
    const timer = setTimeout(() => {
      over.removeEventListener("abort", off);
      next();
    }, ms);
    over.addEventListener("abort", off, { once: true });
  });
