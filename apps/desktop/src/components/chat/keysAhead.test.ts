import { describe, expect, it } from "vitest";
import { keyAhead } from "./keysAhead";

type Key = Parameters<typeof keyAhead>[0];

const inside = (...places: string[]) =>
  ({
    closest: (what: string) => (places.includes(what) ? {} : null),
  }) as unknown as EventTarget;
const PANE = inside(".chat-main");
const FIELD = inside("[data-typing-ahead]");
const SIDEBAR = inside();

/** A key as it goes down in the field that waits for the next message box, or somewhere else. */
const key = (key: string, more: Partial<Key> = {}): Key => ({
  key,
  code: "",
  keyCode: 0,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  target: FIELD,
  ...more,
});
const ctrl = { ctrlKey: true };
const altGr = { ctrlKey: true, altKey: true };

describe("a key pressed while a chat is on its way", () => {
  it.each([
    ["a letter", key("a")],
    ["a space", key(" ")],
    ["a letter AltGr writes", key("@", altGr)],
    ["one that Option writes", key("@", { altKey: true })],
    ["a face", key("👻")],
    ["an accent before its letter", key("Dead")],
    ["an input method's key", key("Process", { keyCode: 229 })],
    ["a key within its word", key("a", { isComposing: true })],
    ["Enter within its word", key("Enter", { isComposing: true })],
    ["the same as a Mac tells of it", key("Enter", { keyCode: 229 })],
    ["Backspace", key("Backspace")],
    ["a word taken away", key("Backspace", ctrl)],
    ["a second line", key("Enter", { shiftKey: true })],
    ["an arrow", key("ArrowLeft")],
    ["a paste", key("v", ctrl)],
    ["a paste on a Mac", key("v", { metaKey: true })],
    ["what was written, taken back", key("z", ctrl)],
  ] as const)("goes into the field out of sight: %s", (_, event) => {
    expect(keyAhead(event)).toBe("passes");
  });

  it.each([
    ["Enter, which would send", key("Enter"), "waits"],
    ["Enter with Ctrl, which sends too", key("Enter", ctrl), "waits"],
    ["the same with Shift", key("Enter", { ...ctrl, shiftKey: true }), "waits"],
    ["Tab, out of the field", key("Tab"), "waits"],
    ["Ctrl+J, a pane's shortcut", key("j", ctrl), "brings"],
    ["Cmd+F", key("f", { metaKey: true }), "brings"],
    ["another chat's number", key("3", ctrl), "passes"],
    ["the same where digits need Shift", key("é", { ...ctrl, code: "Digit2" }), "passes"],
    ["Ctrl by itself", key("Control", ctrl), "passes"],
    ["Escape, which closes what is open", key("Escape"), "passes"],
  ] as const)("from the field: %s", (_, event, what) => {
    expect(keyAhead(event)).toBe(what);
  });

  it.each([
    ["Enter on a button of the chat that leaves", key("Enter", { target: PANE }), "waits"],
    ["a space there", key(" ", { target: PANE }), "waits"],
    ["Ctrl+V there", key("v", { ...ctrl, target: PANE }), "brings"],
    ["Enter on a row of the sidebar", key("Enter", { target: SIDEBAR }), "passes"],
    ["a letter in the sidebar's search", key("a", { target: SIDEBAR }), "passes"],
    ["Ctrl+J from the sidebar", key("j", { ...ctrl, target: SIDEBAR }), "brings"],
    ["a letter with the keyboard nowhere", key("a", { target: null }), "passes"],
  ] as const)("from elsewhere: %s", (_, event, what) => {
    expect(keyAhead(event)).toBe(what);
  });
});
