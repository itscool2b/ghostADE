import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

/** A clipboard that keeps what it was given, by either of its two ways in. */
function clipboard(write?: (items: readonly Item[]) => Promise<void>) {
  const taken: string[] = [];
  const own = {
    writeText: vi.fn(async (text: string) => {
      taken.push(text);
    }),
    ...(write ? { write: vi.fn(write) } : {}),
  };
  vi.stubGlobal("navigator", { clipboard: own });
  return { own, taken };
}

class Item {
  constructor(readonly parts: Readonly<Record<string, Promise<Blob>>>) {}
}

afterEach(() => vi.unstubAllGlobals());

describe("putting words on the clipboard", () => {
  it("writes words that are there as they are", async () => {
    const { own, taken } = clipboard();
    await copyText("inbox");
    expect(taken).toEqual(["inbox"]);
    expect(own.writeText).toHaveBeenCalledTimes(1);
  });

  it("promises words still on their way inside the press, before they are known", async () => {
    vi.stubGlobal("ClipboardItem", Item);
    let given: string | null = null;
    const { own, taken } = clipboard(async ([item]) => {
      given = (await (await (item as Item).parts["text/plain"])?.text()) ?? null;
    });
    let tell: (words: string) => void = () => {};
    const copying = copyText(
      new Promise<string>((done) => {
        tell = done;
      }),
    );
    // It was asked for at once, with nothing to give yet: later would be outside the press.
    expect(own.write).toHaveBeenCalledTimes(1);
    expect(given).toBeNull();
    tell("https://onghost.dev/mcp/k7m2-9qd4");
    await copying;
    expect(given).toBe("https://onghost.dev/mcp/k7m2-9qd4");
    expect(taken).toEqual([]);
  });

  it("falls back to the words themselves where a promise is not taken", async () => {
    vi.stubGlobal("ClipboardItem", Item);
    const { taken } = clipboard(async () => {
      throw new Error("NotAllowedError");
    });
    await copyText(Promise.resolve("later"));
    expect(taken).toEqual(["later"]);
    // And where the engine has no such item at all.
    vi.stubGlobal("ClipboardItem", undefined);
    const old = clipboard();
    await copyText(Promise.resolve("older"));
    expect(old.taken).toEqual(["older"]);
  });

  it("says why the words never came, and copies nothing", async () => {
    vi.stubGlobal("ClipboardItem", Item);
    const { taken } = clipboard(async ([item]) => {
      await (item as Item).parts["text/plain"];
    });
    await expect(
      copyText(Promise.reject(new Error("The relay cannot be reached."))),
    ).rejects.toThrow("The relay cannot be reached.");
    expect(taken).toEqual([]);
  });
});
