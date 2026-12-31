/**
 * `?late`: a fixture's answers come some milliseconds after they were asked for, as the app's do. A
 * fixture answers at once and so never shows what a page does in between; in the app the core takes
 * a frame or two and the site a fifth of a second (scripts/check-settings-navigation.mjs).
 * `?late=700`: the core takes that many milliseconds. `?late=held`: as long as the check needs that
 * looks at what stands there meanwhile (`window.lateAnswers`), for a slow computer can spend any
 * number of milliseconds on drawing that alone.
 */
import type { InstructionsApi } from "../lib/instructions";

const given = new URLSearchParams(location.search).get("late");
export const LATE = given !== null;

/** How long the core takes to answer, and the site. */
export const CORE_MS = Number(given) || 25;
export const SITE_MS = 220;

declare global {
  interface Window {
    lateAnswers?: {
      /** The core answers nothing that it is asked from now on, */
      readonly hold: () => void;
      /** until this: it lets go what was held first, up to the next `hold`. */
      readonly release: () => void;
    };
  }
}

const held: { readonly over: Promise<void>; readonly release: () => void }[] = [];
const hold = () => {
  let release = () => {};
  const over = new Promise<void>((done) => {
    release = done;
  });
  held.push({ over, release });
};
if (LATE) window.lateAnswers = { hold, release: () => held.shift()?.release() };
if (given === "held") hold();

/** An answer of the core is due, or with `ms` one that takes just that long. */
export const due = (ms?: number): Promise<void> =>
  (ms === undefined && held.at(-1)?.over) || new Promise((done) => setTimeout(done, ms ?? CORE_MS));

/** `api`, answering as late as the core, or `ms` later than it does. Without `?late` it is `api` itself. */
export function late<T extends object>(api: T, ms?: number): T {
  if (!LATE) return api;
  // One function a name, as the api has: an effect that names one runs again when it changes.
  const asked = new Map<string | symbol, unknown>();
  return new Proxy(api, {
    get(target, name) {
      if (asked.has(name)) return asked.get(name);
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      const answers = (...given: unknown[]) => {
        const answer: unknown = value.apply(target, given);
        if (!(answer instanceof Promise)) return answer;
        // A refusal comes as late: until then nobody has it to hear, which is no error of the page.
        answer.catch(() => {});
        return due(ms).then(() => answer);
      };
      asked.set(name, answers);
      return answers;
    },
  });
}

/** The Instructions page's services, with the one of "Rules from your chats" that stands in them. */
export const lateInstructions = (api: InstructionsApi): InstructionsApi =>
  late({ ...api, rules: late(api.rules) });
