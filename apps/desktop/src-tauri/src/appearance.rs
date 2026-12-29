//! The active profile controls native menus and window materials as well as the web UI.

use std::sync::{Mutex, RwLock};
use std::time::Duration;

use ghost_core::onboarding::AppearancePreference;
use tauri::{AppHandle, Manager, Theme};

use crate::state::AppState;
use crate::sync::lock;
use crate::watchdog::on_window;

/// The look of a window whose profile is not known: white, whatever the computer wears, as a new
/// profile's is (owner, 28 December 2026).
const UNTIL_KNOWN: AppearancePreference = AppearancePreference::Light;

/// The look the native side wears: the open profile's, and [`UNTIL_KNOWN`] before there is one and
/// while it is locked. Kept here because the system reports a change of appearance with no profile
/// at hand ([`repaint`]).
static WORN: RwLock<AppearancePreference> = RwLock::new(UNTIL_KNOWN);

fn worn() -> AppearancePreference {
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

/// A light look the page is turning to, which the window has yet to follow, and what is behind the
/// page until then.
#[derive(Debug, Default)]
struct Behind {
    /// Counts the looks waited for, so an old wait never ends a newer one.
    last: u64,
    look: Option<AppearancePreference>,
    /// Whether the page is dark, and so clear over the window's material.
    dark: bool,
    /// Whether the page has said that it covers the window in light, or nobody can see it.
    covered: bool,
}

/// What the window does about a look it hears of.
#[derive(Debug, PartialEq, Eq)]
enum Follows {
    /// It wears that look, or waits for the page to have it.
    Already,
    /// It waits until the page covers it: the wait for that has this number.
    Later(u64),
    Now,
}

/// What stands behind the page once the window has another appearance.
#[derive(Debug, PartialEq, Eq)]
enum Ground {
    /// The look's own.
    Own,
    /// Still a dark one, until the page covers the window with its light look: the wait for that has
    /// this number.
    Dark(u64),
}

impl Behind {
    fn wait(&mut self, look: AppearancePreference) -> u64 {
        self.last += 1;
        self.look = Some(look);
        self.last
    }

    /// Ends the wait, whichever is on or only the one numbered so, and says which look it was for.
    fn end(&mut self, only: Option<u64>) -> Option<AppearancePreference> {
        if only.is_some_and(|number| number != self.last) {
            return None;
        }
        self.look.take()
    }

    /// The window, which is `shown` in the look `worn`, hears that the page turns to `next`: it was
    /// chosen, or it is the saved one again because a choice could not be saved.
    fn hears(
        &mut self,
        worn: AppearancePreference,
        shown: Option<Theme>,
        next: AppearancePreference,
    ) -> Follows {
        if self.look.unwrap_or(worn) == next {
            // A light page that goes back to a dark look the window never left is clear over it again.
            if self.look.is_none() && shown == Some(Theme::Dark) {
                self.covered = false;
            }
            return Follows::Already;
        }
        if waits(worn, shown, next) {
            return Follows::Later(self.wait(next));
        }
        self.end(None);
        Follows::Now
    }

    /// The window turns to `theme` in `look`. A dark page is clear over the window's material, so what
    /// is behind it may turn dark at any time and light only once a light page covers it. The system
    /// can turn first, or be what a person chose: then the page hears of it from the window. It can
    /// also turn just as a light look is chosen by name, which is then still the one to follow.
    fn ground(&mut self, theme: Theme, look: AppearancePreference) -> Ground {
        if theme == Theme::Dark {
            self.dark = true;
            self.covered = false;
            return Ground::Own;
        }
        if self.dark && !self.covered {
            let follows = self.look.unwrap_or(look);
            return Ground::Dark(self.wait(follows));
        }
        self.dark = false;
        Ground::Own
    }
}

static BEHIND: Mutex<Behind> = Mutex::new(Behind {
    last: 0,
    look: None,
    dark: false,
    covered: false,
});

/// Whether the window waits for its page. A light look grows out of the press and comes to the window's
/// edge last: a title bar that is light before it stands apart, and a material that is light before
/// it shows through what is left of a dark page, which is clear over it. A dark look closes in from
/// the edge, so there the window goes first, behind a page that still covers it. System is light as
/// long as it stays chosen in a light window; a new one is known only once the window follows it, and
/// if it is light then, what is behind the page still waits ([`Behind::ground`]).
fn waits(worn: AppearancePreference, shown: Option<Theme>, next: AppearancePreference) -> bool {
    match next {
        AppearancePreference::Light => true,
        AppearancePreference::Dark => false,
        AppearancePreference::System => {
            worn == AppearancePreference::System && shown == Some(Theme::Light)
        }
    }
}

/// Follows a look the person has just chosen, which the page turns to from where it was pressed. A
/// light one waits until the page covers the window ([`settled`]); a page that never says so is not
/// waited for long.
///
/// The window's own thread does all of it, and nobody waits for that: whoever calls this holds the
/// saved preferences, which that thread may be asking for.
pub fn choose(app: &AppHandle, look: AppearancePreference) {
    let window = app.clone();
    if let Err(error) = on_window(app, "look", move || follow(&window, look)) {
        tracing::warn!(%error, "the window could not follow the look that was chosen");
    }
}

/// The page is about to turn to this look. A light page does so to a dark look the person has just
/// chosen once this answers: a dark page is clear over the window, which is dark by then. The save
/// that follows brings the same choice ([`choose`]) and changes nothing more. When there is none,
/// because the choice was refused or another change failed before its turn came, the page says here
/// which look is saved, and the window goes back to it.
pub async fn coming(app: &AppHandle, look: AppearancePreference) {
    let (done, followed) = tokio::sync::oneshot::channel();
    let window = app.clone();
    let asked = on_window(app, "look", move || {
        follow(&window, look);
        // A page that no longer waits has given up on it.
        let _ = done.send(());
    });
    match asked {
        Ok(()) => drop(followed.await),
        Err(error) => tracing::warn!(%error, "the window could not go before its page"),
    }
}

fn follow(app: &AppHandle, look: AppearancePreference) {
    let shown = app
        .get_webview_window(crate::window::MAIN_WINDOW)
        .and_then(|window| window.theme().ok());
    let follows = lock(&BEHIND).hears(worn(), shown, look);
    match follows {
        Follows::Already => {}
        Follows::Later(number) => not_for_long(app, number),
        Follows::Now => apply(app, look),
    }
}

/// Follows without the page if it never says that it covers the window.
fn not_for_long(app: &AppHandle, number: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TURN_FALLBACK).await;
        covers(&app, Some(number));
    });
}

