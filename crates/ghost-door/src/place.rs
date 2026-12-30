//! Which folder is Ghost's data folder: the one rule, for the app (`ghost_core::paths`, whose
//! module docs say why it is so) and for every program that looks for the running app's door.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// The Tauri bundle identifier. Tauri's `app_local_data_dir()` is `dirs::data_local_dir()` joined
/// with this on macOS, Windows, and Linux, so resolving it here gives the desktop app (which must ask
/// Tauri for `app_local_data_dir()`, not `app_data_dir()`) and the CLI the same folder without
/// ghost-core depending on Tauri. It is also the folder name of the installed app's data root.
pub const APP_IDENTIFIER: &str = "dev.onghost.desktop";

/// The folder name of a development build's default data root.
pub const DEVELOPMENT_FOLDER: &str = "dev.onghost.desktop.dev";

/// The identifiers the app had before, newest first: as o7, then as auracode. Each is the folder
/// a copy from then keeps its data in.
pub const LEGACY_IDENTIFIERS: [&str; 2] = ["codes.o7.desktop", "si.auracode.desktop"];

/// A development build's folders from then, in the same order.
pub const LEGACY_DEVELOPMENT_FOLDERS: [&str; 2] =
    ["codes.o7.desktop.dev", "si.auracode.desktop.dev"];

/// The folders earlier versions used where this build would use `folder`, newest first.
pub const fn legacy_folders(folder: &str) -> &'static [&'static str] {
    match folder.as_bytes() {
        b"dev.onghost.desktop" => &LEGACY_IDENTIFIERS,
        b"dev.onghost.desktop.dev" => &LEGACY_DEVELOPMENT_FOLDERS,
        _ => &[],
    }
}

/// Whether this is a development build: debug assertions are on, as in the `dev` profile. Its
/// default data root is [`DEVELOPMENT_FOLDER`], never the installed app's.
pub const DEVELOPMENT_BUILD: bool = cfg!(debug_assertions);

/// The folder name of this build's default data root, inside the local app data folder.
pub const DEFAULT_FOLDER: &str = default_folder(DEVELOPMENT_BUILD);

/// The default data root's folder name for a development build or an installed (release) one.
pub const fn default_folder(development: bool) -> &'static str {
    if development {
        DEVELOPMENT_FOLDER
    } else {
        APP_IDENTIFIER
    }
}

/// Overrides the data root (tests, a second dev instance, a portable install). Blank values are
/// ignored, so an exported-but-empty variable can't silently move data into the working directory.
pub const DATA_DIR_ENV: &str = "GHOST_DATA_DIR";

/// The same override under the app's earlier names, newest first, still honoured when
/// [`DATA_DIR_ENV`] is not set: scripts and shortcuts made before a rename keep their folder. A
/// process that clears one clears them all.
pub const LEGACY_DATA_DIR_ENVS: [&str; 2] = ["O7_DATA_DIR", "AURACODE_DATA_DIR"];

/// What makes a folder a data root that was used ([`holds_data`]): this machine's identity, and
/// the folder of its profiles.
pub const DATA_MARKERS: [&str; 2] = ["device.json", "profiles"];

/// Why there is no data folder to name.
#[derive(Debug)]
pub enum Nowhere {
    /// The system names no folder for apps' data, and nothing chose one.
    Unnamed,
    /// The chosen folder's path could not be made absolute.
    Unreadable(PathBuf, std::io::Error),
}

/// `$GHOST_DATA_DIR` when set to something non-blank, otherwise [`DEFAULT_FOLDER`] in the local
/// app data folder, or the folder an earlier version keeps its data in.
pub fn resolve() -> Result<PathBuf, Nowhere> {
    resolve_from(data_dir_override(), platform_data_dir(), DEFAULT_FOLDER)
}

/// [`resolve`] with its inputs passed in, so the rules are testable without touching the process
/// environment (which is shared by every test thread), for either kind of build.
pub fn resolve_from(
    env_value: Option<OsString>,
    platform_data_dir: Option<PathBuf>,
    default_folder: &str,
) -> Result<PathBuf, Nowhere> {
    if let Some(path) = env_value.as_deref().and_then(override_path) {
        return std::path::absolute(&path).map_err(|error| Nowhere::Unreadable(path, error));
    }
    let dir = platform_data_dir.ok_or(Nowhere::Unnamed)?;
    let current = dir.join(default_folder);
    if holds_data(&current) {
        return Ok(current);
    }
    let earlier = legacy_folders(default_folder)
        .iter()
        .map(|legacy| dir.join(legacy))
        .find(|legacy| holds_data(legacy));
    Ok(earlier.unwrap_or(current))
}

/// The platform folder the default data root lives in: the local (never roaming) app data folder,
/// which is what Tauri's `app_local_data_dir()` builds on.
pub fn platform_data_dir() -> Option<PathBuf> {
    dirs::data_local_dir()
}

/// Whether `folder` is a data root something wrote to: it has this machine's identity or a
/// profiles folder. An empty folder, or one holding only what the platform keeps for the app (a
/// WebView profile), is not.
pub fn holds_data(folder: &Path) -> bool {
    // `symlink_metadata`: a `profiles` that links to a disk not connected still counts, so the
    // app reports the broken link instead of starting over in the other folder.
    DATA_MARKERS
        .iter()
        .any(|marker| std::fs::symlink_metadata(folder.join(marker)).is_ok())
}

/// The data root override from the environment: [`DATA_DIR_ENV`], else the first of
/// [`LEGACY_DATA_DIR_ENVS`] that names a folder.
pub fn data_dir_override() -> Option<OsString> {
    std::iter::once(DATA_DIR_ENV)
        .chain(LEGACY_DATA_DIR_ENVS)
        .filter_map(std::env::var_os)
        .find(|value| override_path(value).is_some())
}

/// The override path if the variable holds anything but whitespace. Valid UTF-8 is trimmed (a stray
/// space or newline from a shell profile is far likelier than a folder really named " data"); other
/// bytes are used as is, since they can't be blank.
fn override_path(value: &OsStr) -> Option<PathBuf> {
    match value.to_str() {
        Some(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
        }
        None => (!value.is_empty()).then(|| PathBuf::from(value)),
    }
}

// The rules' tests are ghost-core's (`paths.rs`), which resolves through here.
