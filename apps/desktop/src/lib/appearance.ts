import { THEME_IDS } from "@ghost/ui/graphite";
import {
  type AppearancePreference,
  commands,
  type TextSizePreference,
  type ThemePreference,
} from "../bindings";
import { afterPaint } from "./ready";
import { turn } from "./turn";

export type ResolvedAppearance = "light" | "dark";
const PREVIEW_KEY = "auracode.preview.appearance";
const PALETTE_PREVIEW_KEY = "auracode.preview.palette";

export function isTheme(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}

/**
 * The theme a profile has until it chooses one, and what a missing or unknown saved theme reads
 * as: Ghost (owner, 25 November 2026, as Main), which is saved as "aura", its palette's first name.
 * A saved choice is kept.
 */
export const DEFAULT_THEME: ThemePreference = "aura";
export const DEFAULT_TEXT_SIZE: TextSizePreference = "comfortable";

let theme: ThemePreference = DEFAULT_THEME;
const themeListeners = new Set<() => void>();

/** Ghost is the base palette itself and sets no attribute; every other theme names its own. */
function paintPalette(next: ThemePreference): void {
  if (typeof document === "undefined") return;
  if (next === "aura") delete document.documentElement.dataset.palette;
  else document.documentElement.dataset.palette = next;
}

/**
 * The desktop theme: a palette layer over the tokens for whichever appearance is resolved
 * (themes.css).
 */
export function setThemePreference(next: ThemePreference): void {
  theme = next;
  paintPalette(next);
  for (const listener of themeListeners) listener();
}

/**
 * Comfortable uses the prose size. Compact uses the underlying chat tokens.
 */
export function setTextSizePreference(next: TextSizePreference): void {
  textSize = next;
  if (typeof document === "undefined") return;
  if (next === "comfortable") document.documentElement.dataset.textSize = "comfortable";
  else delete document.documentElement.dataset.textSize;
}

let textSize: TextSizePreference = DEFAULT_TEXT_SIZE;

/** The text size in effect; previews seed their saved preferences with it, as with the theme. */
export function getTextSizePreference(): TextSizePreference {
  initializeAppearance();
  return textSize;
}

export function getThemePreference(): ThemePreference {
  initializeAppearance();
  return theme;
}

export function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
}

export function isAppearance(value: unknown): value is AppearancePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function resolveAppearance(
  preference: AppearancePreference,
  systemDark: boolean,
): ResolvedAppearance {
  return preference === "system" ? (systemDark ? "dark" : "light") : preference;
}

type Media = Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;

/**
 * The OS subscription stays live, but an explicit preference never follows OS changes. `follow` shows
 * a change that comes from there, by calling `change`.
 */
export function createAppearanceController(
  media: Media,
  initial: AppearancePreference,
  apply: (resolved: ResolvedAppearance) => void,
  persist: (preference: AppearancePreference) => void = () => {},
  follow: (resolved: ResolvedAppearance, change: () => void) => void = (_, change) => change(),
) {
  let preference = initial;
  let resolved = resolveAppearance(preference, media.matches);
  const listeners = new Set<() => void>();
  apply(resolved);
  const update = () => {
    const next = resolveAppearance(preference, media.matches);
    if (next === resolved) return;
    resolved = next;
    apply(resolved);
    for (const listener of listeners) listener();
  };
  const heard = () => {
    const next = resolveAppearance(preference, media.matches);
    if (next !== resolved) follow(next, update);
  };
  media.addEventListener("change", heard);
  return {
    preference: () => preference,
    resolved: () => resolved,
    set: (next: AppearancePreference) => {
      preference = next;
      persist(next);
      update();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => {
      media.removeEventListener("change", heard);
      listeners.clear();
    },
  };
}

let controller: ReturnType<typeof createAppearanceController> | undefined;
let appliedRevision = -1;
let system: Media | undefined;

const resolve = (preference: AppearancePreference): ResolvedAppearance =>
  resolveAppearance(preference, system?.matches ?? false);

/** Call before mounting any view. Production preferences only live in the active Rust profile. */
export function initializeAppearance(): void {
  if (controller || typeof window === "undefined") return;
  const query = new URLSearchParams(window.location.search);
  const preview = import.meta.env.DEV && query.has("preview");
  let initial: AppearancePreference = "system";
  if (preview) {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(PREVIEW_KEY);
    } catch {
      /* Storage may be disabled. */
    }
    const override = query.get("theme");
    initial = isAppearance(override) ? override : isAppearance(saved) ? saved : "system";
    // `&palette=claude` previews a theme; the choice is kept like the appearance's.
    let savedPalette: string | null = null;
    try {
      savedPalette = window.localStorage.getItem(PALETTE_PREVIEW_KEY);
    } catch {
      /* Storage may be disabled. */
    }
    const palette = query.get("palette");
    setThemePreference(
      isTheme(palette) ? palette : isTheme(savedPalette) ? savedPalette : DEFAULT_THEME,
    );
  } else {
    // The first frame already wears the default theme; the profile's choice follows it.
    paintPalette(theme);
  }
  setTextSizePreference(preview && query.get("textSize") === "compact" ? "compact" : textSize);
  system = window.matchMedia("(prefers-color-scheme: dark)");
  controller = createAppearanceController(
    system,
    initial,
    (resolved) => {
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    },
    (preference) => {
      if (!preview) return;
      try {
        window.localStorage.setItem(PREVIEW_KEY, preference);
      } catch {
        /* Keep the in-memory choice. */
      }
    },
    // What System means is known only once the window follows it, which is after the press: the
    // window turns here then. A change nobody has just asked for simply happens (turn.ts).
    (resolved, change) => {
      const turned = turn({ appearance: resolved, theme }, change);
      if (resolved === "light") void letWindowFollow(turned);
    },
  );
}

