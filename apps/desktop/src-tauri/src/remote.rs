//! Remote access: paired browsers, Ghost for iPhone and linked bots reaching this computer's chats
//! through the relay (`ghost-remote`, `docs/remote-sessions.md`). Off until the person turns it on
//! in Settings.
//!
//! The service belongs to the installation: one connection to the relay, whichever profile is
//! open. A device or a bot link belongs to the profile it was made in and reaches no other
//! (`ghost_remote::Registry`): when another profile opens, browsers are told to start over, the
//! other profile's devices are ended, and the relay is given only this profile's bot links.

use std::sync::Arc;

use ghost_host::{FrameAdapter, StatusAdapter};
use ghost_protocol::{
    UiAnswer,
    remote::{RemoteBotLink, RemotePairing, RemoteStatus},
    search::ChatSearchHit,
    session::{Availability, ChatAttach, HistoryPage, PromptAck},
    workspace::{ProjectChatCreate, WorkspaceChat, WorkspaceFilter},
};
use ghost_remote::{
    Backend, BackendError, BoxFuture, Frames, Overview, RegistryError, RemoteAgent, Service,
    Statuses,
};
use tauri::{Emitter, Manager, State};

use crate::{
    error::{AppError, AppErrorCode},
    state::AppState,
};

/// Sent with a [`RemoteStatus`] whenever what Settings shows about remote access changed.
pub const REMOTE_CHANGED: &str = "auracode-remote-changed";
/// History pages a browser asks for after the first: small enough to seal into one message.
const PAGE_BYTES: u32 = 256 * 1024;
/// The longer side of a picture a bot is shown, and its JPEG quality: small enough for the
/// relay's messages (2 MiB) and a bot's own limits, large enough to read a page.
pub(crate) const PICTURE_SIDE: u32 = 1600;
const PICTURE_QUALITY: u8 = 75;
/// The most a picture may take on the wire, in base64.
const PICTURE_BYTES: usize = 1536 * 1024;

/// A pull request as GitHub CLI read it, as the remote service takes one.
fn pull_request(view: ghost_core::gitworkspaces::PullRequestView) -> ghost_remote::PullRequest {
    use ghost_core::gitworkspaces::Checks;
    ghost_remote::PullRequest {
        number: view.number,
        url: view.url,
        state: view.state,
        checks: match view.checks {
            Checks::None => ghost_remote::PrChecks::None,
            Checks::Pending => ghost_remote::PrChecks::Pending,
            Checks::Passed => ghost_remote::PrChecks::Passed,
            Checks::Failed(names) => ghost_remote::PrChecks::Failed(names),
        },
        notes: view
            .notes
            .into_iter()
            .map(|note| ghost_remote::PrNote {
                author: note.author,
                kind: note.kind,
                body: note.body,
                trusted: note.trusted,
            })
            .collect(),
    }
}

/// How long a reading reuses what GitHub CLI said of a chat's pull request: a bot reads often,
/// and each look is a call to GitHub.
const PR_FRESH: std::time::Duration = std::time::Duration::from_secs(120);
/// How long what GitHub CLI said is kept for Ghost for iPhone's Inbox, which shows it beside a chat
/// that finished in the last day and never asks GitHub itself.
const PR_KEPT: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// What GitHub CLI last said of each chat's pull request, and when, by chat: a bot's reading
/// names it in one line, and Ghost for iPhone shows its parts, from the same look.
type PrSaid = std::sync::Mutex<
    std::collections::HashMap<String, (std::time::Instant, Option<ghost_remote::PullRequest>)>,
>;

fn pr_said() -> &'static PrSaid {
    static SAID: std::sync::OnceLock<PrSaid> = std::sync::OnceLock::new();
    SAID.get_or_init(Default::default)
}

/// The pull request open from `chat_id`'s branch: what GitHub CLI said within [`PR_FRESH`], or
/// what it says now, kept for the next reading.
async fn pull_request_of(
    sessions: &ghost_core::session::SessionManager,
    chat_id: &str,
) -> Result<Option<ghost_remote::PullRequest>, AppError> {
    let fresh = pr_said()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(chat_id)
        .filter(|(at, _)| at.elapsed() < PR_FRESH)
        .map(|(_, said)| said.clone());
    if let Some(said) = fresh {
        return Ok(said);
    }
    let said = sessions.pull_request(chat_id).await?.map(pull_request);
    keep_pull_request(chat_id, said.clone());
    Ok(said)
}

/// Keeps what GitHub CLI said of `chat_id`'s pull request. What is a day old goes, so the cache
/// holds only the chats looked at in the last day.
fn keep_pull_request(chat_id: &str, said: Option<ghost_remote::PullRequest>) {
    let mut kept = pr_said()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    kept.retain(|_, (at, _)| at.elapsed() < PR_KEPT);
    kept.insert(chat_id.to_owned(), (std::time::Instant::now(), said));
}

/// What GitHub CLI last said of `chat_id`'s pull request in the last day, without asking again.
fn known_pull_request(chat_id: &str) -> Option<ghost_remote::PullRequest> {
    pr_said()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(chat_id)
        .filter(|(at, _)| at.elapsed() < PR_KEPT)
        .and_then(|(_, said)| said.clone())
}

/// The words the remote service uses for how a file changed.
fn change_word(kind: ghost_protocol::changes::ChangeKind) -> &'static str {
    match kind {
        ghost_protocol::changes::ChangeKind::Added => "added",
        ghost_protocol::changes::ChangeKind::Modified => "modified",
        ghost_protocol::changes::ChangeKind::Deleted => "deleted",
    }
}

/// The base64 length of `bytes` bytes, padded.
fn base64_len(bytes: usize) -> usize {
    bytes.div_ceil(3) * 4
}

/// The longer sides and JPEG qualities a picture for a paired device steps down through until
/// its base64 fits the answer: the first is a bot's own picture.
const STEPS: [(u32, u8); 5] = [
    (PICTURE_SIDE, PICTURE_QUALITY),
    (1280, 70),
    (1024, 65),
    (800, 60),
    (640, 55),
];

/// `picture` as a JPEG whose base64 is at most `max_base64`, stepping down through [`STEPS`];
/// none when even the smallest is larger. A picture with transparency is laid on white.
fn jpeg_within(
    picture: &image::DynamicImage,
    max_base64: usize,
) -> Result<Option<(Vec<u8>, u32, u32)>, String> {
    for (side, quality) in STEPS {
        let sized = if picture.width().max(picture.height()) > side {
            picture.resize(side, side, image::imageops::FilterType::Triangle)
        } else {
            picture.clone()
        };
        let mut out = Vec::new();
        on_white(&sized)
            .write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(
                &mut out, quality,
            ))
            .map_err(|error| format!("The picture could not be made: {error}"))?;
        if base64_len(out.len()) <= max_base64 {
            return Ok(Some((out, sized.width(), sized.height())));
        }
    }
    Ok(None)
}

/// `picture` with any transparency laid on white, as a JPEG holds it.
fn on_white(picture: &image::DynamicImage) -> image::RgbImage {
    if !picture.color().has_alpha() {
        return picture.to_rgb8();
    }
    let rgba = picture.to_rgba8();
    image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let over = |channel: u8| {
            let alpha = u32::from(a);
            let laid = (u32::from(channel) * alpha + 255 * (255 - alpha)) / 255;
            u8::try_from(laid).unwrap_or(u8::MAX)
        };
        image::Rgb([over(r), over(g), over(b)])
    })
}

/// The day and the minute on the computer's own clock, for what a bot may start in a day and for
/// work bots leave for tonight.
#[allow(unsafe_code)] // Read-only clock queries; the contract is stated at each call.
fn local_day() -> Option<ghost_remote::LocalDay> {
    #[cfg(windows)]
    let [year, month, day, hour, minute] = {
        // SAFETY: GetLocalTime only writes the SYSTEMTIME it is given.
        let mut now: windows_sys::Win32::Foundation::SYSTEMTIME = unsafe { std::mem::zeroed() };
        unsafe { windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut now) };
        [now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute].map(u32::from)
    };
    #[cfg(unix)]
    let [year, month, day, hour, minute] = {
        // SAFETY: localtime_r is the reentrant form: it writes only the tm it is given.
        let now = unsafe { libc::time(std::ptr::null_mut()) };
        let mut parts: libc::tm = unsafe { std::mem::zeroed() };
        let read = unsafe { libc::localtime_r(&now, &mut parts) };
        if read.is_null() {
            return None;
        }
        // The calendar counts years from 1900 and months from none.
        [
            parts.tm_year.saturating_add(1900),
            parts.tm_mon.saturating_add(1),
            parts.tm_mday,
            parts.tm_hour,
            parts.tm_min,
        ]
        .map(|part| u32::try_from(part).unwrap_or(u32::MAX))
    };
    #[cfg(not(any(windows, unix)))]
    let [year, month, day, hour, minute] = [u32::MAX; 5];
    let real = year <= 9999
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && hour < 24
        && minute < 60;
    real.then(|| ghost_remote::LocalDay {
        date: year * 10_000 + month * 100 + day,
        minute: u16::try_from(hour * 60 + minute).unwrap_or_default(),
    })
}

/// The hour on the computer's own clock, 0 to 23.
fn local_hour() -> Option<u8> {
    local_day().and_then(|day| u8::try_from(day.minute / 60).ok())
}

/// `bytes` (a PNG or a JPEG) as a JPEG no larger than [`PICTURE_SIDE`] on its longer side.
fn shrink(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let picture = image::load_from_memory(bytes)
        .map_err(|error| format!("The picture could not be read: {error}"))?;
    let picture = if picture.width().max(picture.height()) > PICTURE_SIDE {
        picture.resize(
            PICTURE_SIDE,
            PICTURE_SIDE,
            image::imageops::FilterType::Triangle,
        )
    } else {
        picture
    };
    let mut out = Vec::new();
    picture
        .to_rgb8()
        .write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(
            &mut out,
            PICTURE_QUALITY,
        ))
        .map_err(|error| format!("The picture could not be made: {error}"))?;
    Ok(out)
}

