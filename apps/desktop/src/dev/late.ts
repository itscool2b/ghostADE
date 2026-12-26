/**
 * `?late`: a fixture's answers come some milliseconds after they were asked for, as the app's do. A
 * fixture answers at once and so never shows what a page does in between; in the app the core takes
 * a frame or two and the site a fifth of a second (scripts/check-settings-navigation.mjs).
 * `?late=700`: the core takes that many milliseconds.
 */
const given = new URLSearchParams(location.search).get("late");
export const LATE = given !== null;

/** How long the core takes to answer, and the site. */
export const CORE_MS = Number(given) || 25;
export const SITE_MS = 220;

/** `api`, answering `ms` later than it does. Without `?late` it is `api` itself. */
export function late<T extends object>(api: T, ms = CORE_MS): T {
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
        return new Promise((done) => setTimeout(() => done(answer), ms));
      };
      asked.set(name, answers);
      return answers;
    },
  });
}
