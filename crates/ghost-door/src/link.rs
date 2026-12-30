//! A link's file: the address of one link, which works like a password.
//!
//! Ghost writes it (`apps/desktop/src-tauri/src/bot_link_file.rs`) into its data folder, readable
//! by its person's account only, and whoever acts through the link is given the file's path, never
//! the address: not on a command line, which every program on the computer can read, and not in a
//! variable, which a program hands on to whatever it starts.

use std::fmt;
use std::io::Read;
use std::path::{Path, PathBuf};

/// The folder of the links' files in the data folder.
pub const FOLDER: &str = "links";
/// What a link's file ends in.
pub const SUFFIX: &str = ".link";
/// Names a link's file for a program that acts through a link of its own, not through the `ghost`
/// command's: an extension of Ghost's is started with it, and so is what it starts.
pub const FILE_ENV: &str = "GHOST_EXTENSION_LINK";
/// Names the chat a program runs in: Ghost sets it for a chat's agent and for every command it runs
/// for one, and nowhere else.
pub const CHAT_ENV: &str = "GHOST_CHAT";
/// The longest address kept or read. One is about 150 bytes.
pub const MAX_ADDRESS: usize = 2048;

/// A link's address. It shows nothing of itself in a message or a log.
#[derive(Clone, PartialEq, Eq)]
pub struct Address(String);

impl Address {
    /// For the one place it goes: the request to the door.
    pub fn secret(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Address {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Address(..)")
    }
}

/// A link's id or its token: unpadded base64url.
pub fn word(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 128
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Where the link `id` keeps its address under the data folder, or nothing for an id that could
/// name anything but a file of its own there.
pub fn path(data: &Path, id: &str) -> Option<PathBuf> {
    word(id).then(|| data.join(FOLDER).join(format!("{id}{SUFFIX}")))
}

/// The address a link's file holds. Nothing when it is missing, empty or longer than an address.
pub fn read(file: &Path) -> Option<Address> {
    let mut bytes = Vec::new();
    std::fs::File::open(file)
        .ok()?
        .take(MAX_ADDRESS as u64 + 2)
        .read_to_end(&mut bytes)
        .ok()?;
    let text = String::from_utf8(bytes).ok()?;
    let address = text.trim();
    (!address.is_empty() && address.len() <= MAX_ADDRESS).then(|| Address(address.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_links_file_is_named_by_its_id_and_nothing_else() {
        let data = Path::new("/data");
        assert_eq!(
            path(data, "ab-c_1"),
            Some(data.join("links").join("ab-c_1.link"))
        );
        for id in ["", "..", "a/b", r"a\b", "a.b", "a b", &"x".repeat(129)] {
            assert_eq!(path(data, id), None, "{id:?}");
        }
    }

    #[test]
    fn the_address_is_read_and_never_shown() {
        let folder = tempfile::tempdir().expect("a folder");
        let file = folder.path().join("a.link");
        assert_eq!(read(&file), None, "no file");
        let address = format!("https://x.test/{}.{}", "b".repeat(11), "t".repeat(43));
        std::fs::write(&file, format!("  {address}\r\n")).expect("written");
        let kept = read(&file).expect("an address");
        assert_eq!(kept.secret(), address);
        assert_eq!(format!("{kept:?}"), "Address(..)");
        std::fs::write(&file, " \n").expect("written");
        assert_eq!(read(&file), None, "empty");
        std::fs::write(&file, "y".repeat(MAX_ADDRESS + 1)).expect("written");
        assert_eq!(read(&file), None, "longer than any address");
    }
}