/// The relay and the website it belongs to. Release builds reach only Ghost's own; a
/// development build may name a relay on this machine. The site was auracode.si until
/// 19 November 2026: the relay still answers there for copies from before the move
/// (docs/remote-sessions.md), and a copy from after it never goes there.
pub(crate) fn origins() -> (String, String) {
    if cfg!(debug_assertions)
        && let (Ok(relay), Ok(site)) = (
            std::env::var("GHOST_REMOTE_RELAY"),
            std::env::var("GHOST_REMOTE_SITE"),
        )
    {
        return (relay, site);
    }
    let site = match option_env!("GHOST_API_ORIGIN") {
        Some("https://preview.onghost.dev") => "https://preview.onghost.dev",
        _ => "https://onghost.dev",
    };
    (site.replacen("https://", "wss://", 1), site.to_owned())
}

/// Starts the service once the app's state exists. Smoke runs never get one.
pub(crate) fn setup(app: &tauri::AppHandle, runtime: &tokio::runtime::Handle) {
    let state = app.state::<AppState>();
    if state.launch.is_smoke() {
        return;
    }
    let Some(folder) = state.data_dir() else {
        return;
    };
    let (relay, site) = origins();
    let host_name = state
        .device()
        .map(|device| device.name)
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "This computer".into());
    let notify = app.clone();
    let config = ghost_remote::Config {
        path: folder.join("remote.json"),
        relay,
        site,
        host_name,
        profile: open_profile(&state),
        backend: Arc::new(AppBackend {
            home: Home::Window(app.clone()),
            profile: String::new(),
            links: false,
        }),
        changed: Arc::new(move || {
            if let Some(service) = notify.try_state::<Service>() {
                crate::native_shell::keep_reachable(&notify, service.wants_awake());
                crate::remote_card::forget_ended(&notify, &service);
                let _ = notify.emit(REMOTE_CHANGED, service.status());
            }
        }),
        // The service records success and retries failed deliveries from the workspace's inbox.
        deliver: Arc::new(|delivery| Box::pin(crate::remote_callback::deliver(delivery))),
    };
    match Service::start(config, runtime) {
        Ok(service) => {
            crate::native_shell::keep_reachable(app, service.wants_awake());
            crate::remote_card::forget_ended(app, &service);
            bind_assistant(&state, &service);
            app.manage(service);
            crate::extension_commands::start(app, runtime);
            // A link that expires unused changes nothing else, so the hold is looked at again
            // now and then.
            let app = app.clone();
            runtime.spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(15 * 60)).await;
                    let Some(service) = app.try_state::<Service>() else {
                        return;
                    };
                    crate::native_shell::keep_reachable(&app, service.wants_awake());
                }
            });
        }
        // Settings shows why; nothing else depends on remote access.
        Err(error) => {
            tracing::warn!(%error, "remote access is unavailable");
            app.manage(Unavailable(error.to_string()));
        }
    }
}

/// Why the service could not start: its saved settings could not be read.
struct Unavailable(String);

/// The desktop binds a session grant to the manager of this profile.
struct LinkedAssistant {
    service: Service,
    profile: String,
}

impl ghost_core::session::Assistant for LinkedAssistant {
    fn available(&self, chat: &str) -> bool {
        self.service.assistant_available(&self.profile, chat)
    }
    fn ask<'a>(
        &'a self,
        chat: &'a str,
        question: &'a str,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(self.service.ask_assistant(&self.profile, chat, question))
    }
}

fn bind_assistant(state: &AppState, service: &Service) {
    let profile = open_profile(state);
    if !profile.is_empty()
        && let Ok(sessions) = state.sessions_of(&profile)
    {
        sessions.set_assistant(Arc::new(LinkedAssistant {
            service: service.clone(),
            profile,
        }));
    }
}

fn open_profile(state: &AppState) -> String {
    state
        .profile()
        .map(|profile| profile.id)
        .unwrap_or_default()
}

pub(crate) fn profile_changed(app: &tauri::AppHandle) {
    if let Some(service) = app.try_state::<Service>() {
        let state = app.state::<AppState>();
        service.profile_changed(&open_profile(&state));
        bind_assistant(&state, &service);
        crate::extension_commands::start(app, &tokio::runtime::Handle::current());
    }
}

pub(crate) fn shutdown(app: &tauri::AppHandle) {
    if let Some(service) = app.try_state::<Service>() {
        service.shutdown();
    }
}

pub(crate) fn service(app: &tauri::AppHandle) -> Result<Service, AppError> {
    if let Some(service) = app.try_state::<Service>() {
        return Ok(service.inner().clone());
    }
    Err(AppError::new(
        AppErrorCode::StorageUnavailable,
        match app.try_state::<Unavailable>() {
            Some(reason) => reason.0.clone(),
            None => "Remote access is not available in this run.".into(),
        },
    ))
}

pub(crate) fn refused(error: RegistryError) -> AppError {
    let code = match error {
        RegistryError::TooManyDevices | RegistryError::TooManyBots | RegistryError::NoWorkspace => {
            AppErrorCode::InvalidArgument
        }
        _ => AppErrorCode::StorageUnavailable,
    };
    AppError::new(code, error.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub fn remote_status(app: tauri::AppHandle) -> Result<RemoteStatus, AppError> {
    Ok(service(&app)?.status())
}

/// Turns remote access on or off. Off closes the connection at once; paired devices and bot
/// links stay saved, and work again when it is back on.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_set_enabled(app: tauri::AppHandle, enabled: bool) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.set_enabled(enabled).map_err(refused)?;
    Ok(service.status())
}

/// Keeps the computer awake for remote access, or stops: it does not sleep on its own while
/// remote access is on and a paired device or a bot link can reach it. The screen still turns
/// off.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_set_keep_awake(app: tauri::AppHandle, on: bool) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.set_keep_awake(on).map_err(refused)?;
    Ok(service.status())
}

/// Opens a pairing link, good once and for ten minutes. It replaces the link before it.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_pair(app: tauri::AppHandle) -> Result<RemotePairing, AppError> {
    let service = service(&app)?;
    if !service.status().enabled {
        return Err(AppError::invalid_argument(
            "Turn remote access on before pairing a device.",
        ));
    }
    service.pair().map_err(refused)
}

#[tauri::command(async)]
#[specta::specta]
pub fn remote_cancel_pairing(app: tauri::AppHandle) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.cancel_pairing();
    Ok(service.status())
}

/// Removes a paired device. Its open sessions end and its key stops working.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_remove_device(app: tauri::AppHandle, id: String) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.remove_device(&id).map_err(refused)?;
    Ok(service.status())
}

#[tauri::command(async)]
#[specta::specta]
pub fn remote_account_switching(
    app: tauri::AppHandle,
    device_id: String,
    enabled: bool,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    if !service
        .set_account_switching(&device_id, enabled)
        .map_err(refused)?
    {
        return Err(AppError::invalid_argument(
            "This device is no longer paired here.",
        ));
    }
    Ok(service.status())
}

/// Creates a bot link. Its address carries the bot's token and is returned only here. `level`
/// is `read`, `chats` or `full`; `approve` lets its bot answer what an agent asks permission
/// for, and `full_access` lets it turn on full access (full control only). Both are off unless
/// the person chose them.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_create_bot(
    app: tauri::AppHandle,
    name: String,
    level: String,
    approve: bool,
    full_access: bool,
) -> Result<RemoteBotLink, AppError> {
    let (full, read_only) = match level.as_str() {
        "read" => (false, true),
        "chats" => (false, false),
        "full" => (true, false),
        _ => return Err(AppError::invalid_argument("Choose what the bot can do.")),
    };
    service(&app)?
        .create_bot(
            &name,
            ghost_remote::bot::Rights {
                full,
                read_only,
                approve,
                full_access,
                ..Default::default()
            },
        )
        .map_err(refused)
}

/// This program's path, for an assistant on this computer that starts Ghost's helper
/// (`--ghost-bot-helper`) to reach its door without the relay.
#[tauri::command]
#[specta::specta]
pub fn remote_local_program() -> Result<String, AppError> {
    std::env::current_exe()
        .map(|program| program.display().to_string())
        .map_err(|error| AppError::new(AppErrorCode::StorageUnavailable, error.to_string()))
}

/// Keeps a bot link's address in a file only this account can read and returns the file's
/// path, for an assistant on this computer that starts Ghost's helper with `--link-file`: the
/// address then never sits in the assistant's own settings. Removing the link removes the file,
/// and renewing the link rewrites it.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_bot_link_file(
    state: State<'_, AppState>,
    id: String,
    url: String,
) -> Result<String, AppError> {
    let unavailable = |text: String| AppError::new(AppErrorCode::StorageUnavailable, text);
    let folder = state
        .data_dir()
        .ok_or_else(|| unavailable("Ghost's data folder is not available.".into()))?;
    if !crate::bot_link_file::is_address_of(&id, &url) {
        return Err(AppError::invalid_argument(
            "That is not this bot link's address.",
        ));
    }
    crate::bot_link_file::keep(folder, &id, &url)
        .map(|file| file.display().to_string())
        .map_err(|error| unavailable(error.to_string()))
}

/// Makes an automation: an address that starts a task in `project` (one of the open
/// workspace's) with `instruction`, from what is sent to it, which its agent is given as data.
/// The address is returned only here.
#[tauri::command]
#[specta::specta]
pub async fn remote_create_automation(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
    project: String,
    instruction: String,
) -> Result<RemoteBotLink, AppError> {
    if instruction.trim().is_empty() {
        return Err(AppError::invalid_argument(
            "Say what its agent should do with what is sent.",
        ));
    }
    let service = service(&app)?;
    let snapshot = state
        .sessions()?
        .workspace_snapshot(WorkspaceFilter {
            include_archived: false,
            project_id: None,
        })
        .await?;
    if !snapshot
        .projects
        .iter()
        .any(|known| known.id == project && !known.loose)
    {
        return Err(AppError::invalid_argument(
            "Choose one of this workspace's projects.",
        ));
    }
    service
        .create_automation(&name, &project, &instruction)
        .map_err(refused)
}