/// The page covers the window with the light look it was given: the window follows, if it waited. If
/// not, the page was faster than what the window hears of the system.
pub fn settled(app: &AppHandle) {
    covers(app, None);
}

fn covers(app: &AppHandle, only: Option<u64>) {
    let look = {
        let mut behind = lock(&BEHIND);
        let look = behind.end(only);
        behind.covered |= look.is_some() || only.is_none();
        look
    };
    if let Some(look) = look {
        apply(app, look);
    }
}

/// Applies a look to the native side: menus, the window's material, its opaque ground and, on
/// Windows, its title bar.
fn apply(app: &AppHandle, look: AppearancePreference) {
    *WORN
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = look;
    let theme = native_theme(look);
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

/// Locked and unavailable profiles are white ([`UNTIL_KNOWN`]), without reading another profile's
/// preference.
pub fn refresh(app: &AppHandle) {
    let look = app
        .try_state::<AppState>()
        .and_then(|state| state.setup_service())
        .and_then(|service| service.preferences().ok())
        .map_or(UNTIL_KNOWN, |preferences| preferences.appearance);
    {
        let mut behind = lock(&BEHIND);
        // A look still waited for belongs to the profile that was open until now.
        behind.end(None);
        // Nobody sees what is behind the page of a window that has yet to open.
        behind.covered |= app
            .try_state::<AppState>()
            .is_some_and(|state| !state.window_shown.is_claimed());
    }
    apply(app, look);
}

/// ThemeChanged reports the effective theme, including automatic OS changes in System mode.
pub fn repaint(app: &AppHandle, window: &tauri::WebviewWindow, theme: Theme) {
    let look = worn();
    let ground = lock(&BEHIND).ground(theme, look);
    match ground {
        Ground::Own => crate::window::paint_appearance(window, theme, opaque(app)),
        Ground::Dark(number) => {
            crate::window::keep_dark(window, opaque(app));
            not_for_long(app, number);
        }
    }
}

/// High contrast came, went or took another ground: the window paints what is its own once more
/// ([`repaint`]). Windows says so in the middle of the window's own messages, so this waits for the
/// event loop's next turn.
#[cfg(windows)]
pub fn contrast_changed(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let window = app.clone();
        let asked = on_window(&app, "high_contrast", move || {
            if let Some(main) = window.get_webview_window(crate::window::MAIN_WINDOW)
                && let Ok(theme) = main.theme()
            {
                repaint(&window, &main, theme);
            }
        });
        if let Err(error) = asked {
            tracing::warn!(%error, "the window could not follow high contrast");
        }
    });
}

