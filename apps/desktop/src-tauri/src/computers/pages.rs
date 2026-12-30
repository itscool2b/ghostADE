//! The pages themselves, on the window's thread: one for each computer that is open, a child of the
//! main window, over the place of a chat or hidden.
//!
//! Each is a webview of its own (wry) and not one of Tauri's: no command, protocol or key of Ghost's
//! reaches it. What it may do is decided here, as it is built:
//!
//! - it loads the remote page and nothing else ([`Site::is_page`]); what a person opens from it goes
//!   to their own browser, a new window never opens, a download never starts, and every permission
//!   a page can ask for is refused;
//! - it speaks to this window through one message handler, which believes the engine's word on
//!   where a message comes from and no other ([`Service::heard`]);
//! - it keeps its data in storage of its computer's own ([`super::storage`]).
//!
//! Every function here runs on the window's thread. None holds a borrow of the pages while wry
//! builds one, because WebView2 pumps window messages while it builds.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use tauri::Manager;
use wry::{NewWindowResponse, PageLoadEvent, PermissionResponse, WebViewBuilder};

use super::address::Site;
use super::storage::Shelf;
use super::{Loaded, Service, bridge};
use crate::browser::{BrowserRect, door};
use crate::native_colors::native_colors;
use crate::window::MAIN_WINDOW;

/// The size a page has before the window has ever placed one.
const DEFAULT_SIZE: (f64, f64) = (960.0, 720.0);
/// The most messages heard from one page in a second. One that says more is not one of ours, or is
/// out of order; the window's thread is not its to fill.
const MESSAGES_A_SECOND: u32 = 60;

struct View {
    page: wry::WebView,
    /// The page's context, which goes after it (Linux: each computer has its own).
    #[cfg(not(any(windows, target_os = "macos")))]
    _context: wry::WebContext,
}

#[derive(Default)]
struct Pages {
    views: HashMap<String, View>,
    /// The computer over the place of a chat, where, and whether its page shows.
    placed: Option<(String, BrowserRect, bool)>,
    /// The last size of that place, for pages that open hidden.
    size: Option<(f64, f64)>,
    /// The window is minimized or hidden: nothing shows.
    window_hidden: bool,
    #[cfg(windows)]
    environment: Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment>,
}

