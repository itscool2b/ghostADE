//! A separate local page. Register keys only after the user asks, and never let that page call
//! arbitrary commands on an existing chat or control the system shortcut itself.

mod capture;

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use ghost_protocol::{composer::ComposerInput, start::StartChoices, workspace::ProjectChatCreate};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl,
    WebviewWindow, Wry, ipc::Invoke, webview::WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::{error::AppError, native_shell::NativeShell, state::AppState, sync::lock, window};

pub const LABEL: &str = "quick";

#[derive(Default)]
struct Quick {
    active: Mutex<Option<Shortcut>>,
    last_failed: Mutex<Option<String>>,
    serial: Arc<tokio::sync::Mutex<()>>,
    making: AtomicBool,
    ready: AtomicBool,
    asked: AtomicBool,
    available: AtomicBool,
    profile: Mutex<Option<String>>,
    sent: Mutex<Option<String>>,
    submitting: AtomicBool,
}

fn wayland() -> bool {
    cfg!(target_os = "linux")
        && (std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE")
                .is_ok_and(|name| name.eq_ignore_ascii_case("wayland")))
}

fn parse(keys: &str) -> Result<Shortcut, AppError> {
    let bad = || {
        AppError::invalid_argument(
            "Use Ctrl+Alt+Space or two modifiers and a letter. Avoid Ctrl+Alt with a letter.",
        )
    };
    if keys.len() > 64 {
        return Err(bad());
    }
    let key = keys.parse::<Shortcut>().map_err(|_| bad())?;
    let mods = key.mods;
    if key.key == Code::Space
        && ((cfg!(target_os = "macos") && mods == Modifiers::ALT)
            || (mods.contains(Modifiers::CONTROL) && mods.contains(Modifiers::ALT)))
    {
        return Ok(key);
    }
    let letter = (key.key as u32) >= (Code::KeyA as u32) && (key.key as u32) <= (Code::KeyZ as u32);
    if !letter
        || !mods.contains(Modifiers::SHIFT)
        || !mods.intersects(Modifiers::CONTROL | Modifiers::SUPER)
        || mods.contains(Modifiers::ALT)
    {
        return Err(bad());
    }
    Ok(key)
}

pub fn setup(app: &AppHandle) {
    app.manage(Quick::default());
    if app.state::<AppState>().launch.is_smoke() || wayland() {
        return;
    }
    let plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app: &AppHandle, key, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if lock(&app.state::<Quick>().active).as_ref() == Some(key) {
                wake(app.clone());
            }
        })
        .build();
    // Failure to create the OS manager must never keep the main window from opening.
    if app.plugin(plugin).is_ok() {
        app.state::<Quick>()
            .available
            .store(true, Ordering::Release);
    }
}

fn supports(command: &str) -> bool {
    matches!(
        command,
        "quick_ready"
            | "quick_submit"
            | "quick_open"
            | "quick_capture"
            | "quick_hide"
            | "quick_status"
            | "status_subscribe"
            | "setup_snapshot"
            | "app_info"
            | "workspace_snapshot"
            | "chats_list"
            | "agents_list"
            | "agent_maintenance"
            | "agent_auth_status"
            | "storage_status"
            | "env_status"
            | "new_chat_lists"
            | "composer_stage"
            | "composer_finish_staged"
            | "composer_text"
            | "composer_staged_preview"
            | "dictation_model"
            | "dictation_start"
            | "dictation_cancel"
            | "dictation_stop"
    )
}

fn permitted(command: &str, body: &tauri::ipc::InvokeBody) -> bool {
    if !supports(command) {
        return false;
    }
    // File bytes arrive through a native file picker or paste. The secondary webview
    // cannot stage a path, read an existing chat's file or promote an attachment into one.
    match command {
        "composer_stage" | "composer_finish_staged" | "composer_text" => {
            let tauri::ipc::InvokeBody::Json(value) = body else {
                return false;
            };
            let field = if command == "composer_stage" {
                "path"
            } else {
                "chatId"
            };
            value.get(field).is_some_and(serde_json::Value::is_null)
        }
        _ => true,
    }
}

pub fn bounded(
    handler: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    move |call| {
        if call.message.webview_ref().label() == LABEL
            && (!current(call.message.webview_ref().app_handle())
                || !permitted(call.message.command(), call.message.payload()))
        {
            call.resolver
                .reject("This command is unavailable in the quick window.");
            return true;
        }
        handler(call)
    }
}

