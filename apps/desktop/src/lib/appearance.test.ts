import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppearanceController, isAppearance, isTheme } from "./appearance";

// A page that draws at once: what holds it still for a change of look (turn.ts) reads and waits on it.
beforeEach(() => {
  vi.stubGlobal("getComputedStyle", () => ({}));
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => draw());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** What the root wears, whether or not the page is still held for it. */
function worn({ dataset }: { dataset: Record<string, string> }) {
  const { turning: _held, ...look } = dataset;
  return look;
}

/** Rounds of the timers the wait for a paint is made of here: never too short on a busy machine. */
const rest = async () => {
  for (let round = 0; round < 10; round += 1) await new Promise((next) => setTimeout(next, 0));
};

function system(dark: boolean) {
  const target = Object.assign(new EventTarget(), { matches: dark });
  return {
    media: target as unknown as MediaQueryList,
    change: (next: boolean) => {
      target.matches = next;
      target.dispatchEvent(new Event("change"));
    },
  };
}

describe("appearance preferences", () => {
  it("uses preview overrides before rendering, persists an explicit preview change and rejects stale snapshots", async () => {
    vi.resetModules();
    vi.stubEnv("DEV", true);
    const os = system(false);
    const localStorage = { getItem: vi.fn(() => "light"), setItem: vi.fn() };
    const root = { dataset: {}, style: {} };
    vi.stubGlobal("window", {
      location: { search: "?preview=settings&theme=dark" },
      localStorage,
      matchMedia: () => os.media,
    });
    vi.stubGlobal("document", { documentElement: root });
    const appearance = await import("./appearance");
    appearance.initializeAppearance();
    expect(root).toEqual({
      dataset: { theme: "dark", textSize: "comfortable" },
      style: { colorScheme: "dark" },
    });
    appearance.applySetupAppearance({ revision: 4, appearance: "light" });
    appearance.applySetupAppearance({ revision: 3, appearance: "dark" });
    expect(appearance.getAppearancePreference()).toBe("light");
    expect(localStorage.setItem).toHaveBeenCalledWith("auracode.preview.appearance", "light");
  });

  it("never restores or persists another profile's appearance through browser storage", async () => {
    vi.resetModules();
    const os = system(false);
    const localStorage = { getItem: vi.fn(() => "dark"), setItem: vi.fn() };
    const root = { dataset: {}, style: {} };
    vi.stubGlobal("window", { location: { search: "" }, localStorage, matchMedia: () => os.media });
    vi.stubGlobal("document", { documentElement: root });
    const appearance = await import("./appearance");
    appearance.initializeAppearance();
    expect(appearance.getAppearancePreference()).toBe("system");
    // The first frame wears the default theme, Ghost, before the profile answers: Ghost is the
    // base palette, so it names none.
    expect(worn(root)).toEqual({ theme: "light", textSize: "comfortable" });
    appearance.applySetupAppearance({ revision: 0, appearance: "dark" });
    expect(worn(root)).toEqual({ theme: "dark", textSize: "comfortable" });
    expect(localStorage.getItem).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });
  it("applies the saved theme as a palette beside the appearance, Ghost as none, and ignores stale snapshots", async () => {
    vi.resetModules();
    const os = system(true);
    const localStorage = { getItem: vi.fn(() => "claude"), setItem: vi.fn() };
    const root: { dataset: Record<string, string>; style: object } = { dataset: {}, style: {} };
    vi.stubGlobal("window", { location: { search: "" }, localStorage, matchMedia: () => os.media });
    vi.stubGlobal("document", { documentElement: root });
    const appearance = await import("./appearance");
    const seen: string[] = [];
    appearance.subscribeTheme(() => seen.push(appearance.getThemePreference()));
    // Production starts on the default, Ghost, and never reads a theme from storage.
    expect(appearance.getThemePreference()).toBe("aura");
    expect(worn(root)).toEqual({ theme: "dark", textSize: "comfortable" });
    appearance.applySetupAppearance({ revision: 2, appearance: "light", theme: "grok" });
    expect(worn(root)).toEqual({ theme: "light", palette: "grok", textSize: "comfortable" });
    appearance.applySetupAppearance({ revision: 1, appearance: "dark", theme: "codex" });
    expect(worn(root)).toEqual({ theme: "light", palette: "grok", textSize: "comfortable" });
    // A theme this build lacks, or none at all, reads as the default.
    appearance.applySetupAppearance({
      revision: 3,
      appearance: "light",
      theme: "future_agent" as never,
    });
    expect(worn(root)).toEqual({ theme: "light", textSize: "comfortable" });
    appearance.setThemePreference("oh_my_pi");
    expect(root.dataset.palette).toBe("oh_my_pi");
    appearance.applySetupAppearance({ revision: 4, appearance: "system" });
    expect(worn(root)).toEqual({ theme: "dark", textSize: "comfortable" });
    // A saved agent theme is kept, and names its palette.
    appearance.applySetupAppearance({ revision: 5, appearance: "system", theme: "claude" });
    expect(worn(root)).toEqual({ theme: "dark", palette: "claude", textSize: "comfortable" });
    expect(seen).toEqual(["grok", "aura", "oh_my_pi", "aura", "claude"]);
    expect(appearance.getResolvedAppearance()).toBe("dark");
    expect(localStorage.getItem).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("tells the window of a look that is light, System's too, and never of a dark one", async () => {
    vi.resetModules();
    const os = system(false);
    const invoke = vi.fn(async (_command: string) => null);
    vi.stubGlobal("requestAnimationFrame", (paint: () => void) => setTimeout(paint, 0));
    vi.stubGlobal("window", {
      location: { search: "" },
      matchMedia: () => os.media,
      __TAURI_INTERNALS__: { invoke },
    });
    vi.stubGlobal("document", { documentElement: { dataset: {}, style: {} } });
    const { setLook } = await import("./appearance");
    const told = async (...look: Parameters<typeof setLook>) => {
      invoke.mockClear();
      await setLook(...look);
      await rest();
      return invoke.mock.calls.map(([command]) => command);
    };
    expect(await told("light", "aura")).toEqual(["look_settled"]);
    expect(await told("system", "bone")).toEqual(["look_settled"]);
    // The system itself turns the page, and light is said of that too.
    const turned = async (dark: boolean) => {
      invoke.mockClear();
      os.change(dark);
      await rest();
      return invoke.mock.calls.map(([command]) => command);
    };
    expect(await turned(true)).toEqual([]);
    expect(await turned(false)).toEqual(["look_settled"]);
    await turned(true);
    expect(await told("system", "moss")).toEqual([]);
    expect(await told("dark", "moss")).toEqual([]);
    // One that is dark again before it was painted light says nothing.
    invoke.mockClear();
    void setLook("light", "moss");
    void setLook("dark", "moss");
    await rest();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("has a window on glass go dark before a light page does, and never hangs on it", async () => {
    vi.resetModules();
    const os = system(false);
    const invoke = vi.fn((_command: string, _what?: object) => Promise.resolve(null));
    const heard = new Map<string, (event: object) => void>();
    const root = {
      dataset: { glass: "mica" } as Record<string, string>,
      style: {} as Record<string, string>,
    };
    vi.stubGlobal("requestAnimationFrame", (paint: () => void) => setTimeout(paint, 0));
    // No view transitions: the look changes at once, as under reduced motion.
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "0ms" }));
    vi.stubGlobal("window", {
      location: { search: "" },
      matchMedia: () => os.media,
      __TAURI_INTERNALS__: { invoke },
      addEventListener: (type: string, listener: (event: object) => void) =>
        heard.set(type, listener),
    });
    vi.stubGlobal("document", {
      documentElement: root,
      visibilityState: "visible",
      startViewTransition: () => {},
    });
    const { setLook } = await import("./appearance");
    const { watchPresses } = await import("./turn");
    watchPresses(window);
    const press = () => heard.get("pointerdown")?.({ clientX: 1, clientY: 1, target: {} });
    await setLook("light", "aura");
    invoke.mockClear();
    press();
    const turned = setLook("dark", "void");
    expect(root.dataset.theme).toBe("light");
    await turned;
    expect(invoke.mock.calls).toEqual([
      ["look_coming", { appearance: "dark", theme: "void" }, undefined],
    ]);
    expect(root.dataset).toMatchObject({ theme: "dark", palette: "void" });
    // A window that never answers.
    await setLook("light", "aura");
    invoke.mockImplementation(() => new Promise(() => {}));
    press();
    const began = performance.now();
    await setLook("dark", "aura");
    expect(root.dataset.theme).toBe("dark");
    expect(performance.now() - began).toBeLessThan(1000);
    await rest();
  });

  it("previews a theme from the query or the last one chosen, and keeps a new choice", async () => {
    vi.resetModules();
    vi.stubEnv("DEV", true);
    const os = system(false);
    const stored = new Map([["auracode.preview.palette", "hermes"]]);
    const localStorage = {
      getItem: vi.fn((key: string) => stored.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => void stored.set(key, value)),
    };
    const root: { dataset: Record<string, string>; style: object } = { dataset: {}, style: {} };
    const start = async (search: string) => {
      vi.resetModules();
      root.dataset = {};
      vi.stubGlobal("window", { location: { search }, localStorage, matchMedia: () => os.media });
      vi.stubGlobal("document", { documentElement: root });
      const appearance = await import("./appearance");
      appearance.initializeAppearance();
      return appearance;
    };
    expect((await start("?preview=settings")).getThemePreference()).toBe("hermes");
    expect(worn(root)).toEqual({ theme: "light", palette: "hermes", textSize: "comfortable" });
    const queried = await start("?preview=plan&palette=pi");
    expect(queried.getThemePreference()).toBe("pi");
    expect(root.dataset.palette).toBe("pi");
    queried.rememberPreviewTheme("cursor");
    expect(stored.get("auracode.preview.palette")).toBe("cursor");
    expect((await start("?preview=settings&palette=nope")).getThemePreference()).toBe("cursor");
  });

  it("defaults to Comfortable, respects saved Compact and previews either size", async () => {
    vi.resetModules();
    const os = system(false);
    const root: { dataset: Record<string, string>; style: object } = { dataset: {}, style: {} };
    const localStorage = { getItem: vi.fn(() => null), setItem: vi.fn() };
    vi.stubGlobal("window", { location: { search: "" }, localStorage, matchMedia: () => os.media });
    vi.stubGlobal("document", { documentElement: root });
    const appearance = await import("./appearance");
    appearance.initializeAppearance();
    expect(appearance.getTextSizePreference()).toBe("comfortable");
    expect(root.dataset.textSize).toBe("comfortable");
    appearance.applySetupAppearance({ revision: 1, appearance: "dark", text_size: "compact" });
    expect(appearance.getTextSizePreference()).toBe("compact");
    expect(root.dataset.textSize).toBeUndefined();
    appearance.applySetupAppearance({ revision: 2, appearance: "dark" });
    expect(appearance.getTextSizePreference()).toBe("comfortable");
    expect(root.dataset.textSize).toBe("comfortable");
    // Development previews can still request Compact.
    vi.resetModules();
    vi.stubEnv("DEV", true);
    root.dataset = {};
    vi.stubGlobal("window", {
      location: { search: "?preview=settled&textSize=compact" },
      localStorage,
      matchMedia: () => os.media,
    });
    const preview = await import("./appearance");
    preview.initializeAppearance();
    expect(root.dataset.textSize).toBeUndefined();
    expect(preview.getTextSizePreference()).toBe("compact");
  });

  it("names every theme it knows and nothing else", () => {
    for (const valid of ["aura", "claude", "codex", "grok", "pi", "antigravity", "cursor"])
      expect(isTheme(valid)).toBe(true);
    for (const valid of ["opencode", "oh_my_pi", "hermes"]) expect(isTheme(valid)).toBe(true);
    for (const invalid of [null, "", "oh-my-pi", "Claude", "system", {}, 1])
      expect(isTheme(invalid)).toBe(false);
  });

  it("follows OS changes only while System is selected, including returning to System", () => {
    const os = system(false);
    const apply = vi.fn();
    const persist = vi.fn();
    const appearance = createAppearanceController(os.media, "system", apply, persist);
    expect(apply).toHaveBeenLastCalledWith("light");
    os.change(true);
    expect(apply).toHaveBeenLastCalledWith("dark");
    appearance.set("light");
    os.change(false);
    os.change(true);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(appearance.resolved()).toBe("light");
    appearance.set("system");
    expect(apply).toHaveBeenLastCalledWith("dark");
    expect(persist.mock.calls).toEqual([["light"], ["system"]]);
    appearance.dispose();
  });

  it("hands over a change of the system's to be shown, and only that", () => {
    const os = system(false);
    const apply = vi.fn();
    const shown: { to: string; change: () => void }[] = [];
    const controller = createAppearanceController(
      os.media,
      "light",
      apply,
      () => {},
      (to, change) => shown.push({ to, change }),
    );
    // An explicit choice applies at once, and a system that says what is shown already says nothing.
    controller.set("dark");
    expect(apply.mock.calls).toEqual([["light"], ["dark"]]);
    os.change(true);
    controller.set("system");
    expect(shown).toEqual([]);
    os.change(false);
    expect(shown.map(({ to }) => to)).toEqual(["light"]);
    expect(controller.resolved()).toBe("dark");
    shown[0]?.change();
    expect(controller.resolved()).toBe("light");
    expect(apply).toHaveBeenLastCalledWith("light");
  });

  it("notifies live views after the root theme changes and releases listeners", () => {
    const os = system(true);
    let rootTheme = "";
    const appearance = createAppearanceController(os.media, "dark", (value) => {
      rootTheme = value;
    });
    const observed: string[] = [];
    const unsubscribe = appearance.subscribe(() => observed.push(rootTheme));
    appearance.set("light");
    expect(observed).toEqual(["light"]);
    unsubscribe();
    appearance.set("system");
    expect(observed).toEqual(["light"]);
    appearance.dispose();
    os.change(false);
    expect(rootTheme).toBe("dark");
  });

  it("resolves a newly opened profile independently from the previous profile", () => {
    const os = system(false);
    const previous = createAppearanceController(os.media, "dark", () => {});
    previous.dispose();
    const apply = vi.fn();
    const next = createAppearanceController(os.media, "system", apply);
    expect(next.preference()).toBe("system");
    expect(apply).toHaveBeenLastCalledWith("light");
    next.dispose();
    for (const invalid of [null, "", "auto", "DARK", {}, 1])
      expect(isAppearance(invalid)).toBe(false);
  });
});