thread_local! {
    static PAGES: RefCell<Pages> = RefCell::new(Pages::default());
    /// The engine's data folder, which the first page builds with.
    #[cfg(windows)]
    static CONTEXT: RefCell<Option<wry::WebContext>> = const { RefCell::new(None) };
    /// When a link last left a page for the person's browser.
    static LAST_LEFT: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// One page, as it is to be built.
pub(super) struct Asked {
    pub id: String,
    pub opening: u64,
    pub address: String,
    pub site: Site,
    pub shelf: Shelf,
    pub dark: bool,
}

/// Opens a computer's page, hidden, in place of the one it may have had.
pub(super) fn open(service: &Arc<Service>, asked: &Asked) -> Result<(), String> {
    close(&service.app, &asked.id);
    let window = service
        .app
        .get_webview_window(MAIN_WINDOW)
        .ok_or("The window is not open.")?;
    let view = build(service, &window, asked)
        .map_err(|error| format!("The computer's page could not open: {error}"))?;
    #[cfg(windows)]
    {
        super::webview2::attach(
            &view.page,
            &Arc::downgrade(service),
            &asked.id,
            asked.opening,
        );
        super::webview2::rest(&view.page, true);
    }
    PAGES.with_borrow_mut(|pages| pages.views.insert(asked.id.clone(), view));
    // The window may have asked for this computer before its page was there.
    let placed = PAGES.with_borrow(|pages| pages.placed.clone());
    if let Some((id, at, visible)) = placed
        && id == asked.id
    {
        show(&id, &at, visible);
    }
    Ok(())
}

fn hidden_bounds() -> BrowserRect {
    let (width, height) = PAGES.with_borrow(|pages| pages.size.unwrap_or(DEFAULT_SIZE));
    BrowserRect {
        x: 0.0,
        y: 0.0,
        width,
        height,
    }
}

#[cfg(windows)]
fn build(
    service: &Arc<Service>,
    window: &tauri::WebviewWindow,
    asked: &Asked,
) -> Result<View, String> {
    use wry::{WebViewBuilderExtWindows, WebViewExtWindows};
    let weak = Arc::downgrade(service);
    let bounds = hidden_bounds();
    let environment = PAGES.with_borrow(|pages| pages.environment.clone());
    let page = match environment {
        Some(environment) => configure(WebViewBuilder::new(), &weak, asked, &bounds)
            .with_environment(environment)
            .build_as_child(window),
        None => CONTEXT.with_borrow_mut(|context| {
            let context = context.get_or_insert_with(|| {
                let folder = asked.shelf.engine();
                let _ = std::fs::create_dir_all(&folder);
                wry::WebContext::new(Some(folder))
            });
            configure(
                WebViewBuilder::new_with_web_context(context),
                &weak,
                asked,
                &bounds,
            )
            .build_as_child(window)
        }),
    }
    .map_err(|error| error.to_string())?;
    if !super::webview2::keeps_apart(&page, &asked.id) {
        return Err(
            "Ghost needs a newer Microsoft Edge WebView2 for this. Update it, then try again."
                .into(),
        );
    }
    let environment = page.environment();
    PAGES.with_borrow_mut(|pages| {
        pages.environment.get_or_insert(environment);
    });
    Ok(View { page })
}

#[cfg(target_os = "macos")]
fn build(
    service: &Arc<Service>,
    window: &tauri::WebviewWindow,
    asked: &Asked,
) -> Result<View, String> {
    use wry::WebViewBuilderExtDarwin;
    let weak = Arc::downgrade(service);
    let ended = weak.clone();
    let (id, opening) = (asked.id.clone(), asked.opening);
    // What WebKit keeps is WebKit's; the folder says there is something to look after.
    let _ = std::fs::create_dir_all(asked.shelf.root());
    let page = configure(WebViewBuilder::new(), &weak, asked, &hidden_bounds())
        .with_data_store_identifier(asked.shelf.store(&asked.id))
        .with_on_web_content_process_terminate_handler(move || {
            if let Some(service) = ended.upgrade() {
                service.ended(&id, opening, false);
            }
        })
        .build_as_child(window)
        .map_err(|error| error.to_string())?;
    Ok(View { page })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn build(
    service: &Arc<Service>,
    window: &tauri::WebviewWindow,
    asked: &Asked,
) -> Result<View, String> {
    let weak = Arc::downgrade(service);
    let folder = asked.shelf.folder(&asked.id);
    let _ = std::fs::create_dir_all(&folder);
    let mut context = wry::WebContext::new(Some(folder));
    let page = door::build_in_window(window, &hidden_bounds(), |bounds| {
        let builder = WebViewBuilder::new_with_web_context(&mut context);
        configure(builder, &weak, asked, bounds)
    })
    .map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::WebViewExt;
        use wry::WebViewExtUnix;
        let (id, opening) = (asked.id.clone(), asked.opening);
        let ended = weak.clone();
        door::settle(&page, move || {
            if let Some(service) = ended.upgrade() {
                service.ended(&id, opening, false);
            }
        });
        let id = asked.id.clone();
        page.webview().connect_load_failed(move |_, _, _, error| {
            // A load this window or a newer one stopped is no failure.
            if !error.matches(webkit2gtk::NetworkError::Cancelled)
                && !error.matches(webkit2gtk::PolicyError::FrameLoadInterruptedByPolicyChange)
                && let Some(service) = weak.upgrade()
            {
                service.loaded(&id, opening, Loaded::No);
            }
            // WebKit's own page about it does not come: the window says what happened.
            true
        });
    }
    // Only now, so that no document plays what this system cannot (`crate::browser::media`).
    page.load_url(&asked.address)
        .map_err(|error| error.to_string())?;
    Ok(View {
        page,
        _context: context,
    })
}

/// The switches these pages' engine starts with on Windows: wry's own, without turning off
/// SmartScreen, and without blanking a page whenever another window covers Ghost's.
#[cfg(windows)]
const ENGINE_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows";

/// A development build launched for a check may open these pages' own DevTools port
/// (`GHOST_COMPUTERS_DEBUG_PORT`). Release builds never read it.
#[cfg(windows)]
fn engine_args() -> String {
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("GHOST_COMPUTERS_DEBUG_PORT")
        .ok()
        .and_then(|port| port.trim().parse::<u16>().ok())
        .filter(|port| *port >= 1024)
    {
        return format!("{ENGINE_ARGS} --remote-debugging-port={port}");
    }
    ENGINE_ARGS.to_owned()
}

/// Everything a page may and may not do, the same on every system.
fn configure<'a>(
    builder: WebViewBuilder<'a>,
    service: &Weak<Service>,
    asked: &Asked,
    bounds: &BrowserRect,
) -> WebViewBuilder<'a> {
    let [red, green, blue] = native_colors(asked.dark).window;
    let mut builder = builder
        .with_bounds(door::bounds(bounds))
        .with_visible(false)
        .with_focused(false)
        .with_background_color((red, green, blue, 255))
        .with_devtools(cfg!(debug_assertions))
        .with_hotkeys_zoom(false)
        .with_clipboard(false)
        .with_general_autofill_enabled(false)
        // A page nobody looks at still hears of its computer (macOS suspends one otherwise).
        .with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
        .with_initialization_script(bridge::script(&asked.site, asked.dark))
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_download_started_handler(|_, _| false);
    #[cfg(windows)]
    {
        use wry::WebViewBuilderExtWindows;
        builder = builder
            .with_additional_browser_args(engine_args())
            .with_profile_name(asked.id.clone())
            // Reload, print, find and the like are a browser's, not a place in Ghost's window.
            .with_browser_accelerator_keys(cfg!(debug_assertions))
            .with_scroll_bar_style(wry::ScrollBarStyle::FluentOverlay);
    }
    // On Linux the address comes last (`build`).
    if !cfg!(target_os = "linux") {
        builder = builder.with_url(asked.address.clone());
    }

    let weak = service.clone();
    let (id, opening) = (asked.id.clone(), asked.opening);
    let flood = Cell::new((Instant::now(), 0));
    builder = builder.with_ipc_handler(move |request| {
        let (since, heard) = flood.get();
        let (since, heard) = if since.elapsed() >= Duration::from_secs(1) {
            (Instant::now(), 0)
        } else {
            (since, heard)
        };
        flood.set((since, heard + 1));
        if heard < MESSAGES_A_SECOND
            && let Some(service) = weak.upgrade()
        {
            service.heard(&id, opening, &request.uri().to_string(), request.body());
        }
    });

    let weak = service.clone();
    let (id, site) = (asked.id.clone(), asked.site.clone());
    builder = builder.with_navigation_handler(move |address| {
        if site.is_page(&address) {
            return true;
        }
        if let Some(service) = weak.upgrade() {
            leaves(&service, &id, &address);
        }
        false
    });

    let weak = service.clone();
    let id = asked.id.clone();
    builder = builder.with_new_window_req_handler(move |address, _| {
        if let Some(service) = weak.upgrade() {
            leaves(&service, &id, &address);
        }
        NewWindowResponse::Deny
    });

    let weak = service.clone();
    let (id, opening) = (asked.id.clone(), asked.opening);
    builder.with_on_page_load_handler(move |event, _| {
        // On Windows the engine's own word says more: whether anything came (`webview2::attach`).
        if !cfg!(windows)
            && matches!(event, PageLoadEvent::Finished)
            && let Some(service) = weak.upgrade()
        {
            service.loaded(&id, opening, Loaded::Yes);
        }
    })
}