fn unavailable() -> AppError {
    AppError::invalid_argument(if wayland() {
        "The quick window needs global shortcuts. This Wayland session does not offer them to Ghost."
    } else {
        "Global shortcuts are unavailable on this desktop."
    })
}

fn release(app: AppHandle, key: Shortcut) {
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.global_shortcut().unregister(key);
    });
}

/// A new registration is inert until the profile's write succeeds. Cancellation drops it.
pub(crate) struct Pending {
    app: AppHandle,
    _serial: tokio::sync::OwnedMutexGuard<()>,
    next: Option<Shortcut>,
    reserved: Option<Shortcut>,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if let Some(key) = self.reserved.take() {
            release(self.app.clone(), key);
        }
    }
}

impl Pending {
    pub(crate) fn finish(mut self, save: bool) {
        if !save {
            return;
        }
        let quick = self.app.state::<Quick>();
        let old = std::mem::replace(&mut *lock(&quick.active), self.next);
        self.reserved = None;
        *lock(&quick.last_failed) = None;
        if old != self.next
            && let Some(key) = old
        {
            release(self.app.clone(), key);
        }
        if self.next.is_some() {
            warm(self.app.clone());
        } else {
            destroy(&self.app);
        }
    }
}

pub(crate) async fn prepare(app: &AppHandle, keys: Option<String>) -> Result<Pending, AppError> {
    let quick = app.state::<Quick>();
    let serial =
        quick.serial.clone().try_lock_owned().map_err(|_| {
            AppError::invalid_argument("The shortcut is still changing. Try again.")
        })?;
    let next = keys.as_deref().map(parse).transpose()?;
    let mut pending = Pending {
        app: app.clone(),
        _serial: serial,
        next,
        reserved: None,
    };
    if let Some(key) = next
        && Some(key) != *lock(&quick.active)
    {
        if !quick.available.load(Ordering::Acquire) {
            return Err(unavailable());
        }
        // Carry the guard and the reservation through the blocking call, including cancellation.
        pending = tauri::async_runtime::spawn_blocking(move || {
            pending.app.global_shortcut().register(key).map_err(|_| {
                AppError::invalid_argument(
                    "Another app may be using these keys. Choose a different shortcut.",
                )
            })?;
            pending.reserved = Some(key);
            Ok::<_, AppError>(pending)
        })
        .await
        .map_err(|_| unavailable())??;
    }
    Ok(pending)
}

pub fn restore(app: &AppHandle, keys: Option<&str>) {
    let Some(quick) = app.try_state::<Quick>() else {
        return;
    };
    if !quick.available.load(Ordering::Acquire)
        || keys.is_none() && lock(&quick.active).is_none()
        || keys.is_some()
            && (lock(&quick.last_failed).as_deref() == keys
                || keys
                    .and_then(|s| parse(s).ok())
                    .is_some_and(|key| Some(key) == *lock(&quick.active)))
    {
        return;
    }
    let app = app.clone();
    let keys = keys.map(str::to_owned);
    tauri::async_runtime::spawn(async move {
        match prepare(&app, keys.clone()).await {
            Ok(change) => change.finish(true),
            Err(_) => *lock(&app.state::<Quick>().last_failed) = keys,
        }
    });
}

pub fn profile_changed(app: &AppHandle) {
    let Some(quick) = app.try_state::<Quick>() else {
        return;
    };
    if let Some(key) = lock(&quick.active).take() {
        release(app.clone(), key);
    }
    *lock(&quick.last_failed) = None;
    destroy(app);
}

