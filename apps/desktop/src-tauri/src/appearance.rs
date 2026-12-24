//! The active profile controls native menus and window materials as well as the web UI.

use std::sync::{Mutex, RwLock};
use std::time::Duration;

use ghost_core::onboarding::{AppearancePreference, SetupPreferences, ThemePreference};
use tauri::{AppHandle, Manager, Theme};

use crate::state::AppState;
use crate::sync::lock;

/// What a profile looks like: light, dark or the system's, in a theme.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Look {
    pub appearance: AppearancePreference,
    pub theme: ThemePreference,
}

impl From<&SetupPreferences> for Look {
    fn from(saved: &SetupPreferences) -> Self {
        Self {
            appearance: saved.appearance,
            theme: saved.theme,
        }
    }
}

/// The look the native side wears: the open profile's, and System in Ghost until one is known or
/// while the profile is locked. Kept here because the system reports a change of appearance with no
/// profile at hand ([`repaint`]).
static WORN: RwLock<Look> = RwLock::new(Look {
    appearance: AppearancePreference::System,
    theme: ThemePreference::Aura,
});

fn worn() -> Look {
    *WORN.read().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn native_theme(preference: AppearancePreference) -> Option<Theme> {
    match preference {
        AppearancePreference::System => None,
        AppearancePreference::Light => Some(Theme::Light),
        AppearancePreference::Dark => Some(Theme::Dark),
    }
}

/// How long the window waits for a page that is turning to a light look ([`choose`]) before it
/// follows anyway: well past the turn itself (`--g-dur-ink`).
const TURN_FALLBACK: Duration = Duration::from_millis(1500);

/// A light look the page is turning to, which the window has yet to follow.
#[derive(Debug, Default)]
struct Behind {
    /// Counts the looks waited for, so an old wait never ends a newer one.
    last: u64,
    look: Option<Look>,
}

impl Behind {
    fn wait(&mut self, look: Look) -> u64 {
        self.last += 1;
        self.look = Some(look);
        self.last
    }

    /// Ends the wait, whichever is on or only the one numbered so, and says which look it was for.
    fn end(&mut self, only: Option<u64>) -> Option<Look> {
        if only.is_some_and(|number| number != self.last) {
            return None;
        }
        self.look.take()
    }
}

static BEHIND: Mutex<Behind> = Mutex::new(Behind {
    last: 0,
    look: None,
});

/// Whether the window waits for its page. A light look grows out of the press and comes to the window's
/// edge last: a title bar that is light before it stands apart, and a material that is light before
/// it shows through what is left of a dark page, which is clear over it. A dark look closes in from
/// the edge, so there the window goes first, behind a page that still covers it. System is light as
/// long as it stays chosen in a light window; a new one is known only once the window follows it.
fn waits(worn: Look, shown: Option<Theme>, next: Look) -> bool {
    match next.appearance {
        AppearancePreference::Light => true,
        AppearancePreference::Dark => false,
        AppearancePreference::System => {
            worn.appearance == AppearancePreference::System && shown == Some(Theme::Light)
        }
    }
}

/// Follows a look the person has just chosen, which the page turns to from where it was pressed. A
/// light one waits until the page covers the window ([`settled`]); a page that never says so is not
/// waited for long.
///
/// The window's own thread does all of it, and nobody waits for that: whoever calls this holds the
/// saved preferences, which that thread may be asking for.
pub fn choose(app: &AppHandle, look: Look) {
    let window = app.clone();
    if let Err(error) = app.run_on_main_thread(move || follow(&window, look)) {
        tracing::warn!(%error, "the window could not follow the look that was chosen");
    }
}

fn follow(app: &AppHandle, look: Look) {
    let shown = app
        .get_webview_window(crate::window::MAIN_WINDOW)
        .and_then(|window| window.theme().ok());
    if !waits(worn(), shown, look) {
        lock(&BEHIND).end(None);
        apply(app, look);
        return;
    }
    let number = lock(&BEHIND).wait(look);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TURN_FALLBACK).await;
        let behind = lock(&BEHIND).end(Some(number));
        if let Some(look) = behind {
            apply(&app, look);
        }
    });
}

