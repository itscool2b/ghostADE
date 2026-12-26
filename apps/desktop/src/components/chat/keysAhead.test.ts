import { describe, expect, it } from "vitest";
import { keyAhead, typedAhead } from "./keysAhead";

type Key = Parameters<typeof keyAhead>[0];

/** A key as it goes down in the message box of the chat that leaves, unless `more` says where. */
const key = (key: string, more: Partial<Key> = {}): Key => ({
  key,
  code: "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  target: IN_PANE,
  ...more,
});
const place = (pane: boolean) =>
  ({
    closest: (what: string) => (pane && what === ".chat-main" ? {} : null),
  }) as unknown as EventTarget | null;
const IN_PANE = place(true);
const IN_SIDEBAR = place(false);
const ctrl = { ctrlKey: true };
const altGr = { ctrlKey: true, altKey: true };

describe("a key pressed while a chat is on its way", () => {
  it.each([
    ["a letter", key("a"), "waits"],
    ["a letter AltGr writes", key("@", altGr), "waits"],
    ["a face", key("👻"), "waits"],
    ["Enter", key("Enter"), "waits"],
    ["Enter with Ctrl, which sends too", key("Enter", ctrl), "waits"],
    ["Backspace", key("Backspace"), "waits"],
    ["Tab", key("Tab"), "waits"],
    ["Ctrl+J, a pane's shortcut", key("j", ctrl), "brings"],
    ["Cmd+F", key("f", { metaKey: true }), "brings"],
    ["Ctrl+V, for the box that comes", key("v", ctrl), "brings"],
    ["an input method's key", key("Process"), "brings"],
    ["a key within its word", key("a", { isComposing: true }), "brings"],
    ["another chat's number", key("3", ctrl), "passes"],
    ["the same where digits need Shift", key("é", { ...ctrl, code: "Digit2" }), "passes"],
    ["Ctrl by itself", key("Control", ctrl), "passes"],
    ["Escape, which closes what is open", key("Escape"), "passes"],
    ["Enter on a row of the sidebar", key("Enter", { target: IN_SIDEBAR }), "passes"],
    ["a letter in the sidebar's search", key("a", { target: IN_SIDEBAR }), "passes"],
    ["Ctrl+J from the sidebar", key("j", { ...ctrl, target: IN_SIDEBAR }), "brings"],
    ["a letter with the keyboard nowhere", key("a", { target: null }), "passes"],
  ] as const)("%s", (_, event, what) => {
    expect(keyAhead(event)).toBe(what);
  });

  it.each([
    ["a letter", key("a"), "waits"],
    ["a space", key(" "), "waits"],
    ["Backspace", key("Backspace"), "waits"],
    ["Enter, which sends nothing yet", key("Enter"), "passes"],
    ["Tab, the way out", key("Tab"), "passes"],
    ["PageDown", key("PageDown"), "passes"],
    ["Escape", key("Escape"), "passes"],
    ["Shift by itself", key("Shift"), "passes"],
    ["Ctrl+V", key("v", ctrl), "brings"],
  ] as const)("with the keyboard waiting for a box, on nothing: %s", (_, event, what) => {
    expect(keyAhead({ ...event, target: null }, true)).toBe(what);
  });

  it("is kept if it writes, as the box that comes would have it", () => {
    const keys = ["a", "b", "👻", "Backspace", "Enter", "ArrowLeft", "Shift", "C"];
    expect(keys.reduce((typed, name) => typedAhead(typed, key(name)), "")).toBe("abC");
    expect(typedAhead("me", key("@", altGr))).toBe("me@");
    expect(typedAhead("", key("Backspace"))).toBe("");
  });
});
