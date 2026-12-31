//! The app and a terminal can start one another. A request names a folder for New chat only.
//! Retain it until the current profile has loaded and the main page has subscribed.
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager};

use crate::{state::AppState, sync::lock, window::MAIN_WINDOW};

#[derive(Default)]
struct Pending(Mutex<Option<(String, String)>>);

/// On Unix, the installed program doubles as the terminal command. A bare launch and all
/// desktop switches go on to Tauri. Windows has a separate console program.
#[cfg(unix)]
pub fn run_from_args() -> Option<i32> {
    use ghost_command::App;
    let mut words = std::env::args_os().skip(1).peekable();
    if !ghost_command::words::is_word(words.peek()?) {
        return None;
    }
    let app = crate::login_start::program().map_or(App::Unknown, |path| {
        #[cfg(target_os = "macos")]
        if let Some(bundle) = path
            .ancestors()
            .find(|p| p.extension().is_some_and(|ext| ext == "app"))
        {
            return App::Bundle(bundle.to_owned());
        }
        App::Program(path)
    });
    Some(ghost_command::run(words, app))
}

pub fn setup(app: &AppHandle) {
    app.manage(Pending::default());
    from_args(
        app,
        std::env::args_os().filter_map(|word| word.into_string().ok()),
    );
}

pub fn from_args(app: &AppHandle, args: impl IntoIterator<Item = String>) {
    let mut args = args.into_iter().skip(1);
    if args.next().as_deref() != Some(ghost_command::start::FOLDER_SWITCH) {
        return;
    }
    let Some(folder) = args.next().filter(|_| args.next().is_none()) else {
        return;
    };
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if let Some(profile) = state.profile() {
        let _ = offer(app, &profile.id, folder);
    }
}

pub(crate) fn offer(app: &AppHandle, profile: &str, folder: String) -> Result<(), &'static str> {
    if !valid_folder(&folder) {
        return Err("Choose an existing folder on this computer.");
    }
    let pending = app
        .try_state::<Pending>()
        .ok_or("The window is still opening.")?;
    *lock(&pending.0) = Some((profile.to_owned(), folder));
    // Only a wake-up signal. The path is never broadcast to another webview.
    let _ = app.emit_to(MAIN_WINDOW, "ghost-command-open", ());
    Ok(())
}

fn valid_folder(folder: &str) -> bool {
    let path = Path::new(folder);
    !folder.chars().any(char::is_control) && path.is_absolute() && path.is_dir()
}

pub(crate) fn clear(app: &AppHandle) {
    if let Some(pending) = app.try_state::<Pending>() {
        *lock(&pending.0) = None;
    }
}

#[tauri::command(async)]
#[specta::specta]
pub fn terminal_take_folder(webview: tauri::Webview, profile: String) -> Option<String> {
    let app = webview.app_handle();
    if webview.label() != MAIN_WINDOW || app.state::<AppState>().profile()?.id != profile {
        return None;
    }
    lock(&app.state::<Pending>().0)
        .take_if(|(id, _)| *id == profile)
        .map(|(_, folder)| folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_folder_request_needs_a_real_absolute_directory() {
        let scratch = tempfile::tempdir().unwrap();
        let directory = scratch.path().to_str().unwrap();
        assert!(valid_folder(directory));
        assert!(!valid_folder("."));
        assert!(!valid_folder(&format!("{directory}\n")));
        assert!(!valid_folder(
            scratch.path().join("missing").to_str().unwrap()
        ));
        let file = scratch.path().join("file");
        std::fs::write(&file, b"").unwrap();
        assert!(!valid_folder(file.to_str().unwrap()));
    }
}
