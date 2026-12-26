//! Setup commands touch only Ghost's profile preferences. Discovery and explicit vendor
//! maintenance keep their existing, separately reviewed command paths.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use ghost_core::onboarding::{
    AppearancePreference, OnboardingStore, SetupAction, SetupError, SetupPreferences,
    SetupSnapshot, ThemePreference,
};
use tauri::{AppHandle, State};

use crate::appearance::Look;
use crate::error::{AppError, AppErrorCode};
use crate::state::{AppState, ProfileLease};

pub struct SetupService {
    profile_dir: PathBuf,
    store: Mutex<Option<OnboardingStore>>,
}

impl SetupService {
    pub fn new(profile_dir: PathBuf) -> Self {
        Self {
            profile_dir,
            store: Mutex::new(None),
        }
    }

    /// Reads what is saved, or saves one change to it. A chosen look goes to `wear` first: the page
    /// wears it from the press on, and a busy disk can keep a save for a second. When it cannot be
    /// saved, `wear` gets the saved look back, as the page does.
    fn run(
        &self,
        change: Option<(u32, SetupAction)>,
        wear: impl Fn(Look),
    ) -> Result<SetupSnapshot, AppError> {
        self.with_store(|store| {
            let Some((revision, action)) = change else {
                return store.snapshot().map_err(map_error);
            };
            let saved = store.preferences();
            let chosen = look_asked(&saved, revision, &action);
            if let Some(look) = chosen {
                wear(look);
            }
            let result = store.apply(revision, action);
            if chosen.is_some() && result.is_err() {
                wear(Look::from(&saved));
            }
            result.map_err(map_error)
        })
    }

    /// The saved preferences, without marking the boot seen (that is the interface's to do).
    pub fn preferences(&self) -> Result<SetupPreferences, AppError> {
        self.with_store(|store| Ok(store.preferences()))
    }

    /// The theme an update took this profile off ([`OnboardingStore::moved_from`]).
    pub fn moved_from(&self) -> Result<Option<ThemePreference>, AppError> {
        self.with_store(|store| Ok(store.moved_from()))
    }

    /// Serialize applying runtime settings with writes, and always use the latest saved values.
    /// Concurrent command replies may resume out of order after their blocking file work.
    pub(crate) fn apply_current_preferences(
        &self,
        apply: impl FnOnce(&SetupPreferences),
    ) -> Result<(), AppError> {
        self.with_store(|store| {
            apply(&store.preferences());
            Ok(())
        })
    }

    fn with_store<T>(
        &self,
        run: impl FnOnce(&OnboardingStore) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut store = self
            .store
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if store.is_none() {
            *store = Some(OnboardingStore::open(&self.profile_dir).map_err(map_error)?);
        }
        let store = store
            .as_ref()
            .ok_or_else(|| AppError::new(AppErrorCode::Internal, "Setup is unavailable."))?;
        run(store)
    }
}

/// The look `action` asks for: the saved one with a single change. None when it is about something
/// else, or comes from a page that is behind and will be refused.
fn look_asked(saved: &SetupPreferences, revision: u32, action: &SetupAction) -> Option<Look> {
    let mut look = Look::from(saved);
    match action {
        SetupAction::Appearance { value } => look.appearance = *value,
        SetupAction::Theme { value } => look.theme = *value,
        _ => return None,
    }
    (saved.revision == revision).then_some(look)
}

fn map_error(error: SetupError) -> AppError {
    let code = match error {
        SetupError::Invalid(_) | SetupError::Stale => AppErrorCode::InvalidArgument,
        SetupError::NewerVersion | SetupError::Storage(_) => AppErrorCode::StorageUnavailable,
    };
    AppError::new(code, error.to_string())
}

async fn run(
    state: &AppState,
    change: Option<(u32, SetupAction)>,
    wear: impl Fn(Look) + Send + 'static,
) -> Result<(SetupSnapshot, ProfileLease<Arc<SetupService>>), AppError> {
    let service = state.onboarding()?;
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = service.run(change, wear)?;
        // A profile switch must wait through applying these preferences to the native runtime,
        // not just until the file operation finishes.
        Ok((snapshot, service))
    })
    .await
    .map_err(|_| AppError::new(AppErrorCode::Internal, "Setup could not be loaded."))?
}

#[tauri::command]
#[specta::specta]
pub async fn setup_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SetupSnapshot, AppError> {
    let (snapshot, lease) = run(&state, None, |_| {}).await?;
    lease.apply_current_preferences(|preferences| {
        crate::general_preferences::apply(&app, &preferences.general);
    })?;
    Ok(snapshot)
}

