import { afterEach, describe, expect, it, vi } from "vitest";
import { terminalFonts } from "../lib/terminalFont";
import { createXterm, loadXterm } from "./xterm";

const appearance = vi.hoisted(() => ({ change: () => {}, unsubscribe: vi.fn() }));
vi.mock("../lib/appearance", () => ({
  subscribeAppearance: (listener: () => void) => {
    appearance.change = listener;
    return appearance.unsubscribe;
  },
}));

vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/** The box a terminal is opened in, and the element that box is put into. */
const box = {
  className: "",
  remove: vi.fn(),
  getClientRects: vi.fn(() => [{}]),
  // No canvas: xterm keeps its own renderer where there is no WebGL.
  querySelector: () => null,
};
const well = { append: vi.fn() };
const createElement = () => box;

/** A terminal opened with what there is, ninety columns wide whatever it measures. */
const terminal = () => {
  const modules = {
    Terminal: class {
      constructor(readonly options: Record<string, unknown>) {}
      parser = { registerOscHandler: () => ({ dispose: vi.fn() }) };
      attachCustomKeyEventHandler = vi.fn();
      onKey = () => ({ dispose: vi.fn() });
      loadAddon = vi.fn();
      open = vi.fn();
      resize = vi.fn();
      clearTextureAtlas = vi.fn();
      dispose = vi.fn();
    },
    FitAddon: class {
      proposeDimensions = () => ({ cols: 90, rows: 9 });
    },
    WebglAddon: class {
      onContextLoss() {}
    },
  } as unknown as Parameters<typeof createXterm>[0];
  return createXterm(modules, well as unknown as HTMLElement, { inputLabel: "Terminal" });
};

describe("terminal appearance", () => {
  it("updates existing and detached terminal views without replacing their buffers or sessions", () => {
    const root = {};
    let colors: Record<string, string> = {
      "--g-terminal-bg": "#141516",
      "--g-terminal-fg": "#d4d4d4",
    };
    vi.stubGlobal("document", { documentElement: root, createElement });
    vi.stubGlobal("getComputedStyle", (element: unknown) => {
      expect(element).toBe(root);
      return { getPropertyValue: (name: string) => colors[name] ?? "" };
    });
    const dispose = vi.fn();
    const buffer = { active: { cursorY: 37 } };
    const Terminal = vi.fn(
      class {
        constructor(readonly options: Record<string, unknown>) {}
        buffer = buffer;
        parser = { registerOscHandler: () => ({ dispose: vi.fn() }) };
        attachCustomKeyEventHandler = vi.fn();
        onKey = () => ({ dispose: vi.fn() });
        loadAddon = vi.fn();
        open = vi.fn();
        resize = vi.fn();
        dispose = dispose;
      },
    );
    const modules = {
      Terminal,
      FitAddon: class {
        proposeDimensions() {
          return undefined;
        }
      },
      WebglAddon: class {
        onContextLoss() {}
      },
    } as unknown as Parameters<typeof createXterm>[0];
    const view = createXterm(modules, well as unknown as HTMLElement, { inputLabel: "Terminal" });
    // Fitted to a box of its own: xterm counts the padding of the one it is opened in as room.
    expect(well.append).toHaveBeenCalledExactlyOnceWith(box);
    expect(view.term.open).toHaveBeenCalledExactlyOnceWith(box);
    expect(box.className).toBe("xterm-host");
    colors = {
      "--g-terminal-bg": "#f4f4f5",
      "--g-terminal-fg": "#24292f",
      "--g-ansi-red": "#b42318",
    };
    appearance.change();
    expect(Terminal).toHaveBeenCalledTimes(1);
    expect(view.term.buffer).toBe(buffer);
    expect(view.term.options.theme).toMatchObject({
      background: "#f4f4f5",
      foreground: "#24292f",
      red: "#b42318",
    });
    expect(Terminal).toHaveBeenCalledTimes(1);
    expect(view.term.buffer).toBe(buffer);
    expect(dispose).not.toHaveBeenCalled();
    expect(box.remove).not.toHaveBeenCalled();
    view.dispose();
    expect(box.remove).toHaveBeenCalledOnce();
    expect(appearance.unsubscribe).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });
});

describe("the size of a terminal", () => {
  it("stays what it was while the terminal has no box, and is taken again as it shows", () => {
    vi.stubGlobal("document", { documentElement: {}, createElement });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    const view = terminal();
    // Behind Settings the width of its box reads "100%", and xterm's fit makes 12 columns of that.
    box.getClientRects.mockReturnValueOnce([]);
    view.fit();
    expect(view.term.resize).not.toHaveBeenCalled();
    view.fit();
    expect(view.term.resize).toHaveBeenCalledExactlyOnceWith(90, 9);
    view.dispose();
  });
});

