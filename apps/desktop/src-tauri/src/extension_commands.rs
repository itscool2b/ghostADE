//! Local extensions. Each program gets only its own command link. The door checks its
//! process tree, active profile and live permissions again on every request.
use crate::{error::AppError, state::AppState};
use ghost_core::extensions::{ExtensionLink, ExtensionLinks, ExtensionParts, Extensions};
use ghost_protocol::extensions::*;
use ghost_remote::{BoxFuture, Service};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{Emitter, Manager, State};

struct Links {
    data: PathBuf,
    profile: String,
    service: Service,
    ids: Mutex<HashMap<String, String>>,
}
impl Links {
    fn ids(&self) -> MutexGuard<'_, HashMap<String, String>> {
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
        let file = if let Some(id) = ids.get(extension) {
            ghost_door::link::path(&self.data, id)
                .filter(|path| path.is_file())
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
            ids.insert(extension.to_owned(), new.id);
            path
        };
        // PATH is rebuilt by the extension runner and includes no project variables.
        let command = std::env::current_exe().ok().and_then(|exe| {
            let parent = exe.parent()?;
            let bin = parent.join("bin");
            Some(
                if bin
                    .join(if cfg!(windows) { "ghost.exe" } else { "ghost" })
                    .is_file()
                {
                    bin
                } else {
                    parent.to_owned()
                },
            )
        });
        Ok(ExtensionLink {
            set: vec![(ghost_door::link::FILE_ENV.into(), file.into_os_string())],
            command,
        })
    }
}

impl Drop for Links {
    fn drop(&mut self) {
        for id in self.ids().values() {
            crate::bot_link_file::forget(&self.data, id);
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
            let _ = self
                .service
                .change_extension(&self.profile, extension, None);
            if let Some(id) = ids.remove(extension) {
                crate::bot_link_file::forget(&self.data, &id);
            }
        })
    }
    fn link_of(&self, extension: &str) -> Option<String> {
        self.ids().get(extension).cloned()
    }
    fn whose(&self, link: &str) -> Option<String> {
        self.ids()
            .iter()
            .find(|(_, id)| *id == link)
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
