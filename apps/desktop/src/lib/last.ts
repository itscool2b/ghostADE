/**
 * What was last read of a few things, by name. What a person opens again starts from what it showed
 * and is read again behind that, so it is whole in its first frame. Kept for as long as the window is
 * open, and apart for every source (the app has one, a check brings its own).
 */
export class Last<T> {
  readonly #kept = new WeakMap<object, Map<string, T>>();

  constructor(private readonly most: number) {}

  get(source: object, name: string): T | undefined {
    return this.#kept.get(source)?.get(name);
  }

  set(source: object, name: string, value: T): void {
    const kept = this.#kept.get(source) ?? new Map<string, T>();
    this.#kept.set(source, kept);
    kept.delete(name);
    kept.set(name, value);
    // The one set longest ago goes first.
    for (const oldest of kept.keys()) {
      if (kept.size <= this.most) break;
      kept.delete(oldest);
    }
  }

  forget(source: object, name: string): void {
    this.#kept.get(source)?.delete(name);
  }
}