/// A new address for a bot link, shown once: the old one stops working at once, and a link that
/// expired unused works again. What the link may do stays.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_renew_bot(app: tauri::AppHandle, id: String) -> Result<RemoteBotLink, AppError> {
    let link = service(&app)?
        .renew_bot(&id)
        .map_err(refused)?
        .ok_or_else(|| AppError::invalid_argument("That bot link is gone."))?;
    // An assistant on this computer that reads the address from the link's file goes on working:
    // the file gets the new address. One with no file has nothing written for it.
    if let Some(folder) = app.state::<AppState>().data_dir()
        && let Err(error) = crate::bot_link_file::renew(folder, &link.id, &link.url)
    {
        tracing::warn!(%error, "a renewed bot link's file could not be rewritten");
    }
    Ok(link)
}

/// Removes a bot link. Its address stops working, and the key of its call-back, if it had
/// one, leaves this computer's secure storage.
#[tauri::command]
#[specta::specta]
pub async fn remote_remove_bot(
    app: tauri::AppHandle,
    id: String,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.remove_bot(&id).map_err(refused)?;
    if let Some(folder) = app.state::<AppState>().data_dir() {
        crate::bot_link_file::forget(folder, &id);
    }
    let _ = tokio::task::spawn_blocking(move || crate::remote_callback::remove_key(&id)).await;
    Ok(service.status())
}

fn callback_kind(kind: &str) -> Result<ghost_remote::CallbackKind, AppError> {
    match kind {
        "grok" => Ok(ghost_remote::CallbackKind::Grok),
        "hermes" => Ok(ghost_remote::CallbackKind::Hermes),
        "openclaw" => Ok(ghost_remote::CallbackKind::Openclaw),
        "webhook" => Ok(ghost_remote::CallbackKind::Webhook),
        _ => Err(AppError::invalid_argument(
            "Choose which assistant this address is.",
        )),
    }
}

fn stored(error: crate::agent_tokens::TokenError) -> AppError {
    match error {
        crate::agent_tokens::TokenError::Invalid => {
            AppError::invalid_argument("That key cannot be kept: it is empty or too long.")
        }
        other => AppError::new(AppErrorCode::StorageUnavailable, other.to_string()),
    }
}

/// One short field of a call-back: a line of ordinary text, or nothing.
fn short_field(value: Option<String>, what: &str) -> Result<Option<String>, AppError> {
    match value.map(|value| value.trim().to_owned()) {
        None => Ok(None),
        Some(value) if value.is_empty() => Ok(None),
        Some(value) if value.len() > 200 || value.chars().any(char::is_control) => Err(
            AppError::invalid_argument(format!("That {what} is not one short line.")),
        ),
        Some(value) => Ok(Some(value)),
    }
}

/// Sets where the bot link `id` is told that a chat it acted on finished or asks for an answer:
/// which assistant the address is, the address, and the key it takes. The key goes to this
/// computer's secure storage and is never returned; without a new one the kept one stays, so
/// an address can be corrected without typing the key again. These manual settings take
/// precedence over a verified routine.
#[tauri::command]
#[specta::specta]
pub async fn remote_set_bot_callback(
    app: tauri::AppHandle,
    id: String,
    kind: String,
    url: String,
    key: Option<String>,
    channel: Option<String>,
    to: Option<String>,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    let kind = callback_kind(&kind)?;
    // Kept as the parser wrote it: what is sent to is exactly what was checked.
    let url = ghost_remote::callback::check_url(url.trim())
        .map_err(|refusal| AppError::invalid_argument(refusal.0))?;
    let (channel, to) = (
        short_field(channel, "channel")?,
        short_field(to, "recipient")?,
    );
    let (channel, to) = match (kind, channel, to) {
        (ghost_remote::CallbackKind::Openclaw, Some(channel), Some(to)) => {
            (Some(channel), Some(to))
        }
        (ghost_remote::CallbackKind::Openclaw, None, None) => (None, None),
        (ghost_remote::CallbackKind::Openclaw, ..) => {
            return Err(AppError::invalid_argument(
                "Give both the channel and who to send to, or neither.",
            ));
        }
        _ => (None, None),
    };
    if !service.status().bots.iter().any(|bot| bot.id == id) {
        return Err(AppError::invalid_argument("That bot link is gone."));
    }
    let key = key.filter(|key| !key.trim().is_empty());
    let bot = id.clone();
    let kept = tokio::task::spawn_blocking(move || match key {
        Some(key) => crate::remote_callback::save_key(&bot, &key).map(|()| true),
        None => Ok(crate::remote_callback::has_key(&bot)),
    })
    .await
    .map_err(|_| {
        AppError::new(
            AppErrorCode::StorageUnavailable,
            "Secure storage did not answer.",
        )
    })?
    .map_err(stored)?;
    if !kept {
        return Err(AppError::invalid_argument(
            "Give the key this address takes.",
        ));
    }
    service
        .set_bot_callback(
            &id,
            Some(ghost_remote::Callback {
                kind,
                url,
                channel,
                to,
            }),
        )
        .map_err(refused)?;
    let _ =
        tokio::task::spawn_blocking(move || crate::remote_callback::keep_given(&id, None)).await;
    Ok(service.status())
}

/// Stops telling the bot link `id` anything, and forgets its key.
#[tauri::command]
#[specta::specta]
pub async fn remote_clear_bot_callback(
    app: tauri::AppHandle,
    id: String,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.set_bot_callback(&id, None).map_err(refused)?;
    let _ = tokio::task::spawn_blocking(move || crate::remote_callback::remove_key(&id)).await;
    Ok(service.status())
}

/// Sends the bot link `id`'s address a test message now and answers with how it went.
#[tauri::command]
#[specta::specta]
pub async fn remote_test_bot_callback(
    app: tauri::AppHandle,
    id: String,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    let delivery = service
        .test_delivery(&id)
        .ok_or_else(|| AppError::invalid_argument("Set where to tell this bot first."))?;
    let told = crate::remote_callback::send(delivery).await;
    service.note_told(&id, told.ok, told.detail);
    Ok(service.status())
}

/// Sends the device `id` (Ghost for iPhone, or a browser) a test notification now, through the
/// relay and its push service, as its row's "Send test notification" does: at most one every ten
/// seconds, and only through a relay that sends notifications to it. The status says when its push
/// service last took one for it.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_test_notification(
    app: tauri::AppHandle,
    id: String,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.test_push(&id).map_err(AppError::invalid_argument)?;
    Ok(service.status())
}

/// One profile's chats, as remote sessions reach them. Every call takes the same lease a window's
/// command does, and takes it only while `profile` is the open profile, both read under one lock:
/// a session accepted for one profile is never served another's chats, wherever a switch lands.
/// The service binds a profile before every call; unbound (`profile` empty), nothing is served.
pub(crate) struct AppBackend {
    home: Home,
    profile: String,
    /// It serves what the person did not ask for themselves: a bot link, an automation, a review.
    /// An agent they added starts for those only where they allowed it.
    links: bool,
}

/// Where the app's state is: behind its window. A test has the state alone.
#[derive(Clone)]
enum Home {
    Window(tauri::AppHandle),
    #[cfg(test)]
    Alone(Arc<AppState>),
}

impl Home {
    fn state(&self) -> &AppState {
        match self {
            Home::Window(app) => app.state::<AppState>().inner(),
            #[cfg(test)]
            Home::Alone(state) => state,
        }
    }

    /// The window itself, for what only it can show.
    fn window(&self) -> Result<&tauri::AppHandle, BackendError> {
        match self {
            Home::Window(app) => Ok(app),
            #[cfg(test)]
            Home::Alone(_) => Err(BackendError::new("unavailable", "There is no window here.")),
        }
    }
}

pub(crate) fn failed(error: AppError) -> BackendError {
    // The same codes the window gets, in the same words.
    let code = match error.code {
        AppErrorCode::ChatNotFound => "not_found",
        AppErrorCode::RequestNotPending => "request_not_pending",
        AppErrorCode::OptionInvalid => "option_invalid",
        AppErrorCode::PromptEmpty => "empty",
        AppErrorCode::PromptTooLarge => "too_large",
        AppErrorCode::QueueFull => "queue_full",
        AppErrorCode::UnknownAgent | AppErrorCode::AgentUnavailable => "agent_unavailable",
        AppErrorCode::InvalidFolder | AppErrorCode::InvalidArgument => "invalid",
        AppErrorCode::TooManyAgents
        | AppErrorCode::TooManySubscriptions
        | AppErrorCode::FolderBusy => "busy",
        AppErrorCode::StorageUnavailable | AppErrorCode::ShuttingDown => "unavailable",
        _ => "failed",
    };
    BackendError::new(code, error.message)
}

impl AppBackend {
    /// The app's chats without its window; for tests.
    #[cfg(test)]
    pub(crate) fn alone(state: Arc<AppState>) -> Self {
        Self {
            home: Home::Alone(state),
            links: false,
            profile: String::new(),
        }
    }

    fn state(&self) -> &AppState {
        self.home.state()
    }

    /// The bound profile's session manager, under a command lease.
    fn sessions(
        &self,
    ) -> Result<crate::state::ProfileLease<ghost_core::session::SessionManager>, AppError> {
        self.state().sessions_of(&self.profile)
    }

    /// The agent a new chat starts with: the one asked for, else the project's, else the one
    /// Settings names, else the first that is ready.
    ///
    /// The project's and Settings' are the person's own choice, whoever starts the chat. One they
    /// removed since counts no more, and one they added is never picked by itself.
    async fn agent_for(
        &self,
        folder_id: Option<&str>,
        asked: Option<&str>,
    ) -> Result<String, AppError> {
        let sessions = self.sessions()?;
        if let Some(agent) = asked {
            if self.links {
                sessions.refuse_unattended(agent)?;
            }
            return Ok(agent.to_owned());
        }
        if let Some(folder_id) = folder_id {
            let snapshot = sessions
                .workspace_snapshot(WorkspaceFilter {
                    include_archived: false,
                    project_id: None,
                })
                .await?;
            let project = snapshot
                .projects
                .iter()
                .find(|project| project.folders.iter().any(|folder| folder.id == folder_id))
                .ok_or_else(|| AppError::invalid_argument("That folder is no longer here."))?;
            if let Some(agent) = project
                .default_agent
                .as_ref()
                .filter(|agent| sessions.has_agent(agent))
            {
                return Ok(agent.clone());
            }
        }
        if let Some(agent) = default_agent(self.state()).filter(|agent| sessions.has_agent(agent)) {
            return Ok(agent);
        }
        sessions
            .agents(false)
            .await
            .into_iter()
            .filter(|agent| agent.added.is_none())
            .find(|agent| matches!(agent.availability, Availability::Ready { .. }))
            .map(|agent| agent.id)
            .ok_or_else(|| {
                AppError::new(
                    AppErrorCode::AgentUnavailable,
                    "No agent is ready on this computer.",
                )
            })
    }
}