fn destroy(app: &AppHandle) {
    let quick = app.state::<Quick>();
    quick.ready.store(false, Ordering::Release);
    quick.asked.store(false, Ordering::Release);
    *lock(&quick.profile) = None;
    *lock(&quick.sent) = None;
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

fn current(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let quick = app.state::<Quick>();
    !state.quit.is_leaving()
        && !state.profile_switching()
        && lock(&quick.active).is_some()
        && state
            .profile()
            .is_some_and(|p| lock(&quick.profile).as_deref() == Some(p.id.as_str()))
}

fn check(view: &Webview, focused: bool) -> Result<(), AppError> {
    let app = view.app_handle();
    if view.label() != LABEL
        || !current(app)
        || !app.state::<AppState>().pages.for_view(LABEL).is_current()
        || focused
            && !app
                .get_webview_window(LABEL)
                .is_some_and(|w| w.is_focused().unwrap_or(false))
    {
        return Err(AppError::invalid_argument(
            "Open the quick window in the active profile first.",
        ));
    }
    Ok(())
}

fn warm(app: AppHandle) {
    let quick = app.state::<Quick>();
    if app.get_webview_window(LABEL).is_some() || quick.making.swap(true, Ordering::AcqRel) {
        return;
    }
    let owner = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let quick = owner.state::<Quick>();
        *lock(&quick.profile) = owner.state::<AppState>().profile().map(|p| p.id);
        let dev = tauri::is_dev()
            .then(|| owner.config().build.dev_url.clone())
            .flatten();
        let origin = window::AppOrigin::current(false);
        if current(&owner) {
            let made =
                WebviewWindowBuilder::new(&owner, LABEL, WebviewUrl::App("index.html".into()))
                    .title("Quick window")
                    .inner_size(600., 260.)
                    .min_inner_size(320., 200.)
                    .center()
                    .always_on_top(true)
                    .decorations(false)
                    .shadow(true)
                    .skip_taskbar(true)
                    .visible(false)
                    .focused(false)
                    .resizable(false)
                    .disable_drag_drop_handler()
                    .on_navigation(move |url| window::is_app_url(url, origin, dev.as_ref()))
                    .build();
            if let Ok(window) = made {
                let other = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = other.hide();
                    }
                });
                if !current(&owner) {
                    let _ = window.destroy();
                }
            } else {
                quick.asked.store(false, Ordering::Release);
                tracing::warn!("could not make the quick window");
            }
        }
        quick.making.store(false, Ordering::Release);
    });
}

fn place(window: &WebviewWindow) {
    let monitor = window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(screen) = monitor else {
        let _ = window.center();
        return;
    };
    let work = screen.work_area();
    let scale = screen.scale_factor();
    let width = ((600. * scale).round() as u32).min(work.size.width);
    let height = ((260. * scale).round() as u32).min(work.size.height);
    let _ = window.set_size(PhysicalSize::new(width, height));
    let _ = window.set_position(PhysicalPosition::new(
        work.position.x + ((work.size.width - width) / 2) as i32,
        work.position.y + ((work.size.height - height) / 2) as i32,
    ));
}

fn wake(app: AppHandle) {
    if app.state::<AppState>().quit.is_leaving() || capture::exclusive() {
        return;
    }
    let quick = app.state::<Quick>();
    quick.asked.store(true, Ordering::Release);
    if !quick.ready.load(Ordering::Acquire) || app.get_webview_window(LABEL).is_none() {
        warm(app.clone());
        return;
    }
    if !current(&app) {
        return;
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        quick.asked.store(false, Ordering::Release);
        place(&window);
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit_to(LABEL, "quick-shown", ());
    }
}

