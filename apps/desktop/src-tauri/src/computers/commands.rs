//! What Ghost's own window asks for. The computers' pages never reach these: they are no webviews of
//! Tauri's.

use std::sync::Arc;

use tauri::AppHandle;

use super::{ComputerTarget, OtherComputer, OtherComputers, RemovedComputer, Service};
use crate::browser::BrowserRect;
use crate::error::{AppError, AppErrorCode};
use crate::sync::lock;

fn service(app: &AppHandle) -> Result<Arc<Service>, AppError> {
    super::service(app).ok_or_else(|| {
        AppError::new(
            AppErrorCode::Internal,
            "Other computers are not available in this run.",
        )
    })
}

/// The other computers, in the sidebar's order.
#[tauri::command]
#[specta::specta]
pub async fn computers_list(app: AppHandle) -> Result<OtherComputers, AppError> {
    service(&app)?.list().await
}

/// Adds the computer that `link`, a pairing link made there, is of. Answers once it has.
#[tauri::command]
#[specta::specta]
pub async fn computers_add(app: AppHandle, link: String) -> Result<OtherComputer, AppError> {
    service(&app)?.add(&link).await
}

/// Stops adding a computer: nothing is kept of it.
#[tauri::command]
#[specta::specta]
pub async fn computers_add_cancel(app: AppHandle) -> Result<(), AppError> {
    service(&app)?.cancel_add();
    Ok(())
}

/// Brings a computer's page up, on `chat` when one is named. With `again` a computer that does not
/// answer is asked once more now.
#[tauri::command]
#[specta::specta]
pub async fn computers_show(
    app: AppHandle,
    id: String,
    chat: Option<String>,
    again: bool,
) -> Result<(), AppError> {
    service(&app)?.show(&id, chat, again).await
}

/// Puts a computer's page over the place of a chat (`rect`, in the window's CSS pixels), or hides
/// it (no `rect`, or not `visible`).
#[tauri::command]
#[specta::specta]
pub async fn computers_place(
    app: AppHandle,
    id: Option<String>,
    rect: Option<BrowserRect>,
    visible: bool,
) -> Result<(), AppError> {
    service(&app)?.place(id, rect, visible).await
}

/// The page as it shows, as a JPEG data URL, to stand in for it while something of Ghost's opens
/// over it (`None` where the engine cannot take one).
#[tauri::command]
#[specta::specta]
pub async fn computers_picture(app: AppHandle, id: String) -> Result<Option<String>, AppError> {
    service(&app)?.picture(id).await
}

/// Gives the page over the place of a chat the keyboard.
#[tauri::command]
#[specta::specta]
pub async fn computers_focus(app: AppHandle, id: String) -> Result<(), AppError> {
    service(&app)?
        .on_main("computers_focus", move || super::pages::focus(&id))
        .await
}

/// Ghost opened something of its own over the page: the keyboard comes back to it.
#[tauri::command]
#[specta::specta]
pub async fn computers_take_keyboard(app: AppHandle) -> Result<(), AppError> {
    let window = app.clone();
    service(&app)?
        .on_main("computers_keyboard", move || {
            super::pages::take_keyboard(&window);
        })
        .await
}

/// Whether Ghost's own window is dark now, for the pages in it.
#[tauri::command]
#[specta::specta]
pub async fn computers_look(app: AppHandle, dark: bool) -> Result<(), AppError> {
    service(&app)?.set_dark(dark);
    Ok(())
}

/// Takes a computer off the list, and has it forget this one if it can be reached.
#[tauri::command]
#[specta::specta]
pub async fn computers_remove(app: AppHandle, id: String) -> Result<RemovedComputer, AppError> {
    service(&app)?.remove(&id).await
}

/// Where a pressed notification leads, once: it survives a window that was still loading.
#[tauri::command]
#[specta::specta]
pub async fn computers_take_navigation(app: AppHandle) -> Result<Option<ComputerTarget>, AppError> {
    let service = service(&app)?;
    let target = lock(&service.inner).target.take();
    Ok(target)
}