#[tauri::command]
#[specta::specta]
pub async fn setup_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    revision: u32,
    action: SetupAction,
) -> Result<SetupSnapshot, AppError> {
    // The native window follows a look: its material and menus the appearance, its ground and title
    // bar the theme.
    let window = app.clone();
    let wear = move |look| crate::appearance::choose(&window, look);
    let (snapshot, lease) = run(&state, Some((revision, action)), wear).await?;
    // Settings' switches take effect at once: new chats, notifications, keep-awake, closing.
    lease.apply_current_preferences(|preferences| {
        crate::general_preferences::apply(&app, &preferences.general);
    })?;
    Ok(snapshot)
}

/// A light page is about to turn to this dark look, and does once the window has answered: it is clear
/// over the window then, which has gone dark behind it. Or a choice could not be saved, and this is the
/// look that is (`appearance::coming`).
#[tauri::command]
#[specta::specta]
pub async fn look_coming(app: AppHandle, appearance: AppearancePreference, theme: ThemePreference) {
    crate::appearance::coming(&app, Look { appearance, theme }).await;
}

/// The page covers the window with the light look it was given. The window waits for this before it
/// turns light behind the page and round it (`appearance::choose`).
#[tauri::command]
#[specta::specta]
pub fn look_settled(app: AppHandle) {
    crate::appearance::settled(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn setup_result_keeps_profile_switch_waiting_until_runtime_preferences_are_applied() {
        let dir = tempfile::tempdir().unwrap();
        let mut booted =
            crate::boot::boot(Ok(ghost_core::paths::DataRoot::at(dir.path().join("data"))));
        let chats = crate::sessions::testing::start(&mut booted);
        let state = AppState::new(
            booted,
            chats,
            &crate::os::OsInfo {
                os: "windows",
                version: None,
                display: "test".into(),
            },
            crate::glass::GlassEffect::None,
            crate::launch::LaunchOptions::from_lookup(|_| None),
            "0.1.0".into(),
        );
        let (older, older_lease) = run(&state, None, |_| {}).await.unwrap();
        assert!(!older.preferences.general.automatic_checkpoints);
        let (_, lease) = run(
            &state,
            Some((0, SetupAction::AutomaticCheckpoints { enabled: true })),
            |_| {},
        )
        .await
        .unwrap();
        assert!(
            tokio::time::timeout(
                std::time::Duration::from_millis(10),
                state.wait_profile_commands()
            )
            .await
            .is_err()
        );
        let manager = state.chats().unwrap().manager.clone();
        lease
            .apply_current_preferences(|preferences| {
                crate::general_preferences::apply_to_manager(&manager, &preferences.general);
            })
            .unwrap();
        // A snapshot command that read before the toggle may finish after it. It must not
        // restore the older policy when updating the runtime.
        older_lease
            .apply_current_preferences(|preferences| {
                crate::general_preferences::apply_to_manager(&manager, &preferences.general);
            })
            .unwrap();
        assert!(manager.automatic_checkpoints());
        drop(older_lease);
        drop(lease);
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            state.wait_profile_commands(),
        )
        .await
        .unwrap();
        state.at_exit();
    }

    #[test]
    fn a_look_is_worn_before_it_is_saved_and_the_saved_one_again_when_it_cannot_be() {
        use ghost_core::onboarding::AppearancePreference::{self, Dark, Light};
        let dir = tempfile::tempdir().unwrap();
        let service = SetupService::new(dir.path().to_path_buf());
        let worn = std::cell::RefCell::new(Vec::new());
        let choose = |revision, action| {
            service.run(Some((revision, action)), |look| {
                worn.borrow_mut().push(look)
            })
        };
        let look = |appearance, theme| Look { appearance, theme };
        let (ghost, bone) = (ThemePreference::Aura, ThemePreference::Bone);
        let appearance = |value: AppearancePreference| SetupAction::Appearance { value };
        let saved = choose(0, appearance(Light)).unwrap().preferences.revision;
        assert_eq!(worn.take(), [look(Light, ghost)]);
        let saved = choose(saved, SetupAction::Theme { value: bone })
            .unwrap()
            .preferences
            .revision;
        assert_eq!(worn.take(), [look(Light, bone)]);
        // Something else says nothing of the look, and a page that is behind is refused.
        let saved = choose(saved, SetupAction::Finish)
            .unwrap()
            .preferences
            .revision;
        assert!(choose(0, appearance(Dark)).is_err());
        assert!(worn.take().is_empty());
        // The disk refuses it.
        let file = dir.path().join("onboarding.json");
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert!(choose(saved, appearance(Dark)).is_err());
        assert_eq!(worn.take(), [look(Dark, bone), look(Light, bone)]);
    }
}