/// The page covers the window with the look it was given: the window follows, if it waited.
pub fn settled(app: &AppHandle) {
    let behind = lock(&BEHIND).end(None);
    if let Some(look) = behind {
        apply(app, look);
    }
}

/// Applies a look to the native side: menus, the window's material, its opaque ground and, on
/// Windows, its title bar.
fn apply(app: &AppHandle, look: Look) {
    *WORN
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = look;
    let theme = native_theme(look.appearance);
    app.set_theme(theme);
    for window in app.webview_windows().values() {
        if let Err(error) = window.set_theme(theme) {
            tracing::warn!(%error, "native appearance could not be updated");
        }
        if let Some(resolved) = theme.or_else(|| window.theme().ok()) {
            repaint(app, window, resolved);
        }
    }
}

/// Locked and unavailable profiles use System and Ghost without reading another profile's
/// preference.
pub fn refresh(app: &AppHandle) {
    let look = app
        .try_state::<AppState>()
        .and_then(|state| state.setup_service())
        .and_then(|service| service.preferences().ok())
        .map(|preferences| Look::from(&preferences))
        .unwrap_or_default();
    // A look still waited for belongs to the profile that was open until now.
    lock(&BEHIND).end(None);
    apply(app, look);
}

/// ThemeChanged reports the effective theme, including automatic OS changes in System mode.
pub fn repaint(app: &AppHandle, window: &tauri::WebviewWindow, theme: Theme) {
    crate::window::paint_appearance(window, theme, worn().theme, opaque(app));
}

/// Whether the window has no material behind it.
fn opaque(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_some_and(|state| state.app_info().glass == crate::glass::GlassEffect::None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_removes_the_native_override() {
        assert_eq!(native_theme(AppearancePreference::System), None);
        assert_eq!(
            native_theme(AppearancePreference::Light),
            Some(Theme::Light)
        );
        assert_eq!(native_theme(AppearancePreference::Dark), Some(Theme::Dark));
    }

    #[test]
    fn the_window_waits_for_a_light_page_and_goes_before_a_dark_one() {
        use AppearancePreference::{Dark, Light, System};
        let look = |appearance, theme| Look { appearance, theme };
        let (ghost, bone) = (ThemePreference::Aura, ThemePreference::Bone);
        let (night, day) = (Some(Theme::Dark), Some(Theme::Light));
        assert!(waits(look(Dark, ghost), night, look(Light, ghost)));
        assert!(waits(look(Light, ghost), day, look(Light, bone)));
        // The light page still covers it.
        assert!(!waits(look(Light, ghost), day, look(Dark, ghost)));
        assert!(!waits(look(Dark, ghost), night, look(Dark, bone)));
        // What a new System is, is known only once the window follows it.
        assert!(!waits(look(Dark, ghost), night, look(System, ghost)));
        assert!(!waits(look(Light, ghost), day, look(System, ghost)));
        // One that stays chosen is what the window shows.
        assert!(waits(look(System, ghost), day, look(System, bone)));
        assert!(!waits(look(System, ghost), night, look(System, bone)));
    }

    #[test]
    fn a_wait_ends_once_with_its_look_and_an_old_one_never_ends_a_newer() {
        let light = |theme| Look {
            appearance: AppearancePreference::Light,
            theme,
        };
        let (ghost, claude) = (light(ThemePreference::Aura), light(ThemePreference::Claude));
        let mut behind = Behind::default();
        assert_eq!(behind.end(None), None, "nothing waited for");
        let first = behind.wait(ghost);
        assert_eq!(behind.end(None), Some(ghost), "the page said so");
        assert_eq!(behind.end(Some(first)), None, "its fallback comes too late");
        let second = behind.wait(ghost);
        let third = behind.wait(claude);
        assert_eq!(behind.end(Some(second)), None, "a newer choice replaced it");
        assert_eq!(behind.end(Some(third)), Some(claude));
        assert_eq!(behind.end(None), None);
    }
}
