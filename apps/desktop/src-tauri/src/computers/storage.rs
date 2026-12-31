//! Where the pages of other computers keep what they keep: the key of a pairing, how the computer
//! looked last. It is each computer's own, apart from the browser beside the chat, which agents
//! work in, and it goes when the computer is removed.
//!
//! - **Windows**: one data folder for these pages, and in it a WebView2 profile for each computer.
//!   They share the engine's processes and nothing of what they keep.
//! - **macOS**: a WebKit data store for each computer (macOS 14 and later). WebKit keeps the stores,
//!   and knows them by an identifier.
//! - **Linux**: a folder and a WebKit context for each computer.
//!
//! What a crash leaves of a computer that is not on the list any more is removed at the next start,
//! before a page opens ([`Shelf::leftovers`]).

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

/// How WebView2 names a profile's folder, before the name it was given.
const PROFILE_FOLDER: &str = "WV2Profile_";

/// The storage of one Ghost profile's computers.
#[derive(Debug, Clone)]
pub(super) struct Shelf {
    root: PathBuf,
    profile: String,
}

impl Shelf {
    pub(super) fn new(folder: &Path, profile: &str) -> Shelf {
        Shelf {
            root: folder.join("computers"),
            profile: profile.to_owned(),
        }
    }

    /// Everything these pages keep on Windows and Linux. On macOS an empty folder, which only says
    /// that there have been stores to look after.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    /// The data folder of the pages' engine (Windows).
    pub(super) fn engine(&self) -> PathBuf {
        self.root.join("webview")
    }

    /// One computer's folder (Linux).
    #[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
    pub(super) fn folder(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    /// The identifier of one computer's data store (macOS): a mark, the Ghost profile and the
    /// computer, so the stores of this profile are told from every other one of this app.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(super) fn store(&self, id: &str) -> [u8; 16] {
        let mut store = [0; 16];
        store[..6].copy_from_slice(&self.mark());
        store[6..].copy_from_slice(&hash(id)[..10]);
        store
    }

    /// Whether a data store is of a computer of this profile, on the list or not.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(super) fn owns(&self, store: &[u8; 16]) -> bool {
        store[..6] == self.mark()
    }

    fn mark(&self) -> [u8; 6] {
        let mut mark = *b"GC\0\0\0\0";
        mark[2..].copy_from_slice(&hash(&self.profile)[..4]);
        mark
    }

    /// The folders of computers that are not in `kept`, on Windows and Linux. Only what is named as
    /// this module names it, and only folders: a link is not followed out of here.
    pub(super) fn leftovers(&self, kept: &[String]) -> Vec<PathBuf> {
        let engine = self.engine().join("EBWebView");
        let of = |folder: &Path, prefix: &str| {
            std::fs::read_dir(folder)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .filter(|entry| {
                    entry.file_name().to_str().is_some_and(|name| {
                        name.strip_prefix(prefix).is_some_and(|id| {
                            is_id(id) && !kept.iter().any(|kept| kept.eq_ignore_ascii_case(id))
                        })
                    })
                })
                .map(|entry| entry.path())
                .collect::<Vec<_>>()
        };
        let mut found = of(&engine, PROFILE_FOLDER);
        found.extend(of(&self.root, ""));
        found
    }

    /// Removes what is left of computers that are not in `kept`; all of it when none is. Never on
    /// the window's thread, and before any of these pages opens.
    pub(super) fn sweep(&self, kept: &[String]) {
        if !self.root.is_dir() {
            return;
        }
        if kept.is_empty() {
            remove(&self.root);
            return;
        }
        for folder in self.leftovers(kept) {
            remove(&folder);
        }
    }
}

/// Removes a folder of this module's. One that is held, by an engine that is still ending perhaps,
/// is there at the next start.
pub(super) fn remove(folder: &Path) {
    if let Err(error) = std::fs::remove_dir_all(folder)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(%error, "what a removed computer kept could not be removed yet");
    }
}

/// Whether this is an id as Ghost makes one, a UUID: a row's id names a folder and a profile.
pub(super) fn is_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn hash(text: &str) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"ghost computers v1 ")
        .chain_update(text.as_bytes())
        .finalize()
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEPT: &str = "019b0000-0000-7000-8000-00000000000a";
    const GONE: &str = "019b0000-0000-7000-8000-00000000000b";

    fn shelf() -> (tempfile::TempDir, Shelf) {
        let folder = tempfile::tempdir().expect("a folder");
        let shelf = Shelf::new(folder.path(), "local");
        (folder, shelf)
    }

    #[test]
    fn it_is_apart_from_the_browsers_data() {
        let (folder, shelf) = shelf();
        let browser = folder.path().join("browser");
        for own in [shelf.engine(), shelf.folder(KEPT), shelf.root().to_owned()] {
            assert!(own.starts_with(folder.path().join("computers")));
            assert!(!own.starts_with(&browser) && !browser.starts_with(&own));
        }
        assert_ne!(shelf.store(KEPT), *b"auracode-browser");
    }

    #[test]
    fn what_a_removed_computer_kept_goes_and_what_a_kept_one_has_stays() {
        let (_folder, shelf) = shelf();
        let profiles = shelf.engine().join("EBWebView");
        let own = |id: &str| profiles.join(format!("{PROFILE_FOLDER}{id}"));
        let others = [
            profiles.join("Default"),
            profiles.join(format!("{PROFILE_FOLDER}somebody")),
            profiles.join(GONE),
            shelf.root().join("notes"),
        ];
        let kept = [own(&KEPT.to_uppercase()), shelf.folder(KEPT)];
        let gone = [own(GONE), shelf.folder(GONE)];
        for folder in others.iter().chain(&kept).chain(&gone) {
            std::fs::create_dir_all(folder).expect("a folder");
            std::fs::write(folder.join("key"), "x").expect("a file");
        }
        // A file by such a name is no computer's.
        let file = shelf.root().join("019b0000-0000-7000-8000-00000000000c");
        std::fs::write(&file, "x").expect("a file");

        shelf.sweep(&[KEPT.to_owned()]);
        for folder in &gone {
            assert!(!folder.exists(), "{}", folder.display());
        }
        for folder in others.iter().chain(&kept) {
            assert!(folder.join("key").exists(), "{}", folder.display());
        }
        assert!(file.exists());

        shelf.sweep(&[]);
        assert!(!shelf.root().exists());
        // Nothing there, nothing to do.
        shelf.sweep(&[]);
    }

    #[test]
    fn a_data_store_is_told_from_another_profiles_and_another_computers() {
        let one = Shelf::new(Path::new("a"), "one");
        let two = Shelf::new(Path::new("a"), "two");
        assert_ne!(one.store(KEPT), one.store(GONE));
        assert_ne!(one.store(KEPT), two.store(KEPT));
        assert!(one.owns(&one.store(KEPT)) && one.owns(&one.store(GONE)));
        assert!(!one.owns(&two.store(KEPT)) && !one.owns(b"auracode-browser"));
    }

    #[test]
    fn only_an_id_names_a_folder() {
        assert!(is_id(KEPT) && is_id(&ghost_core::ids::new_id()));
        for no in [
            "",
            "a",
            "..",
            "019b0000-0000-7000-8000-00000000000",
            "019b0000-0000-7000-8000-0000000000/a",
            "019b0000-0000-7000-8000-00000000000g",
            "019b00000000-7000-8000-00000000000a-",
        ] {
            assert!(!is_id(no), "{no}");
        }
    }
}
