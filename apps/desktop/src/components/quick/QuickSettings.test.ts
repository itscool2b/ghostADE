import { expect, test } from "vitest";
import { keysOf } from "./QuickSettings";

const key = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code: "KeyC" };
test("single letters, AltGr and everyday editing commands cannot become global keys", () => {
  for (const mac of [true, false]) {
    for (const chord of [
      {},
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true, ctrlKey: true },
      { altKey: true, shiftKey: true, ctrlKey: true },
    ]) {
      expect(keysOf({ ...key, ...chord }, mac)).toBeNull();
    }
  }
});
test("the suggested keys and custom letter shortcuts survive recording", () => {
  const space = { ...key, altKey: true, code: "Space" };
  expect(keysOf(space, true)).toBe("Alt+Space");
  expect(keysOf(space, false)).toBeNull();
  expect(keysOf({ ...space, ctrlKey: true }, false)).toBe("Ctrl+Alt+Space");
  expect(keysOf({ ...key, ctrlKey: true, shiftKey: true }, false)).toBe("Ctrl+Shift+C");
  expect(keysOf({ ...key, metaKey: true, shiftKey: true }, true)).toBe("Command+Shift+C");
});
