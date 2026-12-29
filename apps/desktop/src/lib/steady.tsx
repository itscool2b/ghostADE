import { isValidElement, memo, type ReactNode, useInsertionEffect, useState } from "react";

type Call = (...args: readonly unknown[]) => unknown;
type Handful = Readonly<Record<string, unknown>>;

/**
 * Which part of a prop a component draws from, where that is less than all of it. The prop counts as
 * the same for as long as these do.
 */
export type Reads<Props> = {
  readonly [Name in keyof Props]?: (value: NonNullable<Props[Name]>) => readonly unknown[];
};

/** What a component calls back: `onStop`, `onToggle`. It never draws from one, only from its being there. */
const isCall = (name: string, value: unknown): value is Call =>
  typeof value === "function" && /^on[A-Z]/.test(name);

/**
 * A few settings handed over as one: `terminal={{ open, onToggle }}`. What has a method of its own
 * is a thing, such as the way to the core: it is told by its identity, and a copy of it is another
 * one (drafts are kept for the one they are read through, lib/composerDraft.ts).
 */
const isHandful = (value: unknown): value is Handful =>
  typeof value === "object" &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype &&
  !isValidElement(value) &&
  Object.entries(value).every(([key, part]) => typeof part !== "function" || isCall(key, part));

const sameList = (a: readonly unknown[] | undefined, b: readonly unknown[]): boolean =>
  a !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));

/** A component's props as they were first handed on, for as long as they say the same. */
export class Held<Props extends object> {
  /** What the calls go to: the props of the newest render that is on screen. */
  newest: Props;
  readonly #reads: Reads<Props>;
  readonly #calls = new Map<string, Call>();
  readonly #read = new Map<string, readonly unknown[]>();
  #handed: Handful = {};

  constructor(props: Props, reads: Reads<Props> = {}) {
    this.newest = props;
    this.#reads = reads;
  }

  hand(props: Props): Props {
    const next: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(props)) next[name] = this.#prop(name, value);
    this.#handed = next;
    return next as Props;
  }

  #prop(name: string, value: unknown): unknown {
    if (isCall(name, value)) return this.#call(name);
    const before = this.#handed[name];
    const reads = this.#reads[name as keyof Props] as
      | ((value: unknown) => readonly unknown[])
      | undefined;
    if (reads && value !== null && value !== undefined) {
      const read = reads(value);
      const same = before !== null && before !== undefined && sameList(this.#read.get(name), read);
      this.#read.set(name, read);
      return same ? before : value;
    }
    if (!isHandful(value)) return value;
    const calls = Object.keys(value).filter((key) => isCall(key, value[key]));
    const inner =
      calls.length === 0
        ? value
        : { ...value, ...Object.fromEntries(calls.map((key) => [key, this.#call(name, key)])) };
    const same =
      isHandful(before) &&
      sameList(Object.keys(before), Object.keys(inner)) &&
      sameList(Object.values(before), Object.values(inner));
    return same ? before : inner;
  }

  /** One function for good, which calls what the prop is by then. */
  #call(name: string, key?: string): Call {
    const id = key === undefined ? name : `${name}.${key}`;
    const known = this.#calls.get(id);
    if (known) return known;
    const call: Call = (...args) => {
      const prop = (this.newest as Handful)[name];
      const run = key === undefined ? prop : (prop as Handful | undefined)?.[key];
      return typeof run === "function" ? run(...args) : undefined;
    };
    this.#calls.set(id, call);
    return call;
  }
}

/**
 * A component drawn again only when what it shows has changed.
 *
 * Whoever draws it writes its handlers where they are used, so each is a new function every time,
 * and `memo` takes that for a change: with every piece of a streamed answer the header, the message
 * box and all their menus were drawn again (December 2026). Here a handler, a prop called `onSomething`,
 * counts as the same however often it is written anew, and a call goes to the newest one. A handful
 * of settings is compared by what it holds. Anything else is a change when it is another value, and
 * is handed on as it is: a thing with methods, an element, a list or a function that says what to
 * draw keeps its identity where it is made (`useMemo`), or this does nothing for it.
 */
export function steady<Props extends object>(
  Component: (props: Props) => ReactNode,
  reads?: Reads<Props>,
): (props: Props) => ReactNode {
  const Still = memo(Component);
  function Steady(props: Props) {
    const [held] = useState(() => new Held(props, reads));
    // Before the effects of what it draws, which may call back at once.
    useInsertionEffect(() => {
      held.newest = props;
    });
    return <Still {...held.hand(props)} />;
  }
  Steady.displayName = `Steady(${Component.name})`;
  return Steady;
}
