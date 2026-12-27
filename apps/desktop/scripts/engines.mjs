/**
 * The browsers the checks run in. A check asks here for them, never Playwright itself, so that what
 * it finds does not depend on the computer it runs on.
 *
 * - `CHECK_ENGINES` (a list with commas) says which engines a check goes through, both by default. The
 *   runner (browser-checks.mjs) gives each check one, so a machine does one engine's half of it. A
 *   name that is not known is refused: a slip must not quietly check nothing.
 * - Chromium is the engine of the Windows app, and CI runs it on Linux, where it is a different
 *   browser in two ways: it rounds the width of every letter to a whole pixel (hinting), so a line
 *   that fits everywhere else breaks there, and it says that it is on Linux, where the app offers
 *   other things. There it starts without the first and says Windows. Playwright's WebKit says that
 *   it is on a Mac wherever it runs, which is what it stands for.
 */
import { firefox, chromium as linuxChromium, webkit } from "playwright";

const ENGINES = ["chromium", "webkit"];

/** The engines this run goes through, as an `--engines` option takes them. */
export function engineList(asked = process.env.CHECK_ENGINES) {
  const names = asked
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (!names?.length) return ENGINES.join(",");
  for (const name of names)
    if (!ENGINES.includes(name))
      throw new Error(`CHECK_ENGINES takes ${ENGINES.join(" and ")}, not ${name}`);
  return ENGINES.filter((name) => names.includes(name)).join(",");
}

const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

/** Chromium's own launcher, or on Linux one that starts it as it is on Windows. */
export function asOnWindows(engine, platform = process.platform) {
  if (platform !== "linux") return engine;
  return Object.create(engine, {
    launch: {
      value: (options = {}) =>
        engine.launch({
          ...options,
          args: ["--font-render-hinting=none", `--user-agent=${WINDOWS}`, ...(options.args ?? [])],
        }),
    },
  });
}

const chromium = asOnWindows(linuxChromium);

export { chromium, firefox, webkit };

/** The engines of this run with their launchers: `for (const [engine, launcher] of checkEngines())`. */
export function checkEngines() {
  return engineList()
    .split(",")
    .map((name) => [name, { chromium, webkit }[name]]);
}
