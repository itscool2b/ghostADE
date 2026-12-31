import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SetupPreferences, SetupSnapshot } from "../../bindings";
import { DEFAULT_GENERAL, type SetupApi } from "../../lib/setup";
import { usePreferences, withAction } from "./preferences";
import { PAGE_GROUPS, PAGE_LABELS, SETTINGS_INDEX, searchSettings } from "./settingsIndex";

const base: SetupPreferences = {
  revision: 4,
  step: "project",
  motion: "full",
  appearance: "system",
  text_size: "compact",
  completed: true,
  first_project_id: null,
  tour_seen: [],
  general: {
    ...DEFAULT_GENERAL,
    default_agent: "codex",
    default_model: "gpt-5.5-codex",
    default_effort: "high",
    default_speed: "priority",
  },
};

/** The text size a page of Settings would draw. */
function Shown({ api }: { readonly api: SetupApi }) {
  return usePreferences(api).shown?.text_size ?? "nothing yet";
}

describe("Settings starts from what the window has already read", () => {
  // What the first frame draws: nothing has been answered by then.
  const never = () => new Promise<SetupSnapshot>(() => {});
  const first = (api: Partial<SetupApi>) =>
    renderToStaticMarkup(createElement(Shown, { api: { snapshot: never, apply: never, ...api } }));
  const snapshot: SetupSnapshot = { cold_start: false, notice: null, preferences: base };

  it("shows its switches as they are saved from the first frame", () => {
    expect(first({ last: () => snapshot })).toBe("compact");
  });
  it("waits for the first answer where there is none to start from", () => {
    expect(first({ last: () => null })).toBe("nothing yet");
    expect(first({})).toBe("nothing yet");
  });
});

describe("a waiting preference shows as the backend will save it", () => {
  it("clears a model and level that belonged to the previous agent, as Rust does", () => {
    const claude = withAction(base, { type: "default_agent", agent_id: "claude" });
    expect(claude.general).toMatchObject({
      default_agent: "claude",
      default_model: null,
      default_effort: null,
      default_speed: null,
    });
    expect(
      withAction(base, { type: "default_model", model: "another" }).general.default_speed,
    ).toBeNull();
    expect(
      withAction(base, { type: "default_speed", speed: "standard" }).general.default_speed,
    ).toBe("standard");
    // The same agent again keeps its choices.
    expect(withAction(base, { type: "default_agent", agent_id: "codex" })).toBe(base);
    expect(
      withAction(base, { type: "default_model", model: "gpt-5.5-mini" }).general.default_effort,
    ).toBeNull();
    expect(
      withAction(base, { type: "default_model", model: "gpt-5.5-codex" }).general.default_effort,
    ).toBe("high");
  });
  it("applies every Settings change and leaves the saved object untouched", () => {
    const changed = [
      { type: "appearance", value: "dark" },
      { type: "motion", value: "reduced" },
      { type: "text_size", value: "comfortable" },
      { type: "default_autonomy", value: "ask" },
      { type: "loose_chats_folder", folder: "D:/Scratch" },
      { type: "automatic_checkpoints", enabled: true },
      { type: "notifications", enabled: false },
      { type: "sounds", enabled: true },
      { type: "editor", editor: "zed" },
      { type: "keep_awake", enabled: false },
      { type: "close_to_tray", enabled: false },
      { type: "keep_steps_open", enabled: true },
      { type: "copy_instructions_to_worktrees", enabled: false },
      { type: "agent_memory_writes", enabled: false },
      { type: "browser", enabled: false },
      { type: "browser_passwords", enabled: false },
      { type: "terminal", enabled: false },
      { type: "terminal_opens", enabled: false },
    ] as const;
    const shown = changed.reduce(withAction, base);
    expect(shown).toMatchObject({
      appearance: "dark",
      motion: "reduced",
      text_size: "comfortable",
    });
    expect(shown.general).toMatchObject({
      default_autonomy: "ask",
      // From here on it is the person's own, for chats without a folder as well.
      default_autonomy_chosen: true,
      loose_chats_folder: "D:/Scratch",
      automatic_checkpoints: true,
      notifications: false,
      sounds: true,
      editor: "zed",
      keep_awake: false,
      close_to_tray: false,
      keep_steps_open: true,
      copy_instructions_to_worktrees: false,
      agent_memory_writes: false,
      browser: false,
      browser_passwords: false,
      terminal: false,
      terminal_opens: false,
    });
    expect(base.general.default_autonomy_chosen).toBe(false);
    expect(
      withAction(shown, { type: "loose_chats_folder", folder: null }).general.loose_chats_folder,
    ).toBeNull();
    expect(base.general.browser_passwords).toBe(true);
    expect(base.appearance).toBe("system");
  });
});

describe("Settings' search", () => {
  it("lists every page once, in its groups", () => {
    const pages = PAGE_GROUPS.flat();
    expect(new Set(pages).size).toBe(pages.length);
    expect(pages.sort()).toEqual(Object.keys(PAGE_LABELS).sort());
    for (const entry of SETTINGS_INDEX) expect(pages).toContain(entry.page);
  });
  it("takes a hidden choice to the setting that makes it available", () => {
    for (const { page, fallback } of SETTINGS_INDEX) {
      if (fallback)
        expect(SETTINGS_INDEX).toContainEqual(expect.objectContaining({ page, title: fallback }));
    }
  });
  it("finds a setting by its name, other words for it, or its page", () => {
    // Whoever looks for a theme or a color finds light and dark.
    for (const word of ["theme", "dark", "white", "color"])
      expect(searchSettings(word)[0]).toMatchObject({
        page: "appearance",
        title: "Light or dark",
      });
    expect(searchSettings("system")[0]).toMatchObject({ title: "Follow my computer" });
    expect(searchSettings("mcp")[0]).toMatchObject({ page: "plugins" });
    expect(searchSettings("worked for")[0]).toMatchObject({ title: "Keep steps open" });
    // A title that names it comes first; where new chats open is found by its other words too.
    expect(searchSettings("terminal")[0]).toMatchObject({ page: "terminal", title: "Terminal" });
    // The terminal's font is Terminal's, and so are updates About's.
    expect(searchSettings("terminal font")[0]).toMatchObject({
      page: "terminal",
      title: "Terminal font",
    });
    expect(searchSettings("updates automatically")[0]).toMatchObject({ page: "about" });
    expect(searchSettings("terminal").map((entry) => entry.title)).toContain("Open new chats in");
    expect(searchSettings("tui")[0]).toMatchObject({ title: "Open new chats in" });
    expect(searchSettings("menu bar")[0]).toMatchObject({
      title: "Keep running in the background",
    });
    expect(searchSettings("mic")[0]).toMatchObject({ page: "voice" });
    expect(searchSettings("CLAUDE.md")[0]).toMatchObject({ page: "instructions" });
    expect(searchSettings("browser")[0]).toMatchObject({ page: "browser", title: "Browser use" });
    expect(searchSettings("exposed")[0]).toMatchObject({ title: "Tools for agents" });
    expect(searchSettings("passwords")[0]).toMatchObject({ title: "Save passwords" });
    expect(searchSettings("universal plugin")[0]).toMatchObject({ title: "Browser use" });
    // Every word must match; titles that start with the query come first.
    expect(searchSettings("keep")[0]?.title).toMatch(/^Keep/);
    expect(searchSettings("theme nonsense")).toEqual([]);
    expect(searchSettings("   ")).toEqual([]);
  });
});