/** A promise the test resolves itself. */
function later<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("the font a terminal draws with", () => {
  /** A page whose faces are here or not, as `here` says, and arrive when `face` resolves. */
  const page = (here: () => boolean, status: FontFaceSetLoadStatus = "loaded") => {
    const face = later<void>();
    const load = vi.fn((_font: string) => face.promise);
    vi.stubGlobal("document", {
      documentElement: {},
      createElement,
      fonts: { status, check: here, load },
    });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    return { face, load };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("is known and here before the terminal opens and measures its cells", async () => {
    const system = later<null>();
    vi.spyOn(terminalFonts, "load").mockReturnValue(system.promise);
    const { face, load } = page(() => false);
    const opened = vi.fn();
    const opening = loadXterm("shell").then(opened);
    await settle();
    expect(load).not.toHaveBeenCalled();
    system.resolve(null);
    await settle();
    expect(load).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Geist Mono Variable"));
    expect(opened).not.toHaveBeenCalled();
    face.resolve();
    await opening;
    expect(opened).toHaveBeenCalledOnce();
  });

  it("is not asked for again when its faces are here", async () => {
    vi.spyOn(terminalFonts, "load").mockResolvedValue(null);
    const { load } = page(() => true);
    await loadXterm("chat");
    expect(load).not.toHaveBeenCalled();
  });

  it("is waited for where the page says it is here while it still loads, as WebKit does", async () => {
    vi.spyOn(terminalFonts, "load").mockResolvedValue(null);
    const { face, load } = page(() => true, "loading");
    const opened = vi.fn();
    const opening = loadXterm("chat").then(opened);
    await settle();
    expect(load).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
    face.resolve();
    await opening;
    expect(opened).toHaveBeenCalledOnce();
  });

  it("keeps a terminal waiting for a second at most", async () => {
    // Whatever xterm itself takes to load is behind us: only the font is missing.
    vi.spyOn(terminalFonts, "load").mockResolvedValueOnce(null);
    page(() => true);
    await loadXterm("tool");
    vi.useFakeTimers();
    vi.spyOn(terminalFonts, "load").mockReturnValue(new Promise(() => {}));
    const opened = vi.fn();
    void loadXterm("tool").then(opened);
    await vi.advanceTimersByTimeAsync(999);
    expect(opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveBeenCalledOnce();
  });

  it("is measured again when its face outlasted the wait, and not after the terminal closed", async () => {
    const { face } = page(() => false);
    const open = terminal();
    const closed = terminal();
    const { fontFamily } = open.term.options;
    const families: unknown[] = [];
    Object.defineProperty(open.term.options, "fontFamily", {
      get: () => families.at(-1) ?? fontFamily,
      set: (family) => families.push(family),
    });
    closed.dispose();
    await settle();
    expect(open.term.resize).not.toHaveBeenCalled();
    face.resolve();
    await settle();
    // Another value and back: that is what makes xterm measure.
    expect(families).toHaveLength(2);
    expect(families[0]).not.toBe(fontFamily);
    expect(families[1]).toBe(fontFamily);
    expect(open.term.clearTextureAtlas).toHaveBeenCalledOnce();
    expect(open.term.resize).toHaveBeenCalledExactlyOnceWith(90, 9);
    expect(closed.term.resize).not.toHaveBeenCalled();
    open.dispose();
  });

  it("changes in an open terminal once the new face is here, and not after it closed", async () => {
    const { face, load } = page(() => false);
    const open = terminal();
    const closed = terminal();
    const before = open.term.options.fontSize;
    vi.spyOn(terminalFonts, "resolve").mockReturnValue({
      fontFamily: '"Cascadia Mono", monospace',
      fontSize: 16,
      lineHeight: 1.2,
    });
    terminalFonts.set({ font: "system", size: 16 });
    closed.dispose();
    expect(load).toHaveBeenCalledWith('16px "Cascadia Mono", monospace');
    expect(open.term.options.fontSize).toBe(before);
    expect(open.term.resize).not.toHaveBeenCalled();
    face.resolve();
    await settle();
    expect(open.term.options).toMatchObject({
      fontFamily: '"Cascadia Mono", monospace',
      fontSize: 16,
      lineHeight: 1.2,
    });
    expect(open.term.resize).toHaveBeenCalledExactlyOnceWith(90, 9);
    expect(closed.term.options.fontSize).toBe(before);
    open.dispose();
  });
});
