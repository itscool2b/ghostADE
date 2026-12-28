import { describe, expect, it } from "vitest";
import { keepRingsForKeys } from "./quietFocus";

type Listener = (event: { target?: unknown; stopImmediatePropagation: () => void }) => void;

/** A window whose engine shows a ring on whatever a script focuses, as WebKit's does. */
function page() {
  const listeners = new Map<string, Listener[]>();
  const heard: string[] = [];
  const emit = (type: string, target?: unknown) => {
    let stopped = false;
    for (const listener of listeners.get(type) ?? [])
      if (!stopped) listener({ target, stopImmediatePropagation: () => (stopped = true) });
    if (!stopped) heard.push(type);
  };
  const element = (field = false) => {
    const node = {
      ringed: false,
      matches: (selector: string) => (selector === ":focus-visible" ? node.ringed : field),
      focus(options: FocusOptions = {}) {
        node.ringed = options.focusVisible !== false;
        for (const type of ["focus", "focusin"]) emit(type, node);
      },
      blur() {
        node.ringed = false;
        for (const type of ["blur", "focusout"]) emit(type, node);
      },
    };
    return node;
  };
  keepRingsForKeys({
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
  } as unknown as Window);
  return { emit, element, heard };
}

describe("a focus the page gives by itself", () => {
  it("has no ring after a press, and nobody hears that it was given twice", () => {
    const { emit, element, heard } = page();
    const control = element();
    emit("pointerdown");
    control.focus();
    expect(control.ringed).toBe(false);
    expect(heard).toEqual(["pointerdown", "focus", "focusin"]);
  });

  it("keeps its ring after a key, and before anything was pressed", () => {
    const { emit, element } = page();
    const control = element();
    control.focus();
    expect(control.ringed).toBe(true);
    emit("pointerdown");
    emit("keydown");
    control.focus();
    expect(control.ringed).toBe(true);
  });

  it("shows in a field however it was reached", () => {
    const { emit, element } = page();
    const field = element(true);
    emit("pointerdown");
    field.focus();
    expect(field.ringed).toBe(true);
  });
});