/// A page's link leads elsewhere. Only the page the person looks at opens one, in their own
/// browser, and one at a time.
fn leaves(service: &Arc<Service>, id: &str, address: &str) {
    const APART: Duration = Duration::from_millis(400);
    let often = LAST_LEFT.get().is_some_and(|last| last.elapsed() < APART);
    if often || !is_shown(id) {
        return;
    }
    if let Some(address) = super::address::outside(address) {
        LAST_LEFT.set(Some(Instant::now()));
        service.open_outside(address);
    }
}

fn is_shown(id: &str) -> bool {
    PAGES.with_borrow(|pages| {
        !pages.window_hidden
            && pages
                .placed
                .as_ref()
                .is_some_and(|(placed, _, visible)| placed == id && *visible)
    })
}

fn with_page<T>(id: &str, work: impl FnOnce(&wry::WebView) -> T) -> Option<T> {
    PAGES.with_borrow(|pages| pages.views.get(id).map(|view| work(&view.page)))
}

/// Whether one of Ghost's shortcuts was pressed in the page the person has in front of them.
pub(super) fn pressed(id: &str) -> bool {
    is_shown(id)
}

/// Hands the page a message ([`bridge::Tell`]), if it is where it should be.
pub(super) fn tell(site: &Site, id: &str, script: &str) -> bool {
    with_page(id, |page| {
        page.url().is_ok_and(|address| site.is_page(&address))
            && page.evaluate_script(script).is_ok()
    })
    .unwrap_or(false)
}

