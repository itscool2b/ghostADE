/**
 * Whether two plain values say the same: what JSON can hold, and the maps and sets a store keeps
 * such values in. Anything else (a function, a class of our own) is the same only as itself.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, index) => sameData(value, b[index]));
  if (a instanceof Map && b instanceof Map)
    return (
      a.size === b.size && [...a].every(([key, value]) => b.has(key) && sameData(value, b.get(key)))
    );
  if (a instanceof Set && b instanceof Set)
    return a.size === b.size && [...a].every((value) => b.has(value));
  if (Object.getPrototypeOf(a) !== Object.prototype) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameData(left[key], right[key]))
  );
}

/**
 * `before` where `now` says the same. What an answer repeats then keeps its identity, and nothing
 * that shows it is drawn again.
 */
export function keep<T>(before: T, now: T): T {
  return sameData(before, now) ? before : now;
}

/** The same for a list whose parts have names: each keeps its own identity, and the list when all do. */
export function keepEach<T>(
  before: readonly T[] | null,
  now: readonly T[],
  name: (one: T) => string,
): readonly T[] {
  if (before === null) return now;
  const held = new Map(before.map((one) => [name(one), one]));
  const next = now.map((one) => {
    const known = held.get(name(one));
    return known === undefined ? one : keep(known, one);
  });
  return next.length === before.length && next.every((one, index) => one === before[index])
    ? before
    : next;
}
