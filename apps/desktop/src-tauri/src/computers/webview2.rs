//! What WebView2 does for these pages on Windows beside what wry wraps: whether a page loaded, a
//! page or an engine that ended, no frame at all inside the page, a hidden page's memory, and each
//! computer's own profile, which goes with the computer.
//!
//! WebView2 is COM: every call is `unsafe` by its bindings. Each is made on the thread that
//! created the page, on a live interface, with arguments that outlive the call.
#![allow(unsafe_code)]

use std::sync::Weak;

use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    ClearBrowsingDataCompletedHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, ProcessFailedEventHandler,
};
use windows::core::{BOOL, Interface, PWSTR};
use wry::WebViewExtWindows;

use super::{Loaded, Service};

/// Wires a new page's events to its computer.
pub(super) fn attach(page: &wry::WebView, service: &Weak<Service>, id: &str, opening: u64) {
    let core = page.webview();
    let mut token = 0i64;

    let weak = service.clone();
    let computer = id.to_owned();
    let completed = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
        let (Some(args), Some(service)) = (args, weak.upgrade()) else {
            return Ok(());
        };
        let mut success = BOOL::default();
        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
        // SAFETY: plain reads of the event's arguments, which live as long as this call.
        unsafe {
            let _ = args.IsSuccess(&mut success);
            let _ = args.WebErrorStatus(&mut status);
        }
        if success.as_bool() {
            service.loaded(&computer, opening, Loaded::Yes);
        } else if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
            // Cancelled is a link this window would not follow here: the page is as it was.
            service.loaded(&computer, opening, Loaded::No);
        }
        Ok(())
    }));
    // SAFETY: `core` is this page's live WebView2, used on the thread that created it; the handler
    // owns everything it touches.
    let _ = unsafe { core.add_NavigationCompleted(&completed, &mut token) };

    // The page has no frame of its own, and its website allows none: nothing loads in one here
    // whatever either says. wry's rule asks about the page itself only on this system.
    let frames = NavigationStartingEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            // SAFETY: as above.
            let _ = unsafe { args.SetCancel(true) };
        }
        Ok(())
    }));
    // SAFETY: as above.
    let _ = unsafe { core.add_FrameNavigationStarting(&frames, &mut token) };

    let weak = service.clone();
    let computer = id.to_owned();
    let failed = ProcessFailedEventHandler::create(Box::new(move |_, args| {
        let (Some(args), Some(service)) = (args, weak.upgrade()) else {
            return Ok(());
        };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        // SAFETY: as above.
        let _ = unsafe { args.ProcessFailedKind(&mut kind) };
        let whole = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
        if whole
            || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
            || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
        {
            service.ended(&computer, opening, whole);
        }
        Ok(())
    }));
    // SAFETY: as above.
    let _ = unsafe { core.add_ProcessFailed(&failed, &mut token) };
}

fn profile(page: &wry::WebView) -> windows::core::Result<ICoreWebView2Profile> {
    // SAFETY: a live WebView2 on its own thread.
    unsafe { page.webview().cast::<ICoreWebView2_13>()?.Profile() }
}

/// Whether the page keeps its data in the computer's own profile. An engine too old for profiles
/// builds the page all the same, in one that every computer would share.
pub(super) fn keeps_apart(page: &wry::WebView, id: &str) -> bool {
    let mut name = PWSTR::null();
    profile(page).is_ok_and(|profile| {
        // SAFETY: as above; `name` is freed by `take_pwstr`.
        unsafe { profile.ProfileName(&mut name) }.is_ok()
            && webview2_com::take_pwstr(name).eq_ignore_ascii_case(id)
    })
}

/// A page nobody looks at gives back what memory it can, and takes it again when it shows.
pub(super) fn rest(page: &wry::WebView, resting: bool) {
    let level = if resting {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    // SAFETY: as above.
    unsafe {
        if let Ok(core) = page.webview().cast::<ICoreWebView2_19>() {
            let _ = core.SetMemoryUsageTargetLevel(level);
        }
    }
}

/// Empties a computer's profile and has the engine delete it. The folder goes when the engine ends;
/// `emptied` is called once nothing is in it any more, or at once when that cannot be asked for.
pub(super) fn forget(page: &wry::WebView, emptied: impl FnOnce() + 'static) {
    let Ok(profile) = profile(page) else {
        return emptied();
    };
    let emptied = std::cell::Cell::new(Some(emptied));
    let delete = profile.clone();
    let cleared = ClearBrowsingDataCompletedHandler::create(Box::new(move |_| {
        // SAFETY: as above. It closes the pages of this profile, of which this one is the only one.
        unsafe {
            if let Ok(profile) = delete.cast::<ICoreWebView2Profile8>() {
                let _ = profile.Delete();
            }
        }
        if let Some(emptied) = emptied.take() {
            emptied();
        }
        Ok(())
    }));
    // SAFETY: as above; the handler owns everything it touches.
    let _ = unsafe {
        profile
            .cast::<ICoreWebView2Profile2>()
            .and_then(|profile| profile.ClearBrowsingDataAll(&cleared))
    };
}