fn show(id: &str, at: &BrowserRect, visible: bool) {
    let shown = visible && !PAGES.with_borrow(|pages| pages.window_hidden);
    with_page(id, |page| {
        door::place(page, at);
        door::show(page, shown);
        #[cfg(windows)]
        super::webview2::rest(page, !shown);
    });
}

/// Hides a computer's page. What is typed next goes to Ghost, not to a page nobody sees.
fn hide(app: &tauri::AppHandle, id: &str) {
    let held = with_page(id, door::had_keyboard).unwrap_or(false);
    if held {
        door::give_keyboard_back(app);
    }
    with_page(id, |page| {
        door::show(page, false);
        #[cfg(windows)]
        super::webview2::rest(page, true);
    });
}

/// Puts a computer's page over the place of a chat, or takes it from there. Hiding names its own
/// computer, so one that leaves never hides the one that came.
pub(super) fn place(
    app: &tauri::AppHandle,
    id: Option<&str>,
    at: Option<BrowserRect>,
    visible: bool,
) {
    let before = PAGES.with_borrow(|pages| pages.placed.as_ref().map(|(id, ..)| id.clone()));
    let (Some(id), Some(at)) = (id, at) else {
        let leaves = id.map(str::to_owned).or_else(|| before.clone());
        if leaves == before {
            PAGES.with_borrow_mut(|pages| pages.placed = None);
        }
        if let Some(id) = leaves {
            hide(app, &id);
        }
        return;
    };
    PAGES.with_borrow_mut(|pages| {
        pages.size = Some((at.width, at.height));
        pages.placed = Some((id.to_owned(), at, visible));
    });
    if let Some(before) = before.filter(|before| before != id) {
        hide(app, &before);
    }
    if visible {
        show(id, &at, true);
    } else {
        with_page(id, |page| door::place(page, &at));
        hide(app, id);
    }
}

/// The page over the place of a chat gets the keyboard.
pub(super) fn focus(id: &str) {
    if is_shown(id) {
        with_page(id, |page| {
            let _ = page.focus();
        });
    }
}

/// Ghost opened something of its own in front of the page: the keyboard comes back to it.
pub(super) fn take_keyboard(app: &tauri::AppHandle) {
    let ids: Vec<String> = PAGES.with_borrow(|pages| pages.views.keys().cloned().collect());
    if ids
        .iter()
        .any(|id| with_page(id, door::had_keyboard).unwrap_or(false))
    {
        door::give_keyboard_back(app);
    }
}

/// Asks for a picture of a page, to stand in for it.
pub(super) fn picture(id: &str) -> Option<door::Taking> {
    with_page(id, door::picture).flatten()
}

