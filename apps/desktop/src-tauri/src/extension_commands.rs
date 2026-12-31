//! Local extensions. Each program gets only its own command link. The door checks its
//! process tree, active profile and live permissions again on every request.
use crate::{error::AppError, state::AppState};
use ghost_core::extensions::{ExtensionLink, ExtensionLinks, ExtensionParts, Extensions};
use ghost_protocol::extensions::*;
use ghost_remote::{BoxFuture, Service};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{Emitter, Manager, State};

// A profile can be reopened while an old program is still shutting down. The
// profile keeps its bot id, but its new link must survive the old owner's Drop.
static LINK_FILES: Mutex<()> = Mutex::new(());
fn files() -> MutexGuard<'static, ()> {
    LINK_FILES.lock().unwrap_or_else(|e| e.into_inner())
}
struct Lease {
    id: String,
    digest: [u8; 32],
}
impl Lease {
    fn current(&self, data: &std::path::Path) -> Option<PathBuf> {
        let path = ghost_door::link::path(data, &self.id)?;
        let actual = ghost_door::link::read(&path)?;
        let digest: [u8; 32] = Sha256::digest(actual.secret().as_bytes()).into();
        (digest == self.digest).then_some(path)
    }
    fn remove_current(&self, data: &std::path::Path) {
        if self.current(data).is_some() {
            crate::bot_link_file::forget(data, &self.id);
        }
    }
}

struct Links {
    data: PathBuf,
    profile: String,
    service: Service,
    ids: Mutex<HashMap<String, Lease>>,
}
impl Links {
    fn ids(&self) -> MutexGuard<'_, HashMap<String, Lease>> {
        self.ids
            .lock()
            .unwrap_or_else(|failure| failure.into_inner())
    }

    fn prepare(
        &self,
        extension: &str,
        name: &str,
        given: &ExtensionGiven,
    ) -> Result<ExtensionLink, String> {
        let mut ids = self.ids();
        let _guard = files();
        let file = if let Some(lease) = ids.get(extension) {
            lease
                .current(&self.data)
                .ok_or("The extension's link disappeared. Switch the extension off and on.")?
        } else {
            let new = self
                .service
                .start_extension(&self.profile, extension, name, given)
                .map_err(|_| "Ghost could not start the extension's link.")?;
            let address = format!("https://localhost/{}", new.secret());
            let path = match crate::bot_link_file::keep(&self.data, &new.id, &address) {
                Ok(path) => path,
                Err(_) => {
                    let _ = self
                        .service
                        .change_extension(&self.profile, extension, None);
                    return Err("Ghost could not save the extension's private link.".into());
                }
            };
            ids.insert(
                extension.to_owned(),
                Lease {
                    id: new.id,
                    digest: Sha256::digest(address.as_bytes()).into(),
                },
            );
            path
        };
        // PATH is rebuilt by the extension runner and includes no project variables.
        let executable =
            crate::command_path::executable().map_err(|_| "Ghost could not locate its command.")?;
        let command = executable.parent().map(PathBuf::from);
        Ok(ExtensionLink {
            set: vec![
                (ghost_door::link::FILE_ENV.into(), file.into_os_string()),
                ("GHOST_COMMAND".into(), executable.into_os_string()),
                ("GHOST_DATA_DIR".into(), self.data.clone().into_os_string()),
            ],
            command,
        })
    }
}

impl Drop for Links {
    fn drop(&mut self) {
        let ids = self.ids();
        let _guard = files();
        for lease in ids.values() {
            lease.remove_current(&self.data);
        }
    }
}

impl ExtensionLinks for Links {
    fn open<'a>(
        &'a self,
        extension: &'a str,
        name: &'a str,
        given: &'a ExtensionGiven,
    ) -> BoxFuture<'a, Result<ExtensionLink, String>> {
        Box::pin(async move { self.prepare(extension, name, given) })
    }
    fn give<'a>(
        &'a self,
        extension: &'a str,
        given: &'a ExtensionGiven,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            self.service
                .change_extension(&self.profile, extension, Some(given))
                .map_err(|_| "Ghost could not change the extension's permissions.".into())
        })
    }
    fn forget<'a>(&'a self, extension: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let mut ids = self.ids();
            let _guard = files();
            if ids
                .get(extension)
                .is_some_and(|lease| lease.current(&self.data).is_none())
            {
                ids.remove(extension);
                return;
            }
            let _ = self
                .service
                .change_extension(&self.profile, extension, None);
            if let Some(lease) = ids.remove(extension) {
                lease.remove_current(&self.data);
            }
        })
    }
    fn link_of(&self, extension: &str) -> Option<String> {
        self.ids().get(extension).map(|lease| lease.id.clone())
    }
    fn whose(&self, link: &str) -> Option<String> {
        self.ids()
            .iter()
            .find(|(_, lease)| lease.id == link)
            .map(|(key, _)| key.clone())
    }
}