/// Whether the window has no material behind it.
fn opaque(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_some_and(|state| state.glass() == crate::glass::GlassEffect::None)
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
    fn a_window_with_no_profile_is_white_whatever_the_computer_wears() {
        assert_eq!(native_theme(UNTIL_KNOWN), Some(Theme::Light));
    }

    #[test]
    fn the_window_waits_for_a_light_page_and_goes_before_a_dark_one() {
        use AppearancePreference::{Dark, Light, System};
        let (night, day) = (Some(Theme::Dark), Some(Theme::Light));
        assert!(waits(Dark, night, Light));
        // The light page still covers it.
        assert!(!waits(Light, day, Dark));
        // What a new System is, is known only once the window follows it.
        assert!(!waits(Dark, night, System));
        assert!(!waits(Light, day, System));
        // One that stays chosen is what the window shows.
        assert!(waits(System, day, System));
        assert!(!waits(System, night, System));
    }

    #[test]
    fn a_wait_ends_once_with_its_look_and_an_old_one_never_ends_a_newer() {
        use AppearancePreference::{Light, System};
        let mut behind = Behind::default();
        assert_eq!(behind.end(None), None, "nothing waited for");
        let first = behind.wait(Light);
        assert_eq!(behind.end(None), Some(Light), "the page said so");
        assert_eq!(behind.end(Some(first)), None, "its fallback comes too late");
        let second = behind.wait(Light);
        let third = behind.wait(System);
        assert_eq!(behind.end(Some(second)), None, "a newer choice replaced it");
        assert_eq!(behind.end(Some(third)), Some(System));
        assert_eq!(behind.end(None), None);
    }

    /// The system turns light by itself, or System is chosen where it is light: the page, which is dark
    /// and clear over the window, hears of it from the window.
    #[test]
    fn a_dark_page_keeps_a_dark_ground_until_it_covers_the_window() {
        let system = AppearancePreference::System;
        let mut behind = Behind::default();
        assert_eq!(
            behind.ground(Theme::Light, system),
            Ground::Own,
            "as it opens"
        );
        // Behind a light page, which covers the window, dark comes at once.
        assert_eq!(behind.ground(Theme::Dark, system), Ground::Own);
        let Ground::Dark(first) = behind.ground(Theme::Light, system) else {
            panic!("the dark page had nothing behind it");
        };
        // The window hears of the same change more than once.
        let Ground::Dark(second) = behind.ground(Theme::Light, system) else {
            panic!("the second time it had nothing");
        };
        assert_eq!(behind.end(Some(first)), None);
        assert_eq!(behind.end(Some(second)), Some(system));
        behind.covered = true;
        assert_eq!(behind.ground(Theme::Light, system), Ground::Own);
        assert!(!behind.dark);
        assert_eq!(behind.look, None, "nothing is waited for");
        // What the page said once counts for that light look alone.
        assert_eq!(behind.ground(Theme::Dark, system), Ground::Own);
        assert!(matches!(
            behind.ground(Theme::Light, system),
            Ground::Dark(_)
        ));
    }

    /// Dark is chosen, and the window goes dark before the page. Then the choice is refused, or never
    /// gets as far as being saved: the page asks for the saved look again.
    #[test]
    fn a_choice_that_is_not_saved_takes_the_window_back_with_it() {
        use AppearancePreference::{Dark, Light, System};
        let (day, night) = (Some(Theme::Light), Some(Theme::Dark));
        for saved in [Light, System] {
            let mut behind = Behind::default();
            assert_eq!(behind.hears(saved, day, Dark), Follows::Now);
            assert_eq!(behind.ground(Theme::Dark, Dark), Ground::Own);
            // Light waits until the page has it. What System means only the window can say.
            match behind.hears(Dark, night, saved) {
                Follows::Later(_) => assert_eq!(saved, Light),
                follows => assert_eq!((follows, saved), (Follows::Now, System)),
            }
        }
        // Light is chosen while the window is dark, and the page covers it before the save fails.
        let mut behind = Behind::default();
        behind.ground(Theme::Dark, System);
        behind.covered = true;
        assert_eq!(behind.hears(System, night, System), Follows::Already);
        assert!(
            matches!(behind.ground(Theme::Light, System), Ground::Dark(_)),
            "the page is dark again, and clear over the window"
        );
    }

    /// System is worn in the dark. Light is chosen, and the system itself turns light before the page
    /// covers the window: it is Light that stays, also when the evening comes.
    #[test]
    fn a_light_look_chosen_as_the_system_turns_is_the_one_that_is_followed() {
        use AppearancePreference::{Light, System};
        let mut behind = Behind::default();
        behind.ground(Theme::Dark, System);
        assert!(matches!(
            behind.hears(System, Some(Theme::Dark), Light),
            Follows::Later(_)
        ));
        let Ground::Dark(number) = behind.ground(Theme::Light, System) else {
            panic!("the dark page had nothing behind it");
        };
        assert_eq!(
            behind.hears(System, Some(Theme::Light), Light),
            Follows::Already
        );
        assert_eq!(behind.end(Some(number)), Some(Light));
    }

    /// Light is chosen in the dark, and Dark by name before the page covers the window: nothing takes
    /// the window to the light one any more, nor does its fallback.
    #[test]
    fn a_look_that_is_followed_at_once_ends_the_wait_for_the_one_before() {
        use AppearancePreference::{Dark, Light, System};
        let night = Some(Theme::Dark);
        let mut behind = Behind::default();
        behind.ground(Theme::Dark, System);
        let Follows::Later(number) = behind.hears(System, night, Light) else {
            panic!("the window did not wait for the light page");
        };
        assert_eq!(behind.hears(System, night, Dark), Follows::Now);
        assert_eq!(behind.end(Some(number)), None);
    }

    /// A Mac tells the window of the system's change through a message that can come after the page has
    /// long turned.
    #[test]
    fn a_page_that_was_faster_than_the_window_is_not_waited_for() {
        use AppearancePreference::{Light, System};
        let mut behind = Behind::default();
        behind.ground(Theme::Dark, System);
        behind.covered = true;
        assert_eq!(behind.ground(Theme::Light, System), Ground::Own);
        assert_eq!(behind.look, None);

        // Light is chosen just then. The window hears of it twice, before the save and after it, and
        // the page covers it all the while.
        behind.ground(Theme::Dark, System);
        behind.covered = true;
        let night = Some(Theme::Dark);
        assert!(matches!(
            behind.hears(System, night, Light),
            Follows::Later(_)
        ));
        assert_eq!(behind.hears(System, night, Light), Follows::Already);
        assert_eq!(behind.ground(Theme::Light, Light), Ground::Own);
    }
}
