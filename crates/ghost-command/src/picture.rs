//! A picture in an answer, put into a file: a terminal shows none.
//!
//! What a page or a device shows can be private, and on a shared computer the folder for temporary
//! files is everybody's. So a picture nobody named a file for goes to a new file with a name that
//! cannot be guessed, which only its person can read, and never to one that is there already: a link
//! somebody else left there would have led anywhere. A file the person named is theirs, and one that
//! is there is only replaced when they say so.

use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use ghost_door::proof;
use serde_json::Value;

use crate::reach::Trouble;

/// The file a person named for a picture (`--out`), and whether one that is there may be replaced
/// (`--force`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Out {
    pub file: String,
    pub force: bool,
}

impl Out {
    /// The file, when it may be written. Asked before Ghost is, so nothing is done for nothing.
    pub fn file(&self) -> Result<PathBuf, Trouble> {
        let file = PathBuf::from(crate::folder::absolute(self.file.as_ref())?);
        if file.is_dir() {
            return Err(Trouble::Wrong(format!(
                "That is a folder. Name a file in it: {}",
                file.display()
            )));
        }
        // Not `exists`: a link that leads nowhere is there too.
        if !self.force && std::fs::symlink_metadata(&file).is_ok() {
            return Err(Trouble::Wrong(taken(&file)));
        }
        Ok(file)
    }
}

/// The picture in an answer, when it holds one: its bytes and what its file ends in.
pub fn of(answer: &Value) -> Option<Result<(Vec<u8>, &'static str), Trouble>> {
    let image = &answer["image"];
    let bytes = proof::decode_picture(image["data"].as_str()?)
        .ok_or_else(|| Trouble::Failed("The picture could not be read.".into()));
    let ending = match image["mime"].as_str() {
        Some("image/png") => "png",
        Some("image/webp") => "webp",
        Some("image/gif") => "gif",
        _ => "jpg",
    };
    Some(bytes.map(|bytes| (bytes, ending)))
}

/// Puts a picture into the file its person named, or into a new one of its own, and says which.
pub fn save(bytes: &[u8], ending: &str, out: Option<&Out>) -> Result<PathBuf, Trouble> {
    match out {
        Some(out) => {
            let file = PathBuf::from(crate::folder::absolute(out.file.as_ref())?);
            let options = if out.force {
                let mut options = OpenOptions::new();
                options.write(true).create(true).truncate(true);
                options
            } else {
                fresh()
            };
            write(&options, &file, bytes)?;
            Ok(file)
        }
        None => own(&std::env::temp_dir(), bytes, ending),
    }
}

/// How a file is made that must be new: one that is there already is never opened, nor what a link
/// there leads to.
fn fresh() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    options
}

/// A new file in `folder` that only its person can read, under a name nobody can know before.
fn own(folder: &Path, bytes: &[u8], ending: &str) -> Result<PathBuf, Trouble> {
    let name = proof::random::<16>()
        .ok_or_else(|| Trouble::Failed("The system's random source is unavailable.".into()))?;
    let file = folder.join(format!("ghost-{}.{ending}", proof::encode(&name)));
    #[cfg_attr(not(unix), expect(unused_mut, reason = "only Unix has a mode to set"))]
    let mut options = fresh();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    write(&options, &file, bytes)?;
    Ok(file)
}

fn write(options: &OpenOptions, file: &Path, bytes: &[u8]) -> Result<(), Trouble> {
    options
        .open(file)
        .and_then(|mut open| open.write_all(bytes))
        .map_err(|error| match error.kind() {
            ErrorKind::AlreadyExists => Trouble::Failed(taken(file)),
            _ => Trouble::Failed(format!(
                "The picture could not be saved to {}: {error}",
                file.display()
            )),
        })
}