/// Light, dark or the computer's own, as the open profile has it, for a paired page to wear.
fn look(state: &AppState) -> Option<ghost_remote::Look> {
    let preferences = state.setup_service()?.preferences().ok()?;
    let appearance = serde_json::to_value(preferences.appearance).ok()?;
    Some(ghost_remote::Look {
        theme: ghost_remote::THEME.to_owned(),
        appearance: appearance.as_str()?.to_owned(),
    })
}

fn default_agent(state: &AppState) -> Option<String> {
    state
        .setup_service()
        .and_then(|setup| setup.preferences().ok())
        .and_then(|preferences| preferences.general.default_agent)
}

/// The projects a person sees. One that only holds a chat without a folder is never named to
/// anybody: the remote part files those chats itself.
fn seen(
    projects: Vec<ghost_protocol::workspace::ProjectSummary>,
) -> Vec<ghost_protocol::workspace::ProjectSummary> {
    projects
        .into_iter()
        .filter(|project| !project.loose)
        .collect()
}

/// Whether `path` names a folder by a full path on this computer's own drives. A network share
/// in any spelling (`\\server\share`, `//server/share`, mixed slashes, the `\\?\UNC\` and device
/// forms) is not: opening one makes Windows sign in to that machine. The path is parsed as the
/// system parses it, after its separators are made one kind, so no spelling slips past.
///
/// A drive letter mapped to a network share is the person's own setup and passes: it reaches
/// nothing they have not already connected.
fn on_this_computer(path: &str) -> bool {
    use std::path::{Component, Path, Prefix};
    if cfg!(windows) {
        let unified = path.replace('/', "\\");
        if unified.starts_with("\\\\") {
            return false;
        }
        let mut parts = Path::new(&unified).components();
        matches!(
            (parts.next(), parts.next()),
            (Some(Component::Prefix(prefix)), Some(Component::RootDir))
                if matches!(prefix.kind(), Prefix::Disk(_))
        )
    } else {
        !path.starts_with("//") && Path::new(path).is_absolute()
    }
}

/// The words a bot uses for the three access levels.
fn access_word(autonomy: ghost_protocol::Autonomy) -> &'static str {
    match autonomy {
        ghost_protocol::Autonomy::Ask => "ask",
        ghost_protocol::Autonomy::AutoEdit => "auto_edit",
        ghost_protocol::Autonomy::FullAuto => "full_auto",
    }
}

/// A chat's model and thinking choices as its pickers show them, and its access levels.
fn chat_options(lists: &ghost_protocol::session::SessionLists) -> ghost_remote::ChatOptions {
    use ghost_protocol::session::{ConfigCategory, ConfigKind};
    use ghost_remote::Choice;
    let select = |category: ConfigCategory| {
        lists
            .options
            .iter()
            .filter(|option| !matches!(option.id.as_str(), "aura.access" | "aura.workflow"))
            .find(|option| option.category == category)
            .and_then(|option| match &option.kind {
                ConfigKind::Select { current, choices } => Some((
                    choices
                        .iter()
                        .map(|choice| Choice {
                            value: choice.value.clone(),
                            name: choice.name.clone(),
                        })
                        .collect::<Vec<_>>(),
                    Some(current.clone()),
                )),
                ConfigKind::Toggle { .. } => None,
            })
            .unwrap_or_default()
    };
    let (models, model) = select(ConfigCategory::Model);
    let (thinking, thinking_level) = select(ConfigCategory::Effort);
    let native = &lists.controls.access.choices;
    let access = if native.is_empty() {
        [
            ghost_protocol::Autonomy::Ask,
            ghost_protocol::Autonomy::AutoEdit,
            ghost_protocol::Autonomy::FullAuto,
        ]
        .into_iter()
        .map(|level| Choice {
            value: access_word(level).into(),
            name: access_word(level).replace('_', " "),
        })
        .collect()
    } else {
        native
            .iter()
            .filter_map(|choice| {
                choice.legacy_autonomy.map(|level| Choice {
                    value: access_word(level).into(),
                    name: choice.name.clone(),
                })
            })
            .collect()
    };
    ghost_remote::ChatOptions {
        models,
        model,
        thinking,
        thinking_level,
        speed: lists.options.iter().find(|option| {
            option.category == ConfigCategory::Speed
                && !matches!(option.id.as_str(), "aura.access" | "aura.workflow")
                && !matches!(&option.kind, ConfigKind::Select { choices, .. } if choices.len() < 2)
        }).cloned().map(Box::new),
        access,
        access_mode: Some(access_word(lists.autonomy.requested).into()),
    }
}

mod phone;
mod project_tools;
mod resources;
mod work;