/// The window was minimized or comes back: the page over it follows.
pub(super) fn window_shown(shown: bool) {
    let placed = PAGES.with_borrow_mut(|pages| {
        // Windows reports this on every resize and focus change: only a real change moves a page.
        if pages.window_hidden != shown {
            return None;
        }
        pages.window_hidden = !shown;
        pages.placed.clone()
    });
    if let Some((id, at, visible)) = placed {
        show(&id, &at, visible);
    }
}

/// Closes one computer's page; what it keeps stays.
pub(super) fn close(app: &tauri::AppHandle, id: &str) {
    let held = with_page(id, door::had_keyboard).unwrap_or(false);
    if held {
        door::give_keyboard_back(app);
    }
    let view = PAGES.with_borrow_mut(|pages| pages.views.remove(id));
    drop(view);
}

/// Closes every page, and with the last one the engine.
pub(super) fn close_all() {
    let views: Vec<View> = PAGES.with_borrow_mut(|pages| {
        pages.placed = None;
        pages.views.drain().map(|(_, view)| view).collect()
    });
    drop(views);
    #[cfg(windows)]
    {
        PAGES.with_borrow_mut(|pages| pages.environment = None);
        CONTEXT.with_borrow_mut(|context| *context = None);
    }
}

/// The engine itself ended (Windows): its pages are gone, and the next one starts another.
pub(super) fn engine_ended() {
    let views: Vec<View> =
        PAGES.with_borrow_mut(|pages| pages.views.drain().map(|(_, view)| view).collect());
    drop(views);
    #[cfg(windows)]
    {
        PAGES.with_borrow_mut(|pages| pages.environment = None);
        CONTEXT.with_borrow_mut(|context| *context = None);
    }
}

/// Deletes what a computer's page kept. On Windows the page must still be open for it, and
/// `emptied` comes from the engine; elsewhere the page closes first.
pub(super) fn forget(
    app: &tauri::AppHandle,
    shelf: &Shelf,
    id: &str,
    emptied: impl FnOnce() + Send + 'static,
) {
    #[cfg(windows)]
    {
        let _ = (app, shelf);
        let mut emptied = Some(emptied);
        with_page(id, |page| {
            if let Some(emptied) = emptied.take() {
                super::webview2::forget(page, emptied);
            }
        });
        // Without a page there is nothing to ask: its folder goes at the next start.
        if let Some(emptied) = emptied {
            emptied();
        }
    }
    #[cfg(target_os = "macos")]
    {
        close(app, id);
        remove_store(shelf.store(id), emptied);
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        close(app, id);
        let folder = shelf.folder(id);
        std::thread::spawn(move || {
            super::storage::remove(&folder);
            emptied();
        });
    }
}

#[cfg(target_os = "macos")]
fn remove_store(store: [u8; 16], done: impl FnOnce() + Send + 'static) {
    use wry::WebViewExtDarwin;
    wry::WebView::remove_data_store(&store, move |removed| {
        if let Err(error) = removed {
            // WebKit still holds it: it goes at the next start.
            tracing::warn!(%error, "what a removed computer kept could not be removed yet");
        }
        done();
    });
}

/// Removes the data stores of computers that are not in `kept` (macOS). The other systems keep
/// folders, which are removed off this thread ([`Shelf::sweep`]).
#[cfg(target_os = "macos")]
pub(super) fn sweep(shelf: &Shelf, kept: &[String]) {
    use wry::WebViewExtDarwin;
    let kept: Vec<[u8; 16]> = kept.iter().map(|id| shelf.store(id)).collect();
    let shelf = shelf.clone();
    let listed = wry::WebView::fetch_data_store_identifiers(move |stores| {
        for store in stores {
            if shelf.owns(&store) && !kept.contains(&store) {
                remove_store(store, || {});
            }
        }
    });
    if let Err(error) = listed {
        tracing::warn!(%error, "the pages' data stores could not be listed");
    }
}
