//! What any native page over the window needs, whoever it belongs to: whether this system can show
//! one, where it goes, whether it shows, who has the keyboard, and a picture of it.
//!
//! Two parts of Ghost hold such pages: the browser beside the chat ([`super::host`]) and the
//! person's other computers ([`crate::computers`]). They share this and nothing else. The browser's
//! tabs, history, data and agent tools do not know the computers' pages, and nothing here can reach
//! them: a page is lent to these functions by whoever owns it.
//!
//! Everything here runs on the window's thread, but for [`Taking::jpeg`].

use super::{BrowserRect, host};

/// Why no page can be shown over the window here (Linux on a display Ghost does not know).
pub(crate) fn unavailable() -> bool {
    host::unavailable().is_some()
}

/// Whether the window's own page may have asked for this place.
pub(crate) fn usable(at: &BrowserRect) -> bool {
    at.usable()
}

/// A place as wry takes one.
pub(crate) fn bounds(at: &BrowserRect) -> wry::Rect {
    host::rect(at)
}

/// Moves a page.
pub(crate) fn place(page: &wry::WebView, at: &BrowserRect) {
    host::set_bounds(page, at);
}

/// Shows or hides a page.
pub(crate) fn show(page: &wry::WebView, visible: bool) {
    host::set_visible(page, visible);
}

/// Whether the window's keys go to this page, asked before it hides: Windows and macOS leave them
/// with a page nobody sees, and what is typed from then on is lost. [`give_keyboard_back`] comes
/// next, once nothing of the page's owner is borrowed: it sends messages to the window. On Linux
/// the page has let go of them when this answers.
pub(crate) fn had_keyboard(page: &wry::WebView) -> bool {
    #[cfg(target_os = "linux")]
    {
        super::gtk_layer::release(page)
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        host::has_keyboard(page)
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = page;
        false
    }
}

/// Ghost's own page has the window's keys again.
pub(crate) fn give_keyboard_back(app: &tauri::AppHandle) {
    #[cfg(not(target_os = "linux"))]
    {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window(crate::window::MAIN_WINDOW) {
            let own: &tauri::Webview = window.as_ref();
            let _ = own.set_focus();
        }
    }
    #[cfg(target_os = "linux")]
    let _ = app;
}

/// Builds a page in the window off Windows and macOS: on Wayland a widget in a holder over the
/// app's page, placed by the holder; on X11 a child window, placed by its own bounds. `page` gets
/// the bounds to build with.
#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn build_in_window<'a>(
    window: &tauri::WebviewWindow,
    bounds: &BrowserRect,
    page: impl FnOnce(&BrowserRect) -> wry::WebViewBuilder<'a>,
) -> wry::Result<wry::WebView> {
    #[cfg(target_os = "linux")]
    if let Some(holder) = super::gtk_layer::installed()
        .then(|| super::gtk_layer::holder((bounds.width, bounds.height)))
        .flatten()
    {
        use wry::WebViewBuilderExtUnix;
        let inside = BrowserRect {
            x: 0.0,
            y: 0.0,
            ..*bounds
        };
        let built = page(&inside).build_gtk(&holder);
        super::gtk_layer::adopt(&holder, built.as_ref().ok());
        return built;
    }
    page(bounds).build_as_child(window)
}

/// Settles a Linux page's sound and video before its first load, and says when its process ends.
#[cfg(target_os = "linux")]
pub(crate) fn settle(page: &wry::WebView, ended: impl Fn() + 'static) {
    use wry::WebViewExtUnix;
    let view = page.webview();
    if !super::media::available() {
        super::media::turn_off(&view);
    }
    super::media::watch(&view, ended);
}

/// A picture the engine was asked for, read off the window's thread.
pub(crate) struct Taking(
    #[cfg(windows)] tokio::sync::oneshot::Receiver<Result<String, String>>,
    #[cfg(target_os = "linux")]
    tokio::sync::oneshot::Receiver<Result<super::snapshot::Picture, super::BrowserError>>,
);

/// How good a picture that stands in for a page is, and how long one may take.
#[cfg(any(windows, target_os = "linux"))]
const QUALITY: u8 = 82;
#[cfg(any(windows, target_os = "linux"))]
const TAKES_AT_MOST: std::time::Duration = std::time::Duration::from_secs(5);

/// Asks the engine for a picture of what a page shows, to stand in for the page while something of
/// Ghost's opens over it. `None` where the engine takes none (macOS).
pub(crate) fn picture(page: &wry::WebView) -> Option<Taking> {
    #[cfg(windows)]
    {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let params = serde_json::json!({
            "format": "jpeg",
            "quality": QUALITY,
            "fromSurface": true,
        });
        super::webview2::call(page, "Page.captureScreenshot", &params.to_string(), sender);
        Some(Taking(receiver))
    }
    #[cfg(target_os = "linux")]
    {
        use wry::WebViewExtUnix;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        super::snapshot::take(&page.webview(), super::snapshot::Region::Visible, sender);
        Some(Taking(receiver))
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = page;
        None
    }
}

impl Taking {
    /// The picture as a JPEG data URL; `None` when none came.
    pub(crate) async fn jpeg(self) -> Option<String> {
        #[cfg(windows)]
        let bytes = {
            let reply = tokio::time::timeout(TAKES_AT_MOST, self.0)
                .await
                .ok()?
                .ok()?
                .ok()?;
            let reply: serde_json::Value = serde_json::from_str(&reply).ok()?;
            Some(reply["data"].as_str()?.to_owned())
        };
        #[cfg(target_os = "linux")]
        let bytes = {
            let picture = tokio::time::timeout(TAKES_AT_MOST, self.0)
                .await
                .ok()?
                .ok()?
                .ok()?;
            let shot = super::Shot::Viewport { quality: QUALITY };
            tauri::async_runtime::spawn_blocking(move || {
                super::snapshot::encode(&picture, None, shot)
            })
            .await
            .ok()?
            .ok()
        };
        #[cfg(not(any(windows, target_os = "linux")))]
        let bytes: Option<String> = None;
        bytes.map(|bytes| format!("data:image/jpeg;base64,{bytes}"))
    }
}