impl Backend for AppBackend {
    fn extension_live(&self, id: &str) -> bool {
        self.sessions()
            .ok()
            .and_then(|m| m.extensions())
            .is_some_and(|x| x.may_call(id))
    }
    fn command_caller(
        &self,
        local: std::net::SocketAddrV4,
        peer: std::net::SocketAddrV4,
    ) -> BoxFuture<'_, ghost_remote::bot::Caller> {
        Box::pin(async move {
            use ghost_remote::bot::Caller;
            let Ok(chats) = self.sessions() else {
                return Caller::Unknown;
            };
            let ends = ghost_process::peer::Ends {
                here: local,
                there: peer,
            };
            if let Some(extensions) = chats.extensions() {
                let (ids, trees): (Vec<_>, Vec<_>) = extensions.programs().into_iter().unzip();
                if !trees.is_empty() {
                    match tokio::task::spawn_blocking(move || {
                        ghost_process::peer::caller(ends, &trees)
                    })
                    .await
                    {
                        Ok(Ok(Some(index))) => {
                            return ids
                                .get(index)
                                .filter(|id| extensions.may_call(id))
                                .cloned()
                                .map_or(Caller::Unknown, Caller::Extension);
                        }
                        Ok(Ok(None)) => {}
                        _ => return Caller::Unknown,
                    }
                }
            }
            match chats.chat_of_caller(ends).await {
                Ok(Some(id)) => Caller::Chat(id),
                Ok(None) => Caller::Person,
                Err(_) => Caller::Unknown,
            }
        })
    }

    fn command_open(&self, folder: Option<String>) -> Result<(), BackendError> {
        let _lease = self.sessions().map_err(failed)?;
        let app = self.home.window()?;
        if let Some(folder) = folder {
            crate::cli::offer(app, &self.profile, folder)
                .map_err(|e| BackendError::new("invalid", e))?;
        }
        crate::window::show_and_focus(app).map_err(failed)?;
        Ok(())
    }

    fn post_event(
        &self,
        post: ghost_remote::callback::EventPost,
    ) -> BoxFuture<'_, Result<(), &'static str>> {
        Box::pin(async move {
            if self.sessions().is_err() {
                return Err("unavailable");
            }
            crate::remote_callback::post_event(post).await
        })
    }

    fn probe_wake(
        &self,
        test: ghost_remote::Delivery,
        key: zeroize::Zeroizing<String>,
    ) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            self.sessions().is_ok() && crate::remote_callback::probe(test, key).await
        })
    }

    fn keep_wake_key<'a>(
        &'a self,
        bot: &'a str,
        key: Option<zeroize::Zeroizing<String>>,
    ) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            if key.is_some() && self.sessions().is_err() {
                return false;
            }
            let bot = bot.to_owned();
            tokio::task::spawn_blocking(move || crate::remote_callback::keep_given(&bot, key))
                .await
                .unwrap_or(false)
        })
    }

    fn phone_work(
        &self,
        choice: ghost_remote::wire::PhoneAction,
    ) -> BoxFuture<'_, Result<ghost_remote::wire::PhoneReply, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            phone::work(&sessions, choice).await
        })
    }

    fn set_speed<'a>(
        &'a self,
        chat_id: &'a str,
        speed: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let lists = sessions
                .lists(chat_id)
                .await
                .map_err(|error| failed(error.into()))?;
            let option = chat_options(&lists).speed.ok_or_else(|| {
                BackendError::new("unavailable", "This model offers no speed choice.")
            })?;
            let value = option
                .speed_named(speed)
                .ok_or_else(|| BackendError::new("invalid", "Choose a speed this model offers."))?;
            if let Some(reason) = &option.unavailable
                && option.faster_speed(&value).is_some()
            {
                return Err(BackendError::new("unavailable", reason.clone()));
            }
            sessions
                .set_option(chat_id, &option.id, value)
                .await
                .map_err(|error| failed(error.into()))?;
            Ok(())
        })
    }

    fn chat_accounts<'a>(
        &'a self,
        chat_id: &'a str,
    ) -> BoxFuture<'a, Result<ghost_remote::wire::ChatAccounts, BackendError>> {
        Box::pin(async move {
            use ghost_remote::wire::{ChatAccounts, Choice};
            let accounts = self
                .sessions()
                .map_err(failed)?
                .chat_claude_accounts(chat_id)
                .await
                .map_err(|error| failed(error.into()))?;
            if accounts.unavailable.is_some() && accounts.accounts.is_empty() {
                return Err(BackendError::new(
                    "unavailable",
                    "Saved Claude accounts are unavailable on this computer.",
                ));
            }
            let own = Choice {
                value: "own".into(),
                name: "Claude’s own sign-in".into(),
            };
            Ok(ChatAccounts {
                current: accounts.active.unwrap_or_else(|| own.value.clone()),
                accounts: std::iter::once(own)
                    .chain(accounts.accounts.into_iter().map(|entry| Choice {
                        value: entry.id,
                        name: entry.name,
                    }))
                    .collect(),
            })
        })
    }

    fn switch_account<'a>(
        &'a self,
        chat_id: &'a str,
        account_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let id = (account_id != "own").then(|| account_id.to_owned());
            self.sessions()
                .map_err(failed)?
                .switch_chat_claude_account(chat_id, id)
                .await
                .map_err(|error| failed(error.into()))
        })
    }
    fn bound(self: Arc<Self>, profile: &str) -> Arc<dyn Backend> {
        Arc::new(Self {
            home: self.home.clone(),
            profile: profile.to_owned(),
            links: self.links,
        })
    }

    fn for_links(&self) -> Option<Arc<dyn Backend>> {
        Some(Arc::new(Self {
            home: self.home.clone(),
            profile: self.profile.clone(),
            links: true,
        }))
    }

    fn look(&self) -> Option<ghost_remote::Look> {
        look(self.state())
    }

    /// A full-control link's actions, each the call the window itself makes, under the same
    /// lease and only while this backend's profile is the open one.
    fn act(
        &self,
        action: ghost_remote::Action,
    ) -> BoxFuture<'_, Result<ghost_remote::Outcome, BackendError>> {
        use ghost_protocol::session::{ConfigCategory, ConfigValue, SessionControlChange};
        use ghost_remote::{Action, Outcome};
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            // A model or a thinking level, by the value its picker would send.
            let choose = |chat_id: String,
                          category: ConfigCategory,
                          what: &'static str,
                          value: String| {
                let sessions = &sessions;
                async move {
                    let lists = sessions
                        .lists(&chat_id)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    let offered = chat_options(&lists);
                    let choices = if category == ConfigCategory::Model {
                        &offered.models
                    } else {
                        &offered.thinking
                    };
                    if !choices.iter().any(|choice| choice.value == value) {
                        return Err(BackendError::new(
                            "invalid",
                            format!(
                                "This chat offers no such {what}. Read the chat's options for the list."
                            ),
                        ));
                    }
                    let option = lists
                        .options
                        .iter()
                        .filter(|option| {
                            !matches!(option.id.as_str(), "aura.access" | "aura.workflow")
                        })
                        .find(|option| option.category == category)
                        .map(|option| option.id.clone())
                        .ok_or_else(|| {
                            BackendError::new(
                                "invalid",
                                format!("This agent has no {what} to choose."),
                            )
                        })?;
                    sessions
                        .set_option(
                            &chat_id,
                            &option,
                            ConfigValue::Choice {
                                value: value.clone(),
                            },
                        )
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Done(format!("The {what} is now {value}.")))
                }
            };
            match action {
                Action::CreateProject { path, name } => {
                    // A folder on this computer, by its full path: not a network share, whose
                    // name alone makes Windows reach out to another machine.
                    if !on_this_computer(&path) {
                        return Err(BackendError::new(
                            "invalid",
                            "Give a folder on the computer itself, not a network path.",
                        ));
                    }
                    let name = name.unwrap_or_else(|| {
                        std::path::Path::new(&path)
                            .file_name()
                            .map(|name| name.to_string_lossy().into_owned())
                            .filter(|name| !name.is_empty())
                            .unwrap_or_else(|| "Project".into())
                    });
                    let project = sessions
                        .project_create(ghost_protocol::workspace::ProjectCreate {
                            project: ghost_protocol::workspace::ProjectInput {
                                name,
                                color: None,
                                default_agent: None,
                                default_model: None,
                            },
                            folder: path,
                        })
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Project {
                        folder_id: project.folders.first().map(|folder| folder.id.clone()),
                        id: project.id,
                        name: project.name,
                    })
                }
                Action::Options { chat_id } => Ok(Outcome::Options(chat_options(
                    &sessions
                        .lists(&chat_id)
                        .await
                        .map_err(|error| failed(error.into()))?,
                ))),
                Action::SetModel { chat_id, model } => {
                    choose(chat_id, ConfigCategory::Model, "model", model).await
                }
                Action::SetThinking { chat_id, level } => {
                    choose(chat_id, ConfigCategory::Effort, "thinking level", level).await
                }
                Action::SetAccess { chat_id, access } => {
                    let wanted = match access.as_str() {
                        "ask" => ghost_protocol::Autonomy::Ask,
                        "auto_edit" => ghost_protocol::Autonomy::AutoEdit,
                        "full_auto" => ghost_protocol::Autonomy::FullAuto,
                        _ => return Err(BackendError::new("invalid", "No such access level.")),
                    };
                    let lists = sessions
                        .lists(&chat_id)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    let native = &lists.controls.access.choices;
                    // As the window's picker does: the agent's own level where it has them.
                    if native.is_empty() {
                        sessions
                            .set_autonomy(&chat_id, wanted)
                            .await
                            .map_err(|error| failed(error.into()))?;
                    } else {
                        let choice = native
                            .iter()
                            .find(|choice| choice.legacy_autonomy == Some(wanted))
                            .ok_or_else(|| {
                                BackendError::new(
                                    "invalid",
                                    "This agent does not offer that access level. Read the chat's options for its levels.",
                                )
                            })?;
                        sessions
                            .set_control(
                                &chat_id,
                                SessionControlChange::Access {
                                    value: choice.value.clone(),
                                },
                            )
                            .await
                            .map_err(|error| failed(error.into()))?;
                    }
                    Ok(Outcome::Done(format!("Access is now {access}.")))
                }
                Action::SwitchAgent { chat_id, agent_id } => {
                    if self.links {
                        sessions
                            .refuse_unattended(&agent_id)
                            .map_err(|error| failed(error.into()))?;
                    }
                    let result = sessions
                        .switch_idle_agent(&chat_id, agent_id)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Chat { id: result.chat_id })
                }
                Action::Rename { chat_id, title } => {
                    sessions
                        .chat_rename(&chat_id, &title)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Done("Renamed.".into()))
                }
                Action::Archive { chat_id, archived } => {
                    sessions
                        .chat_archive(&chat_id, archived)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Done(
                        if archived {
                            "Archived."
                        } else {
                            "Restored from the archive."
                        }
                        .into(),
                    ))
                }
                Action::StartAgent { chat_id } => {
                    sessions
                        .start(&chat_id, false)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Done(
                        "The agent is starting. Wait for the chat, or send it a message.".into(),
                    ))
                }
                Action::Changes { chat_id } => {
                    let changes = sessions
                        .chat_changes(&chat_id, None)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    let masker = if self.links {
                        Some(
                            sessions
                                .chat_masker(&chat_id)
                                .await
                                .map_err(|error| failed(error.into()))?,
                        )
                    } else {
                        None
                    };
                    let show = |text: &str| {
                        masker
                            .as_ref()
                            .and_then(|m| m.mask_for_reader(text))
                            .unwrap_or_else(|| text.to_owned())
                    };
                    Ok(Outcome::Changes {
                        files: changes
                            .files
                            .iter()
                            .map(|file| (show(&file.path), change_word(file.kind).to_owned()))
                            .collect(),
                        unavailable: changes.unavailable_reason.as_deref().map(show),
                    })
                }
                Action::Diff { chat_id, path } => {
                    let changes = sessions
                        .chat_changes(&chat_id, None)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    let checkpoint = changes.checkpoint.ok_or_else(|| {
                        BackendError::new("not_found", "This chat has no saved changes to read.")
                    })?;
                    // Only a file the last turn changed: the path is looked up among them, never
                    // opened from the disk by name.
                    if !changes.files.iter().any(|file| file.path == path) {
                        return Err(BackendError::new(
                            "not_found",
                            "The last turn did not change that file. List the changes for its files.",
                        ));
                    }
                    let diff = if self.links {
                        let masker = sessions
                            .chat_masker(&chat_id)
                            .await
                            .map_err(|error| failed(error.into()))?;
                        sessions
                            .chat_change_diff_for_reader(&chat_id, &checkpoint.id, &path, &masker)
                            .await
                    } else {
                        sessions
                            .chat_change_diff(&chat_id, &checkpoint.id, &path)
                            .await
                    }
                    .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Diff {
                        before: diff.before,
                        after: diff.after,
                        binary: diff.binary,
                        truncated: diff.truncated,
                    })
                }
                Action::ReadMemory { project_id } => {
                    let memory = if self.links {
                        sessions.bot_read_project_memory(&project_id).await
                    } else {
                        sessions.read_project_memory(&project_id).await
                    }
                    .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Memory {
                        markdown: memory.markdown,
                        revision: memory.revision,
                    })
                }
                Action::SaveMemory {
                    project_id,
                    markdown,
                    base_revision,
                    reason,
                } => {
                    // The person's own edit from a paired device: saved as theirs, as the
                    // window's editor saves, whatever the switch for agents' edits says.
                    let conflict = || {
                        BackendError::new(
                            "conflict",
                            "The brief changed on the computer since it was read. Read it again and make the edit there.",
                        )
                    };
                    let current = sessions
                        .read_project_memory(&project_id)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    // `Some(None)`: the device read no brief, so it saves only while there is
                    // none yet.
                    if base_revision.is_some_and(|base| base != current.revision) {
                        return Err(conflict());
                    }
                    let saved = sessions
                        .save_project_memory(ghost_protocol::memory::SaveProjectMemory {
                            project_id: project_id.clone(),
                            expected_revision: current.revision.clone(),
                            markdown,
                            reason,
                        })
                        .await;
                    match saved {
                        Ok(saved) => Ok(Outcome::Memory {
                            markdown: saved.markdown,
                            revision: saved.revision,
                        }),
                        Err(error) => {
                            // Saved over in the moment between the reading and the save.
                            let moved = sessions
                                .read_project_memory(&project_id)
                                .await
                                .is_ok_and(|now| now.revision != current.revision);
                            Err(if moved {
                                conflict()
                            } else {
                                failed(error.into())
                            })
                        }
                    }
                }
                Action::WriteMemory {
                    project_id,
                    markdown,
                } => {
                    // Memory reaches every later chat of the project: the person's own switch
                    // for agents' edits covers a bot's as well.
                    if !sessions.agent_memory_writes() {
                        return Err(BackendError::new(
                            "refused",
                            "The owner has turned off edits to project memory. Tell them what you would have saved.",
                        ));
                    }
                    let current = sessions
                        .read_project_memory(&project_id)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    // Saved as a bot's, not as the person's: the window shows the edit and
                    // offers to undo it, as it does for an agent's.
                    sessions
                        .bot_save_project_memory(ghost_protocol::memory::SaveProjectMemory {
                            project_id,
                            expected_revision: current.revision,
                            markdown,
                            reason: "Edited by a linked bot".into(),
                        })
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(Outcome::Done("Saved the project's memory.".into()))
                }
            }
        })
    }

    fn overview(&self) -> BoxFuture<'_, Result<Overview, BackendError>> {
        Box::pin(async move {
            let state = self.state();
            let sessions = self.sessions().map_err(failed)?;
            let snapshot = sessions
                .workspace_snapshot(WorkspaceFilter {
                    include_archived: false,
                    project_id: None,
                })
                .await
                .map_err(|error| failed(error.into()))?;
            let agents = sessions
                .agents(false)
                .await
                .into_iter()
                .filter(|agent| {
                    !self.links || agent.added.as_ref().is_none_or(|added| added.unattended)
                })
                .map(|agent| RemoteAgent {
                    available: matches!(agent.availability, Availability::Ready { .. }),
                    id: agent.id,
                    name: agent.name,
                })
                .collect();
            Ok(Overview {
                host_name: state.device().map(|device| device.name).unwrap_or_default(),
                projects: seen(snapshot.projects),
                chats: snapshot.chats,
                agents,
                default_agent: default_agent(state),
            })
        })
    }

    fn watch(&self, owner: &str, statuses: Statuses) -> Result<(), BackendError> {
        // No lease: the subscription belongs to the manager, and ends with it.
        let chats = self.state().chats_of(&self.profile).map_err(failed)?;
        chats.manager.status_subscribe(Arc::new(StatusAdapter {
            owner: owner.to_owned(),
            statuses,
        }));
        Ok(())
    }

    fn attach<'a>(
        &'a self,
        chat_id: &'a str,
        owner: &'a str,
        frames: Frames,
    ) -> BoxFuture<'a, Result<ChatAttach, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            // One chat per browser: what it followed before is let go first.
            sessions.drop_owner(owner);
            sessions
                .attach(
                    chat_id,
                    Arc::new(FrameAdapter {
                        owner: owner.to_owned(),
                        frames,
                    }),
                )
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn release(&self, owner: &str) {
        if let Some(chats) = self.state().chats() {
            chats.manager.drop_owner(owner);
        }
    }

    fn followers(&self, chat_id: &str) -> Vec<String> {
        self.state()
            .chats()
            .map(|chats| chats.manager.chat_followers(chat_id))
            .unwrap_or_default()
    }

    fn history<'a>(
        &'a self,
        chat_id: &'a str,
        before_seq: u32,
    ) -> BoxFuture<'a, Result<HistoryPage, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .history(chat_id, before_seq, Some(PAGE_BYTES))
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn send<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .send(chat_id, text)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn bot_control<'a>(
        &'a self,
        chat: &'a str,
        op: ghost_remote::bot::control::Operation,
        sender: Option<&'a ghost_protocol::PromptSender>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sender = sender
                .ok_or_else(|| BackendError::new("refused", "A verified bot link is required."))?;
            let sessions = self.sessions().map_err(failed)?;
            crate::remote_bots::control(&sessions, chat, op, sender)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn bot_resource<'a>(
        &'a self,
        target: &'a str,
        op: ghost_remote::bot::resources::Resource,
        sender: Option<&'a ghost_protocol::PromptSender>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            sender
                .ok_or_else(|| BackendError::new("refused", "A verified bot link is required."))?;
            resources::perform(self, target, op).await
        })
    }

    fn bot_project<'a>(
        &'a self,
        project: &'a str,
        operation: ghost_remote::bot::project::Operation,
        permit: Option<&'a ghost_remote::bot::project::Permit>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let permit = permit
                .ok_or_else(|| BackendError::new("refused", "A verified bot link is required."))?;
            project_tools::apply(self, project, operation, permit).await
        })
    }

    fn bot_uploads<'a>(
        &'a self,
        chat: &'a str,
        files: Vec<(String, Vec<u8>)>,
    ) -> BoxFuture<'a, Result<Vec<String>, BackendError>> {
        Box::pin(async move {
            self.sessions()
                .map_err(failed)?
                .composer_paste_batch(chat, files)
                .await
                .map_err(|e| failed(e.into()))
        })
    }
    fn saved_prompt<'a>(
        &'a self,
        project: Option<&'a str>,
        name: &'a str,
        values: &'a std::collections::BTreeMap<String, String>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            ghost_host::bots::saved_prompt(&sessions, project, name, values)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn find_code<'a>(
        &'a self,
        project: &'a str,
        query: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            crate::remote_bots::find_code(&sessions, project, query)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn send_from<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
        sender: &'a ghost_protocol::PromptSender,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            crate::remote_bots::send(&sessions, chat_id, text, attachments, sender)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn stop_sent_by<'a>(
        &'a self,
        senders: Vec<String>,
        chats: Option<Vec<String>>,
        count_only: bool,
    ) -> BoxFuture<'a, Result<Vec<String>, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .stop_sent_by(senders, chats.as_deref(), count_only)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn send_unattended<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
        speed: Option<ghost_protocol::session::ConfigValue>,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .send_unattended(chat_id, text, attachments, speed)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn ask_person<'a>(
        &'a self,
        chat_id: &'a str,
        card: ghost_remote::PersonCard,
    ) -> BoxFuture<'a, Result<ghost_remote::Asked, BackendError>> {
        Box::pin(async move {
            // The lease ends when the request shows: it may wait for days, and another workspace
            // opens meanwhile.
            let sessions = self.sessions().map_err(failed)?;
            crate::remote_bots::ask(&sessions, chat_id, card)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn take_back<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .take_back_ask(chat_id, request_id)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn only_bots_ask(&self, chat_id: &str) -> bool {
        self.state()
            .chats_of(&self.profile)
            .is_ok_and(|chats| chats.manager.only_bots_ask(chat_id))
    }

    fn note_in_chat(&self, chat_id: &str, line: String) {
        if let Ok(chats) = self.state().chats_of(&self.profile) {
            chats.manager.note_in_chat(chat_id, line);
        }
    }

    fn postbox(&self) -> Result<Option<Arc<dyn ghost_remote::Postbox>>, BackendError> {
        let sessions = self.sessions().map_err(failed)?;
        Ok(Some(crate::remote_bots::postbox(&sessions)))
    }

    fn books(&self) -> Option<Arc<dyn ghost_remote::Books>> {
        let chats = self.state().chats_of(&self.profile).ok()?;
        Some(crate::remote_bots::books(&chats.manager))
    }

    fn interrupt<'a>(&'a self, chat_id: &'a str) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .interrupt(chat_id)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn permission<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        option_id: Option<String>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .respond_permission(chat_id, request_id, option_id)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn answer<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        answer: Option<UiAnswer>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .respond_ui(chat_id, request_id, answer)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn create<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            let agent_id = self
                .agent_for(Some(folder_id), agent_id)
                .await
                .map_err(failed)?;
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .chat_project_create(ProjectChatCreate {
                    agent_id,
                    folder_id: folder_id.to_owned(),
                    // Asked for from afar, there is nobody to show the busy-folder warning to.
                    allow_busy_folder: true,
                })
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn create_loose<'a>(
        &'a self,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            let agent_id = self.agent_for(None, agent_id).await.map_err(failed)?;
            self.sessions()
                .map_err(failed)?
                .chat_loose_create(&agent_id)
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    /// A task's chat in a new worktree of the folder, as the window's "new chat in a worktree"
    /// makes it, without the saved setup (it would wait for a terminal nobody watches): the agent
    /// is told the checkout is fresh. A folder that is not a repository gets an ordinary chat.
    fn create_task_chat<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
        title: &'a str,
    ) -> BoxFuture<'a, Result<ghost_remote::TaskChat, BackendError>> {
        use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview};
        Box::pin(async move {
            let agent_id = self
                .agent_for(Some(folder_id), agent_id)
                .await
                .map_err(failed)?;
            let sessions = self.sessions().map_err(failed)?;
            let preview = sessions
                .worktree_chat_preview(WorktreeChatInput {
                    folder_id: folder_id.to_owned(),
                    agent_id: agent_id.clone(),
                    start_branch: None,
                    branch: None,
                    title: Some(title.to_owned()),
                    bring_changes: false,
                    run_setup: false,
                    from_remote: true,
                })
                .await
                .map_err(|error| failed(error.into()))?;
            match preview {
                WorktreeChatPreview::Worktree { plan } => {
                    let made = sessions
                        .worktree_chat_apply(&plan.token)
                        .await
                        .map_err(|error| failed(error.into()))?;
                    Ok(ghost_remote::TaskChat {
                        chat: made.chat,
                        branch: Some(made.worktree.branch),
                        path: Some(made.worktree.path),
                        base: Some(made.worktree.base_commit),
                    })
                }
                WorktreeChatPreview::NotGitRepository { .. }
                | WorktreeChatPreview::InFolder { .. } => Ok(ghost_remote::TaskChat {
                    chat: sessions
                        .chat_project_create(ProjectChatCreate {
                            agent_id,
                            folder_id: folder_id.to_owned(),
                            allow_busy_folder: true,
                        })
                        .await
                        .map_err(|error| failed(error.into()))?,
                    branch: None,
                    path: None,
                    base: None,
                }),
            }
        })
    }

    fn local_hour(&self) -> Option<u8> {
        local_hour()
    }

    fn brief_usage(&self, _chat_id: &str, agent_id: &str) -> Vec<Vec<(String, f64)>> {
        let Ok(sessions) = self.sessions() else {
            return Vec::new();
        };
        sessions
            .agent_usage(agent_id)
            .accounts
            .iter()
            .take(8)
            .map(|account| {
                account
                    .windows
                    .iter()
                    .take(4)
                    .map(|window| (window.label.clone(), window.used_percent))
                    .collect()
            })
            .collect()
    }
    fn local_day(&self) -> Option<ghost_remote::LocalDay> {
        local_day()
    }

    /// The pull request open from the chat's branch, read with GitHub CLI as the person is
    /// signed in, or as it said within [`PR_FRESH`].
    fn pull_request<'a>(
        &'a self,
        chat_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ghost_remote::PullRequest>, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            pull_request_of(&sessions, chat_id).await.map_err(failed)
        })
    }

    /// What GitHub CLI said of the chat's pull request in the last day, only while this
    /// backend's profile is the open one. It asks GitHub nothing.
    fn known_pull_request(&self, chat_id: &str) -> Option<ghost_remote::PullRequest> {
        drop(self.sessions().ok()?);
        known_pull_request(chat_id)
    }

    /// The chat's browser tab or emulator as a JPEG, only while this backend's profile is the
    /// open one. The chat is one of its own: the tool found it in the overview.
    fn picture<'a>(
        &'a self,
        chat_id: &'a str,
        of: ghost_remote::PictureOf,
    ) -> BoxFuture<'a, Result<ghost_remote::Picture, BackendError>> {
        use base64::Engine as _;
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let window = self.home.window()?;
            let taken = match of {
                ghost_remote::PictureOf::Browser => {
                    let port = resources::server(self, &sessions, chat_id).await?;
                    crate::browser::bot::picture(window, chat_id, port).await
                }
                ghost_remote::PictureOf::Device => crate::mobile::picture(window, chat_id).await,
            }
            .map_err(|message| BackendError::new("unavailable", message))?;
            let jpeg = tokio::task::spawn_blocking(move || shrink(&taken))
                .await
                .map_err(|error| BackendError::new("failed", error.to_string()))?
                .map_err(|message| BackendError::new("failed", message))?;
            let data = base64::engine::general_purpose::STANDARD.encode(jpeg);
            if data.len() > PICTURE_BYTES {
                return Err(BackendError::new(
                    "too_large",
                    "The picture is too large to send.",
                ));
            }
            Ok(ghost_remote::Picture {
                mime: "image/jpeg".into(),
                data,
            })
        })
    }

    /// A chat's branch and what is not committed in its folder, and its agent's usage as last
    /// reported. A part that cannot be read is left out, never guessed.
    fn facts<'a>(
        &'a self,
        chat_id: &'a str,
        agent_id: &'a str,
    ) -> BoxFuture<'a, Result<ghost_remote::ChatFacts, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let git = sessions.git_workspace(chat_id).await.ok();
            let worktree = sessions
                .managed_worktrees(chat_id)
                .await
                .is_ok_and(|worktrees| worktrees.iter().any(|tree| tree.chat_id == chat_id));
            let usage = sessions
                .agent_usage(agent_id)
                .accounts
                .first()
                .map(|account| {
                    account
                        .windows
                        .iter()
                        .map(|window| (window.label.clone(), window.used_percent))
                        .collect()
                })
                .unwrap_or_default();
            // A chat on a branch of its own may have a pull request; the main branch has none.
            let branch = git.as_ref().and_then(|git| git.branch.clone());
            let own = branch
                .as_deref()
                .is_some_and(|branch| !matches!(branch, "main" | "master" | "trunk" | "develop"));
            let pull_request = if own {
                pull_request_of(&sessions, chat_id)
                    .await
                    .ok()
                    .flatten()
                    .map(|pr| ghost_remote::render::pull_request(&pr))
            } else {
                None
            };
            Ok(ghost_remote::ChatFacts {
                pull_request,
                branch,
                worktree,
                uncommitted: git.as_ref().map(|git| git.files.len()),
                usage,
            })
        })
    }

    /// The profile's archived chats, as the window's archive lists them.
    fn archived(&self) -> BoxFuture<'_, Result<Vec<WorkspaceChat>, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let snapshot = sessions
                .workspace_snapshot(WorkspaceFilter {
                    include_archived: true,
                    project_id: None,
                })
                .await
                .map_err(|error| failed(error.into()))?;
            Ok(snapshot
                .chats
                .into_iter()
                .filter(|entry| entry.archived)
                .collect())
        })
    }

    /// The chat's browser tab or emulator as a JPEG, made smaller step by step until its base64
    /// is at most `max_bytes` (a phone's answer is smaller than a bot's picture may be).
    fn picture_within<'a>(
        &'a self,
        chat_id: &'a str,
        of: ghost_remote::PictureOf,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<ghost_remote::Picture, BackendError>> {
        use base64::Engine as _;
        Box::pin(async move {
            drop(self.sessions().map_err(failed)?);
            let window = self.home.window()?;
            let taken = match of {
                ghost_remote::PictureOf::Browser => crate::browser::picture(window, chat_id).await,
                ghost_remote::PictureOf::Device => crate::mobile::picture(window, chat_id).await,
            }
            .map_err(|message| BackendError::new("unavailable", message))?;
            let jpeg = tokio::task::spawn_blocking(move || {
                let picture = image::load_from_memory(&taken)
                    .map_err(|error| format!("The picture could not be read: {error}"))?;
                jpeg_within(&picture, max_bytes)
            })
            .await
            .map_err(|error| BackendError::new("failed", error.to_string()))?
            .map_err(|message| BackendError::new("failed", message))?
            .ok_or_else(|| {
                BackendError::new(
                    "too_large",
                    "The picture is too large to send to this device.",
                )
            })?;
            Ok(ghost_remote::Picture {
                mime: "image/jpeg".into(),
                data: base64::engine::general_purpose::STANDARD.encode(jpeg.0),
            })
        })
    }

    /// A photo from a paired device as the chat's message box keeps it (`prepare_photo`): a
    /// JPEG stays a JPEG and anything else becomes a PNG, made again with nothing but its
    /// pixels, turned upright, and under 4 MiB.
    fn prepare_image<'a>(
        &'a self,
        bytes: Vec<u8>,
        name: &'a str,
        _mime: &'a str,
    ) -> BoxFuture<'a, Result<ghost_remote::PreparedImage, BackendError>> {
        Box::pin(async move {
            let name = name.to_owned();
            let photo = tokio::task::spawn_blocking(move || {
                ghost_core::session::prepare_photo(&bytes, &name)
            })
            .await
            .map_err(|error| BackendError::new("failed", error.to_string()))?
            .map_err(|error| failed(error.into()))?;
            Ok(ghost_remote::PreparedImage {
                bytes: photo.bytes,
                name: photo.name,
                mime: photo.mime.into(),
            })
        })
    }

    /// A prepared photo into the chat's message box (`composer_photo`), kept with the chat. One
    /// that is not what `prepare_photo` makes is prepared there first.
    fn attach_image<'a>(
        &'a self,
        chat_id: &'a str,
        bytes: Vec<u8>,
        name: &'a str,
        _mime: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let attached = sessions
                .composer_photo(chat_id, bytes, name.to_owned())
                .await
                .map_err(|error| failed(error.into()))?;
            Ok(attached.id)
        })
    }

    /// The message with its attachments, as the window's message box sends it.
    fn send_input<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            sessions
                .composer_send(
                    chat_id,
                    ghost_protocol::composer::ComposerInput {
                        text,
                        attachments,
                        ..Default::default()
                    },
                )
                .await
                .map_err(|error| failed(error.into()))
        })
    }

    fn message_images<'a>(
        &'a self,
        chat_id: &'a str,
        context: ghost_protocol::composer::ChatImageContext,
    ) -> BoxFuture<'a, Result<ghost_remote::wire::MessageAttachments, BackendError>> {
        Box::pin(async move {
            self.sessions()
                .map_err(failed)?
                .chat_message_images(chat_id, context)
                .await
                .map(|media| ghost_remote::wire::MessageAttachments {
                    count: media.images.len(),
                    typed_units: media.typed_units,
                    files: media.files,
                })
                .map_err(|error| failed(error.into()))
        })
    }

    /// An image the chat holds, as the window's preview reads it (a PNG), or as a JPEG made
    /// smaller step by step when the PNG would not fit `max_bytes` of base64. Never a project file
    /// by its path: the service refuses that source, and so does this.
    fn image<'a>(
        &'a self,
        chat_id: &'a str,
        source: ghost_protocol::composer::ChatImageSource,
        full: bool,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<ghost_remote::ImagePreview, BackendError>> {
        use base64::Engine as _;
        Box::pin(async move {
            if matches!(
                source,
                ghost_protocol::composer::ChatImageSource::Project { .. }
            ) {
                return Err(BackendError::new(
                    "invalid",
                    "Images are read from the chat's own messages and attachments only.",
                ));
            }
            let sessions = self.sessions().map_err(failed)?;
            let preview = sessions
                .chat_image_preview(chat_id, source, full)
                .await
                .map_err(|error| failed(error.into()))?;
            if preview.png_base64.len() <= max_bytes {
                return Ok(ghost_remote::ImagePreview {
                    mime: "image/png".into(),
                    data: preview.png_base64,
                    width: preview.width,
                    height: preview.height,
                });
            }
            let (jpeg, width, height) = tokio::task::spawn_blocking(move || {
                let png = base64::engine::general_purpose::STANDARD
                    .decode(preview.png_base64)
                    .map_err(|_| "The image could not be read.".to_owned())?;
                let picture = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
                    .map_err(|error| format!("The image could not be read: {error}"))?;
                jpeg_within(&picture, max_bytes)
            })
            .await
            .map_err(|error| BackendError::new("failed", error.to_string()))?
            .map_err(|message| BackendError::new("failed", message))?
            .ok_or_else(|| {
                BackendError::new(
                    "too_large",
                    "The image is too large to send to this device.",
                )
            })?;
            Ok(ghost_remote::ImagePreview {
                mime: "image/jpeg".into(),
                data: base64::engine::general_purpose::STANDARD.encode(jpeg),
                width,
                height,
            })
        })
    }

    /// What the chat's own branch changed against its base, committed or not, read with the
    /// app's own bounded Git: its task's base when the service names one, else its worktree's,
    /// else where its branch left the folder's default branch. A chat on no branch of its own,
    /// or one Git cannot read, says why.
    fn branch_changes<'a>(
        &'a self,
        chat_id: &'a str,
        base: Option<&'a str>,
        max_files: usize,
    ) -> BoxFuture<'a, Result<ghost_remote::BranchChanges, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            match sessions.chat_branch_changes(chat_id, base, max_files).await {
                Ok(Some(changes)) => Ok(ghost_remote::BranchChanges {
                    files: changes
                        .files
                        .into_iter()
                        .map(|file| (file.path, change_word(file.kind).to_owned()))
                        .collect(),
                    base: Some(changes.base),
                    unavailable: None,
                }),
                Ok(None) => Ok(ghost_remote::BranchChanges {
                    unavailable: Some(
                        "This chat has no branch of its own: it works in the project folder."
                            .into(),
                    ),
                    ..ghost_remote::BranchChanges::default()
                }),
                Err(error) => {
                    let error = failed(error.into());
                    if error.code == "not_found" {
                        return Err(error);
                    }
                    Ok(ghost_remote::BranchChanges {
                        unavailable: Some(error.message),
                        ..ghost_remote::BranchChanges::default()
                    })
                }
            }
        })
    }

    fn turn_history<'a>(
        &'a self,
        chat: &'a str,
        turn: &'a str,
        action: ghost_remote::backend::HistoryAction,
        confirm: bool,
    ) -> BoxFuture<'a, Result<ghost_remote::backend::HistoryResult, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let reader = work::Reader::open(&sessions, chat).await?;
            work::history(&sessions, chat, turn, action, confirm)
                .await
                .map(|mut result| {
                    result.text = reader.show(result.text);
                    result
                })
                .map_err(|err| reader.failed(err))
        })
    }

    fn review_publication<'a>(
        &'a self,
        chat: &'a str,
        what: &'a ghost_remote::backend::Publication,
    ) -> BoxFuture<'a, Result<(ghost_remote::bot::preview::Preview, String), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let reader = work::Reader::open(&sessions, chat).await?;
            work::review(&sessions, chat, what)
                .await
                .map_err(|err| reader.failed(err))
        })
    }

    fn apply_publication<'a>(
        &'a self,
        chat: &'a str,
        what: &'a ghost_remote::backend::Publication,
        token: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let reader = work::Reader::open(&sessions, chat).await?;
            work::apply(&sessions, chat, what, token)
                .await
                .map(|message| reader.show(message))
                .map_err(|err| reader.failed(err))
        })
    }

    /// One file of the chat's branch changes, before (at the base) and after (in its folder),
    /// only when it is among them: nothing else is read.
    fn branch_diff<'a>(
        &'a self,
        chat_id: &'a str,
        base: Option<&'a str>,
        path: &'a str,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<ghost_remote::Diff, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let diff = sessions
                .chat_branch_diff(chat_id, base, path, max_bytes)
                .await
                .map_err(|error| failed(error.into()))?
                .ok_or_else(|| {
                    BackendError::new("not_found", "This chat's branch did not change that file.")
                })?;
            Ok(ghost_remote::Diff {
                before: diff.before,
                after: diff.after,
                binary: diff.binary,
                truncated: diff.truncated,
            })
        })
    }

    /// The window's own search of the profile's chats (`workspace_search`), archived chats left
    /// out, under the same lease and only while this backend's profile is the open one.
    fn search<'a>(
        &'a self,
        query: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ChatSearchHit>, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions().map_err(failed)?;
            let results = sessions
                .search(query.to_owned(), false)
                .await
                .map_err(|error| failed(error.into()))?;
            Ok(results.chats)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::on_this_computer;

    /// What GitHub CLI said of a chat's pull request is kept for the iPhone app's Inbox, and read
    /// back without a new look; a chat it never looked at has none, and neither has one whose
    /// branch had no pull request.
    #[test]
    fn a_pull_request_once_read_is_known_without_asking_again() {
        let said = ghost_remote::PullRequest {
            number: 12,
            url: "https://github.com/o/r/pull/12".into(),
            state: "open".into(),
            checks: ghost_remote::PrChecks::Passed,
            notes: vec![],
        };
        super::keep_pull_request("known-chat", Some(said.clone()));
        super::keep_pull_request("no-pull-request", None);
        assert_eq!(super::known_pull_request("known-chat"), Some(said));
        assert_eq!(super::known_pull_request("no-pull-request"), None);
        assert_eq!(super::known_pull_request("never-read"), None);
    }

    /// The computer's own day and hour: the universal ones, as far ahead or behind as a time zone
    /// is.
    #[test]
    fn the_computers_day_and_hour_are_read() {
        let hour = super::local_hour().expect("an hour");
        assert!(hour < 24);
        let day = super::local_day().expect("a day");
        assert!(day.minute < 24 * 60);
        let (year, month, of_month) = (day.date / 10_000, day.date / 100 % 100, day.date % 100);
        let leap = |year: u32| {
            year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400))
        };
        let days = (1970..year)
            .map(|year| if leap(year) { 366 } else { 365 })
            .chain((1..month).map(|month| match month {
                2 if leap(year) => 29,
                2 => 28,
                4 | 6 | 9 | 11 => 30,
                _ => 31,
            }))
            .sum::<i64>()
            + i64::from(of_month)
            - 1;
        let here = days * 24 * 60 + i64::from(day.minute);
        let since = std::time::SystemTime::UNIX_EPOCH
            .elapsed()
            .expect("after 1970");
        let ahead = here - i64::try_from(since.as_secs() / 60).expect("minutes");
        // No place is further from universal time than this, and all are quarters of an hour from
        // it, but for a minute that passed between the two looks.
        assert!((-12 * 60 - 1..=14 * 60).contains(&ahead), "{ahead} minutes");
        assert!((ahead + 1).rem_euclid(15) <= 1, "{ahead} minutes");
    }

    /// A bot is shown a JPEG whose longer side is at most 1600 pixels; a smaller picture keeps
    /// its size, and bytes that are no picture are refused.
    #[test]
    fn a_picture_for_a_bot_is_a_jpeg_no_larger_than_its_side() {
        let encoded = |width: u32, height: u32| {
            let mut png = Vec::new();
            image::RgbImage::from_pixel(width, height, image::Rgb([200, 30, 30]))
                .write_with_encoder(image::codecs::png::PngEncoder::new(&mut png))
                .expect("png");
            png
        };
        let size = |jpeg: &[u8]| {
            let back = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)
                .expect("a jpeg");
            (back.width(), back.height())
        };
        assert_eq!(
            size(&super::shrink(&encoded(3200, 1000)).expect("wide")),
            (1600, 500)
        );
        assert_eq!(
            size(&super::shrink(&encoded(1080, 2400)).expect("tall")),
            (720, 1600)
        );
        assert_eq!(
            size(&super::shrink(&encoded(400, 300)).expect("small")),
            (400, 300)
        );
        assert!(super::shrink(b"not a picture").is_err());
    }

    /// A picture for a paired device steps down in size until its base64 fits the answer, lays
    /// transparency on white, and is refused (none) when even its smallest step does not fit.
    #[test]
    fn a_picture_for_the_phone_steps_down_until_it_fits() {
        let mut seed = 7u32;
        let noise = image::RgbImage::from_fn(3000, 2000, |_, _| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let [a, b, c, _] = seed.to_le_bytes();
            image::Rgb([a, b, c])
        });
        let picture = image::DynamicImage::ImageRgb8(noise);
        let budget = 420 * 1024 - 1024;
        let (jpeg, width, height) = super::jpeg_within(&picture, budget)
            .expect("made")
            .expect("fits");
        assert!(super::base64_len(jpeg.len()) <= budget);
        assert!(width.max(height) <= 1600, "{width}x{height}");
        assert!(
            width.max(height) < 1600,
            "noise does not fit at the first step"
        );
        let back =
            image::load_from_memory_with_format(&jpeg, image::ImageFormat::Jpeg).expect("a jpeg");
        assert_eq!((back.width(), back.height()), (width, height));
        assert!(super::jpeg_within(&picture, 100).expect("made").is_none());
        // A small picture keeps its size; its clear pixels come out white.
        let mut clear = image::RgbaImage::from_pixel(4, 4, image::Rgba([0, 0, 0, 0]));
        clear.put_pixel(0, 0, image::Rgba([200, 0, 0, 255]));
        let flat = super::on_white(&image::DynamicImage::ImageRgba8(clear));
        assert_eq!(flat.get_pixel(3, 3).0, [255, 255, 255]);
        assert_eq!(flat.get_pixel(0, 0).0, [200, 0, 0]);
        let (_, width, height) = super::jpeg_within(&image::DynamicImage::ImageRgb8(flat), budget)
            .expect("made")
            .expect("fits");
        assert_eq!((width, height), (4, 4));
    }

    #[test]
    fn a_project_folder_is_a_full_path_on_this_computers_own_drives() {
        #[cfg(windows)]
        {
            for local in [
                r"C:\work\site",
                "C:/work/site",
                r"d:\",
                r"C:\work/mixed\path",
            ] {
                assert!(on_this_computer(local), "{local}");
            }
            // A network share, however it is spelled, and the forms that reach one.
            for remote in [
                r"\server\share",
                "//server/share",
                r"\/server\share",
                r"/\server/share",
                r"\?\UNC\server\share",
                r"\.\pipe\name",
                r"\?\C:\work",
                "//?/UNC/server/share",
            ] {
                assert!(!on_this_computer(remote), "{remote}");
            }
            // Not a full path: relative, drive-relative, or rooted with no drive.
            for partial in ["work", r"C:work", r"\work", "/work", "", "C:"] {
                assert!(!on_this_computer(partial), "{partial}");
            }
        }
        #[cfg(not(windows))]
        {
            assert!(on_this_computer("/home/someone/site"));
            for other in ["//server/share", "site", ""] {
                assert!(!on_this_computer(other), "{other}");
            }
        }
    }
}