const ENABLED: &str = "extensions-enabled";
pub(crate) fn start(app: &tauri::AppHandle, rt: &tokio::runtime::Handle) {
    let state = app.state::<AppState>();
    let (Some(chats), Some(profile), Some(data), Ok(service)) = (
        state.chats(),
        state.profile(),
        state.data_dir(),
        crate::remote::service(app),
    ) else {
        return;
    };
    if chats.manager.extensions().is_some() {
        return;
    }
    let extensions = Extensions::new(ExtensionParts {
        profile: chats.profile_dir.clone(),
        store: chats.store.clone(),
        env: chats.services.outside.env.clone(),
        registry: chats.registry.clone(),
        redactor: chats.services.redactor.clone(),
        links: Arc::new(Links {
            data: data.into(),
            profile: profile.id,
            service,
            ids: Mutex::default(),
        }),
        app_version: state.app_version(),
        rt: rt.clone(),
    });
    let mut changes = extensions.changes();
    chats.manager.set_extensions(extensions);
    chats
        .manager
        .set_extensions_on(chats.profile_dir.join(ENABLED).is_file());
    let app = app.clone();
    rt.spawn(async move {
        while !matches!(
            changes.recv().await,
            Err(tokio::sync::broadcast::error::RecvError::Closed)
        ) {
            let _ = app.emit_to(crate::window::MAIN_WINDOW, "ghost-extensions-changed", ());
        }
    });
}

fn unavailable() -> AppError {
    AppError::invalid_argument("Extensions are unavailable in this profile.")
}
#[tauri::command]
#[specta::specta]
pub async fn extensions_enabled(state: State<'_, AppState>, on: bool) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let marker = state
        .chats()
        .ok_or_else(unavailable)?
        .profile_dir
        .join(ENABLED);
    sessions.extensions().ok_or_else(unavailable)?;
    if on {
        if !marker.is_file() {
            std::fs::File::create_new(marker).map_err(|_| unavailable())?;
        }
    } else if let Err(error) = std::fs::remove_file(marker)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(AppError::invalid_argument(
            "Ghost could not save the change. Check this profile's folder permissions.",
        ));
    }
    sessions.set_extensions_on(on);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn extension_list(state: State<'_, AppState>) -> Result<ExtensionList, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions.list().await.map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_look(
    state: State<'_, AppState>,
    kind: ExtensionSourceKind,
    address: String,
) -> Result<ExtensionPreview, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .look(kind, &address)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_look_again(
    state: State<'_, AppState>,
    id: String,
) -> Result<ExtensionPreview, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .look_again(&id)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_check(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<ExtensionUpdate>, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .check(&id, true)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_add(
    state: State<'_, AppState>,
    token: String,
    given: ExtensionGiven,
) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .add(&token, given)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_set_on(
    state: State<'_, AppState>,
    id: String,
    on: bool,
) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .set_on(&id, on)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_give(
    state: State<'_, AppState>,
    id: String,
    given: ExtensionGiven,
) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .give(&id, given)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_remove(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .remove(&id)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_runs(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<ExtensionRun>, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .runs(&id)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_cards(
    state: State<'_, AppState>,
    chat_id: String,
) -> Result<Vec<ExtensionCard>, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .cards(&chat_id)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_drop_card(
    state: State<'_, AppState>,
    chat_id: String,
    id: String,
) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .drop_card(&chat_id, &id)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_press(
    state: State<'_, AppState>,
    id: String,
    command: String,
    chat_id: Option<String>,
) -> Result<ExtensionAnswer, AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions
        .press(&id, &command, chat_id)
        .await
        .map_err(AppError::invalid_argument)
}

#[tauri::command]
#[specta::specta]
pub async fn extension_stop(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let sessions = state.sessions()?;
    let extensions = sessions.extensions().ok_or_else(unavailable)?;
    extensions.stop(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_old_extension_does_not_read_or_remove_its_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let id = "testExtension";
        let address = format!("https://localhost/{id}.{}", "a".repeat(43));
        let file = crate::bot_link_file::keep(path, id, &address).unwrap();
        let old = Lease {
            id: id.into(),
            digest: Sha256::digest(address.as_bytes()).into(),
        };
        assert!(old.current(path).is_some());
        let newer = format!("https://localhost/{id}.{}", "b".repeat(43));
        crate::bot_link_file::keep(path, id, &newer).unwrap();
        assert!(old.current(path).is_none());
        old.remove_current(path);
        assert!(file.is_file());
    }
}