#[tauri::command]
#[specta::specta]
pub async fn quick_ready(webview: Webview) -> Result<(), AppError> {
    check(&webview, false)?;
    let app = webview.app_handle();
    let quick = app.state::<Quick>();
    quick.ready.store(true, Ordering::Release);
    if quick.asked.load(Ordering::Acquire) {
        wake(app.clone());
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn quick_status(app: AppHandle) -> Option<String> {
    let quick = app.state::<Quick>();
    if !quick.available.load(Ordering::Acquire) {
        Some(if wayland() {
            "Global shortcuts are unavailable in this Wayland session.".into()
        } else {
            "Global shortcuts are unavailable on this desktop.".into()
        })
    } else if lock(&quick.last_failed).is_some() {
        Some("The saved keys are in use. Choose another shortcut.".into())
    } else {
        None
    }
}

#[tauri::command]
#[specta::specta]
pub async fn quick_show(app: AppHandle) -> Result<(), AppError> {
    if lock(&app.state::<Quick>().active).is_none() {
        return Err(AppError::invalid_argument(
            "Turn on Quick window in General settings.",
        ));
    }
    wake(app);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn quick_hide(webview: Webview) -> Result<(), AppError> {
    check(&webview, false)?;
    if let Some(window) = webview.app_handle().get_webview_window(LABEL) {
        let _ = window.hide();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn quick_open(webview: Webview) -> Result<(), AppError> {
    check(&webview, false)?;
    let app = webview.app_handle();
    let id = lock(&app.state::<Quick>().sent)
        .clone()
        .ok_or_else(|| AppError::invalid_argument("Send a message first."))?;
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
    let shell = app
        .try_state::<Arc<NativeShell>>()
        .ok_or_else(unavailable)?;
    shell.open_chat(app, &id);
    Ok(())
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
pub struct QuickRequest {
    pub agent_id: String,
    pub folder_id: Option<String>,
    pub choices: StartChoices,
    pub text: String,
    pub attachments: Vec<String>,
}

struct Sending<'a>(&'a AtomicBool);
impl Drop for Sending<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn quick_submit(webview: Webview, request: QuickRequest) -> Result<(), AppError> {
    check(&webview, true)?;
    let app = webview.app_handle();
    let quick = app.state::<Quick>();
    if request.attachments.len() > 8
        || request.text.trim().is_empty() && request.attachments.is_empty()
    {
        return Err(AppError::invalid_argument(
            "Add a message or up to eight files.",
        ));
    }
    if quick.submitting.swap(true, Ordering::AcqRel) {
        return Err(AppError::invalid_argument(
            "A message is already being sent.",
        ));
    }
    let _guard = Sending(&quick.submitting);
    let sessions = app.state::<AppState>().sessions()?;
    let chat = match request.folder_id {
        Some(folder_id) => {
            sessions
                .chat_project_create_with(
                    ProjectChatCreate {
                        agent_id: request.agent_id,
                        folder_id,
                        allow_busy_folder: false,
                    },
                    request.choices,
                )
                .await?
        }
        None => {
            sessions
                .chat_loose_create_with(&request.agent_id, Some(request.choices))
                .await?
        }
    };
    let id = chat.chat.id;
    let mut input = ComposerInput {
        text: request.text,
        ..Default::default()
    };
    for stage in request.attachments {
        if let Some(saved) = sessions.composer_finish_staged(Some(&id), stage).await? {
            input.attachments.push(saved.id);
        } else {
            return Err(AppError::invalid_argument("Attach the missing file again."));
        }
    }
    sessions.composer_send(&id, input).await?;
    *lock(&quick.sent) = Some(id);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn quick_capture(webview: Webview) -> Result<String, AppError> {
    use base64::Engine as _;
    check(&webview, true)?;
    let app = webview.app_handle();
    let window = app.get_webview_window(LABEL).ok_or_else(unavailable)?;
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .ok_or_else(unavailable)?;
    window.hide().map_err(|_| unavailable())?;
    tokio::time::sleep(Duration::from_millis(140)).await;
    let result = tauri::async_runtime::spawn_blocking(move || capture::screen(monitor)).await;
    if !current(app) {
        return Err(unavailable());
    }
    let _ = window.show();
    let _ = window.set_focus();
    let bytes = result.map_err(|_| unavailable())??;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcuts_do_not_absorb_typing_and_common_editing_commands() {
        for bad in [
            "",
            "a",
            "ctrl+c",
            "alt+e",
            "ctrl+alt+g",
            "ctrl+alt+delete",
            "Shift+Tab",
            "Ctrl+Shift",
            "Ctrl+Shift+Space+X",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(parse("Ctrl+Alt+Space").is_ok());
        assert!(parse("Ctrl+Shift+KeyG").is_ok());
        assert_eq!(parse("Alt+Space").is_ok(), cfg!(target_os = "macos"));
    }

    #[test]
    fn secondary_page_cannot_change_settings_or_act_on_an_existing_chat() {
        for name in [
            "chat_send",
            "setup_apply",
            "chat_delete",
            "chat_stop",
            "chat_steer",
            "quick_show",
            "bot_link",
            "composer_send",
        ] {
            assert!(!supports(name));
        }
        let body = |v| tauri::ipc::InvokeBody::Json(v);
        assert!(!permitted(
            "composer_stage",
            &body(serde_json::json!({"path":"file"}))
        ));
        assert!(permitted(
            "composer_stage",
            &body(serde_json::json!({"path":null,"bytes":[1]}))
        ));
        assert!(!permitted(
            "composer_finish_staged",
            &body(serde_json::json!({"chatId":"old"}))
        ));
        assert!(!permitted(
            "composer_text",
            &body(serde_json::json!({"chatId":"old"}))
        ));
        assert!(supports("quick_submit"));
        assert!(supports("status_subscribe"));
    }
}