fn taken(file: &Path) -> String {
    format!(
        "There is something at {} already. Name another file, or add --force to replace it.",
        file.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn out(file: &Path, force: bool) -> Out {
        Out {
            file: file.display().to_string(),
            force,
        }
    }

    #[test]
    fn a_picture_nobody_named_a_file_for_is_its_persons_alone() {
        let folder = tempfile::tempdir().expect("a folder");
        let first = own(folder.path(), b"one", "jpg").expect("saved");
        let second = own(folder.path(), b"two", "png").expect("saved");
        assert_ne!(first.file_stem(), second.file_stem(), "never the same name");
        // 16 random bytes: what somebody else would have to know beforehand.
        let name = first
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        assert_eq!(name.len(), "ghost-".len() + 22 + ".jpg".len(), "{name}");
        assert_eq!(std::fs::read(&first).expect("read"), b"one");
        assert_eq!(second.extension().and_then(|end| end.to_str()), Some("png"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&first)
                .expect("there")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn a_file_that_is_there_is_replaced_only_when_its_person_says_so() {
        let folder = tempfile::tempdir().expect("a folder");
        let file = folder.path().join("page.jpg");
        assert_eq!(
            save(b"one", "jpg", Some(&out(&file, false))),
            Ok(file.clone())
        );
        // Said before Ghost is asked, and kept to when the file came only after that.
        let before = out(&file, false).file();
        assert!(
            matches!(&before, Err(Trouble::Wrong(text)) if text.contains("add --force")),
            "{before:?}"
        );
        let after = save(b"two", "jpg", Some(&out(&file, false)));
        assert!(
            matches!(&after, Err(Trouble::Failed(text)) if text.contains("add --force")),
            "{after:?}"
        );
        assert_eq!(
            std::fs::read(&file).expect("read"),
            b"one",
            "left as it was"
        );
        save(b"two", "jpg", Some(&out(&file, true))).expect("replaced");
        assert_eq!(std::fs::read(&file).expect("read"), b"two");
        let in_folder = out(folder.path(), true).file();
        assert!(matches!(in_folder, Err(Trouble::Wrong(text)) if text.contains("a folder")));
    }

    #[test]
    fn a_new_file_is_never_one_that_is_there() {
        let folder = tempfile::tempdir().expect("a folder");
        let file = folder.path().join("ghost-guessed.jpg");
        std::fs::write(&file, "theirs").expect("written");
        assert!(write(&fresh(), &file, b"a picture").is_err());
        assert_eq!(std::fs::read(&file).expect("read"), b"theirs");
    }

    /// Somebody else's link in a shared folder leads nowhere this program goes.
    #[cfg(unix)]
    #[test]
    fn a_link_that_waits_there_is_not_followed() {
        let folder = tempfile::tempdir().expect("a folder");
        let (target, link) = (folder.path().join("theirs"), folder.path().join("page.jpg"));
        std::os::unix::fs::symlink(&target, &link).expect("linked");
        assert!(save(b"x", "jpg", Some(&out(&link, false))).is_err());
        assert!(!target.exists(), "nothing was written through it");
        assert!(
            write(&fresh(), &link, b"x").is_err(),
            "nor when it came a moment later"
        );
        assert!(!target.exists());
    }

    #[test]
    fn the_answer_says_what_kind_of_picture_it_is() {
        assert!(of(&json!({ "text": "none" })).is_none());
        let picture = |mime: &str| of(&json!({ "image": { "mime": mime, "data": "aGk=" } }));
        assert_eq!(picture("image/png"), Some(Ok((b"hi".to_vec(), "png"))));
        assert_eq!(picture("image/jpeg"), Some(Ok((b"hi".to_vec(), "jpg"))));
        // A kind nobody foresaw names no file of its own.
        assert_eq!(picture("text/x-sh"), Some(Ok((b"hi".to_vec(), "jpg"))));
        assert!(matches!(
            of(&json!({ "image": { "data": "not base64!" } })),
            Some(Err(Trouble::Failed(_)))
        ));
    }
}