/** The appearance in effect now: System resolved against the device. */
export function getResolvedAppearance(): ResolvedAppearance {
  initializeAppearance();
  return controller?.resolved() ?? "dark";
}

export function getAppearancePreference(): AppearancePreference {
  initializeAppearance();
  return controller?.preference() ?? "system";
}

export function setAppearancePreference(preference: AppearancePreference): void {
  initializeAppearance();
  controller?.set(preference);
}

/**
 * Tells the window once the page covers it, unless it has gone dark again by then. The window waits for
 * that before it turns light behind the page and round it (Rust's `appearance::choose`), and follows by
 * itself soon after if it never hears.
 */
const letWindowFollow = (covers: Promise<void>) =>
  covers
    .then(() => afterPaint())
    .then(() => (controller?.resolved() === "dark" ? null : commands.lookSettled()))
    .catch(() => undefined);

/** As long as a page waits for the window to go dark before it: a hand never notices, a hang would. */
const WINDOW_MS = 150;

/** Tells the window of a look before the page has it, and settles once it has done what it can. */
const tellWindow = (appearance: AppearancePreference, next: ThemePreference) =>
  Promise.resolve()
    .then(() => commands.lookComing(appearance, next))
    .catch(() => undefined);

/** Has the window go dark, and settles when it has. */
const windowFirst = (appearance: AppearancePreference, next: ThemePreference) => () =>
  Promise.race([
    tellWindow(appearance, next),
    new Promise((later) => setTimeout(later, WINDOW_MS)),
  ]);

/**
 * Paints an appearance and a theme together: the window turns to them from the press, and this
 * settles once they cover it (turn.ts).
 */
export function setLook(appearance: AppearancePreference, next: ThemePreference): Promise<void> {
  initializeAppearance();
  const change = () => {
    setAppearancePreference(appearance);
    setThemePreference(next);
  };
  const look = { appearance: resolve(appearance), theme: next };
  const turned = turn(look, change, windowFirst(appearance, next));
  // Said as soon as the page covers it: a choice is painted before it is saved.
  if (look.appearance === "light") void letWindowFollow(turned);
  return turned;
}

/**
 * Goes back to the look that is saved, because the one that was chosen could not be. The window may
 * have gone dark for that one already, and whoever would tell it otherwise has never heard of a
 * choice that was refused or did not get as far as being saved.
 */
export function returnToLook(appearance: AppearancePreference, next: ThemePreference): void {
  const told = tellWindow(appearance, next);
  const turned = setLook(appearance, next);
  // Only once it waits for the page, or it would wait for nothing.
  if (resolve(appearance) === "light") void letWindowFollow(told.then(() => turned));
}

/**
 * Ignore a slower snapshot response from before the user's latest saved preference. Settles once
 * the window shows the look.
 */
export function applySetupAppearance(preferences: {
  readonly appearance: AppearancePreference;
  readonly theme?: ThemePreference;
  readonly text_size?: TextSizePreference;
  readonly revision: number;
}): Promise<void> {
  if (preferences.revision < appliedRevision) return Promise.resolve();
  appliedRevision = preferences.revision;
  const turned = setLook(
    preferences.appearance,
    isTheme(preferences.theme) ? preferences.theme : DEFAULT_THEME,
  );
  setTextSizePreference(preferences.text_size === "compact" ? "compact" : DEFAULT_TEXT_SIZE);
  return turned;
}

/** Previews keep the chosen theme across reloads, as they keep the appearance. */
export function rememberPreviewTheme(next: ThemePreference): void {
  try {
    window.localStorage.setItem(PALETTE_PREVIEW_KEY, next);
  } catch {
    /* Keep the in-memory choice. */
  }
}

export function subscribeAppearance(listener: () => void): () => void {
  initializeAppearance();
  return controller?.subscribe(listener) ?? (() => {});
}
