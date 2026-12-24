//! The active profile controls native menus and window materials as well as the web UI.

use std::sync::{Mutex, RwLock};
use std::time::Duration;

use ghost_core::onboarding::{AppearancePreference, ThemePreference};
use tauri::{AppHandle, Manager, Theme};

use crate::state::AppState;
use crate::sync::lock;

/// The theme the native chrome is painted in: the open profile's, and Ghost's until one is known
/// or while the profile is locked. Kept here because the system reports a change of appearance
/// with no profile at hand ([`repaint`]).
static PALETTE: RwLock<ThemePreference> = RwLock::new(ThemePreference::Aura);

fn palette() -> ThemePreference {
    *PALETTE
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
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
    waiting: bool,
}

impl Behind {
    fn wait(&mut self) -> u64 {
        self.last += 1;
        self.waiting = true;
        self.last
    }

    /// Ends the wait: whichever is on, or only the one numbered so. True when there was one.
    fn end(&mut self, only: Option<u64>) -> bool {
        let ends = self.waiting && only.is_none_or(|number| number == self.last);
        if ends {
            self.waiting = false;
        }
        ends
    }
}

static BEHIND: Mutex<Behind> = Mutex::new(Behind {
    last: 0,
    waiting: false,
});

/// Whether the window has to wait for its page: only on a material, and only from a dark window to a
/// light look.
fn waits(material: bool, shown: Option<Theme>, next: AppearancePreference) -> bool {
    material && shown == Some(Theme::Dark) && next == AppearancePreference::Light
}

/// Follows a look the person has just chosen. The page turns to it from where it was pressed, and in
/// dark the page is clear over the window's material: were that to turn light first, it would show
/// through what is left of the dark page, washed out. So on glass a light look waits until the page is
/// done and covers everything ([`settled`]); a page that never says so is not waited for long.
pub fn choose(app: &AppHandle, preference: AppearancePreference, chosen: ThemePreference) {
    let shown = app
        .get_webview_window(crate::window::MAIN_WINDOW)
        .and_then(|window| window.theme().ok());
    if !waits(!opaque(app), shown, preference) {
        lock(&BEHIND).end(None);
        apply(app, preference, chosen);
        return;
    }
    let number = lock(&BEHIND).wait();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TURN_FALLBACK).await;
        if lock(&BEHIND).end(Some(number)) {
            refresh(&app);
        }
    });
}

/// The page has turned to the look it was given: the window follows, if it waited.
pub fn settled(app: &AppHandle) {
    if lock(&BEHIND).end(None) {
        refresh(app);
    }
}

/// Applies the profile's appearance and theme to the native side: menus, the window's material,
/// its opaque ground and, on Windows, its title bar.
pub fn apply(app: &AppHandle, preference: AppearancePreference, chosen: ThemePreference) {
    *PALETTE
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = chosen;
    let theme = native_theme(preference);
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
    let (preference, chosen) = app
        .try_state::<AppState>()
        .and_then(|state| state.setup_service())
        .and_then(|service| service.preferences().ok())
        .map(|preferences| (preferences.appearance, preferences.theme))
        .unwrap_or_default();
    apply(app, preference, chosen);
}

/// ThemeChanged reports the effective theme, including automatic OS changes in System mode.
pub fn repaint(app: &AppHandle, window: &tauri::WebviewWindow, theme: Theme) {
    crate::window::paint_appearance(window, theme, palette(), opaque(app));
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
    fn the_window_waits_only_on_glass_and_only_from_dark_to_light() {
        use AppearancePreference::{Dark as ToDark, Light as ToLight, System};
        assert!(waits(true, Some(Theme::Dark), ToLight));
        assert!(!waits(false, Some(Theme::Dark), ToLight), "nothing behind");
        assert!(!waits(true, Some(Theme::Light), ToLight), "light already");
        // To dark the window goes first: the light page still covers it.
        assert!(!waits(true, Some(Theme::Light), ToDark));
        // What the system wears is known only once the window follows it.
        assert!(!waits(true, Some(Theme::Dark), System));
        assert!(!waits(true, None, ToLight), "no window to wait for");
    }

    #[test]
    fn a_wait_ends_once_and_an_old_one_never_ends_a_newer() {
        let mut behind = Behind::default();
        assert!(!behind.end(None), "nothing waited for");
        let first = behind.wait();
        assert!(behind.end(None), "the page said so");
        assert!(!behind.end(Some(first)), "its fallback finds nothing left");
        let second = behind.wait();
        let third = behind.wait();
        assert!(!behind.end(Some(second)), "replaced by a newer choice");
        assert!(behind.end(Some(third)));
        assert!(!behind.end(None));
    }
}
