//! An extension's files: read whole into memory first, checked, shown to the person, and only then
//! written into a folder of Ghost's own, from which they are started.
//!
//! They are never started from where they came from. A folder on this computer can be changed by any
//! agent that may write there, and a repository by whoever owns it; what the person said yes to is
//! the files they were shown. So those are kept, each by its hash, and compared before every start.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use ghost_protocol::extensions::{ExtensionEntry, ExtensionFile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::manifest;
use crate::fsutil;

/// The most files an extension has, the longest one, and all of them together.
pub(crate) const MAX_FILES: usize = 500;
pub(crate) const MAX_FILE: usize = 10 * 1024 * 1024;
pub(crate) const MAX_ALL: usize = 25 * 1024 * 1024;

/// The longest path inside the folder, and the deepest.
const MAX_PATH: usize = 200;
const MAX_DEPTH: usize = 12;

/// Folders and other entries a walk looks at before it gives up: somebody chose their home folder.
const MAX_WALKED: usize = 4_000;

/// What a version control system and the systems' own file managers leave in a folder.
const LEFT_OUT: [&str; 6] = [
    ".git",
    ".hg",
    ".svn",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
];

/// What folders of Ghost's own begin with while they are written, and on their way out.
const NEW: &str = ".new-";
const GONE: &str = ".gone-";

/// One file, whole.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Content {
    pub(crate) bytes: Vec<u8>,
    pub(crate) executable: bool,
}

/// The files of one version of an extension, by their path inside the folder.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Package {
    files: BTreeMap<String, Content>,
    /// The paths as a file system that ignores case sees them.
    folded: HashSet<String>,
    size: usize,
}

/// One file as the profile remembers it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Entry {
    pub(crate) path: String,
    pub(crate) bytes: u32,
    pub(crate) sha256: String,
    #[serde(default)]
    pub(crate) executable: bool,
}

impl Package {
    /// Takes in one file. Its path is a stranger's: it names a plain file below the folder on every
    /// system, or the whole extension is refused.
    pub(crate) fn add(&mut self, path: &str, content: Content) -> Result<(), String> {
        plain_path(path)?;
        if self.files.len() >= MAX_FILES {
            return Err(too_many());
        }
        if content.bytes.len() > MAX_FILE {
            return Err(too_long(path));
        }
        if content.bytes.starts_with(b"version https://git-lfs") {
            return Err(format!(
                "{} is kept in Git LFS, which Ghost does not fetch. Put the file itself into the repository.",
                quoted(path)
            ));
        }
        self.size += content.bytes.len();
        if self.size > MAX_ALL {
            return Err(format!(
                "Its files are more than {} MB together. An extension holds only what it needs to run.",
                MAX_ALL / 1024 / 1024
            ));
        }
        if !self.folded.insert(path.to_lowercase()) {
            return Err(format!(
                "Two of its files are called {} where upper and lower case are the same.",
                quoted(path)
            ));
        }
        self.files.insert(path.to_owned(), content);
        Ok(())
    }

    /// What the extension says of itself, checked, with the files its commands name.
    pub(crate) fn manifest(&self) -> Result<ExtensionFile, String> {
        let Some(content) = self.files.get(manifest::FILE) else {
            return Err(format!("There is no {} in this folder.", manifest::FILE));
        };
        let file = manifest::read(&content.bytes)?;
        for run in manifest::runs(&file) {
            if let Some(path) = run.first().and_then(|program| manifest::inside(program))
                && !self.files.contains_key(&path)
            {
                return Err(format!(
                    "{}: it runs {}, which is not in the folder.",
                    manifest::FILE,
                    quoted(&path)
                ));
            }
        }
        Ok(file)
    }

    pub(crate) fn entries(&self) -> Vec<Entry> {
        self.files
            .iter()
            .map(|(path, content)| Entry {
                path: path.clone(),
                bytes: u32::try_from(content.bytes.len()).unwrap_or(u32::MAX),
                sha256: hex(&Sha256::digest(&content.bytes)),
                executable: content.executable,
            })
            .collect()
    }

    /// Writes the files into `dir`, which holds exactly them afterwards or does not exist.
    pub(crate) fn write(&self, dir: &Path) -> io::Result<()> {
        let parent = dir.parent().unwrap_or(dir);
        fsutil::create_private_dir_all(parent).map_err(io::Error::other)?;
        let partial = tempfile::Builder::new().prefix(NEW).tempdir_in(parent)?;
        for (path, content) in &self.files {
            let target = partial.path().join(on_disk(path));
            if let Some(folder) = target.parent() {
                fs::create_dir_all(folder)?;
            }
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(if content.executable { 0o700 } else { 0o600 });
            }
            let mut file = options.open(&target)?;
            io::Write::write_all(&mut file, &content.bytes)?;
        }
        away(dir)?;
        let whole = partial.keep();
        move_folder(&whole, dir).inspect_err(|_| {
            let _ = remove(&whole);
        })
    }

    #[cfg(test)]
    pub(crate) fn paths(&self) -> Vec<&str> {
        self.files.keys().map(String::as_str).collect()
    }

    #[cfg(test)]
    pub(crate) fn of(files: &[(&str, &[u8])]) -> Package {
        let mut package = Package::default();
        for (path, bytes) in files {
            package
                .add(
                    path,
                    Content {
                        bytes: bytes.to_vec(),
                        executable: false,
                    },
                )
                .expect(path);
        }
        package
    }
}

/// Names exactly these files: the same paths with the same contents, and nothing else.
pub(crate) fn digest(entries: &[Entry]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"ghost extension 1\n");
    for entry in entries {
        hash.update((entry.path.len() as u64).to_le_bytes());
        hash.update(entry.path.as_bytes());
        hash.update([u8::from(entry.executable)]);
        hash.update(entry.sha256.as_bytes());
    }
    hex(&hash.finalize())
}

/// The files as the window lists them.
pub(crate) fn listed(entries: &[Entry]) -> Vec<ExtensionEntry> {
    entries
        .iter()
        .map(|entry| ExtensionEntry {
            path: entry.path.clone(),
            bytes: entry.bytes,
        })
        .collect()
}

/// Whether `dir` still holds exactly the files the person said yes to. Read before every start, so
/// what was put there since, by whomever, never runs.
pub(crate) fn unchanged(dir: &Path, entries: &[Entry]) -> Result<(), String> {
    let changed = |what: &str| {
        format!(
            "Its files are not the ones you added: {what}. Look at it again before you switch it on."
        )
    };
    let mut left: BTreeMap<&str, &Entry> = entries
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let mut strange = None;
    walk(dir, &mut |path, file| {
        match (left.remove(path), file) {
            (Some(entry), Found::File(real)) => {
                if !same(real, entry) {
                    strange = Some(format!("{} is different", quoted(path)));
                }
            }
            (_, Found::Link) => strange = Some(format!("{} is a link", quoted(path))),
            (None, Found::File(_)) => strange = Some(format!("{} is new", quoted(path))),
        }
        match strange {
            Some(_) => Err(String::new()),
            None => Ok(()),
        }
    })
    .map_err(|error| match strange.take() {
        Some(what) => changed(&what),
        None => changed(&error),
    })?;
    match left.keys().next() {
        Some(gone) => Err(changed(&format!("{} is gone", quoted(gone)))),
        None => Ok(()),
    }
}

fn same(path: &Path, entry: &Entry) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let executable =
            fs::metadata(path).is_ok_and(|meta| meta.permissions().mode() & 0o100 != 0);
        if executable != entry.executable {
            return false;
        }
    }
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut bytes = Vec::new();
    let read = file
        .take(u64::from(entry.bytes) + 1)
        .read_to_end(&mut bytes);
    read.is_ok_and(|length| length == entry.bytes as usize)
        && hex(&Sha256::digest(&bytes)) == entry.sha256
}

/// Reads an extension from a folder on this computer.
pub(crate) fn read_folder(folder: &Path) -> Result<Package, String> {
    let meta = fs::metadata(folder)
        .map_err(|_| "This folder is not there, or Ghost is not allowed to read it.".to_owned())?;
    if !meta.is_dir() {
        return Err("Choose the folder that holds the extension, not a file.".into());
    }
    if !folder.join(manifest::FILE).is_file() {
        return Err(format!("There is no {} in this folder.", manifest::FILE));
    }
    let mut package = Package::default();
    walk(folder, &mut |path, found| {
        let real = match found {
            Found::File(real) => real,
            Found::Link => {
                return Err(format!(
                    "{} is a link. An extension holds real files, so that what you look at is what runs.",
                    quoted(path)
                ));
            }
        };
        if package.files.len() >= MAX_FILES {
            return Err(too_many());
        }
        let unread = || format!("{} could not be read.", quoted(path));
        let file = fs::File::open(real).map_err(|_| unread())?;
        let meta = file.metadata().map_err(|_| unread())?;
        if !meta.is_file() {
            return Err(format!("{} is not an ordinary file.", quoted(path)));
        }
        if meta.len() > MAX_FILE as u64 {
            return Err(too_long(path));
        }
        let mut bytes = Vec::new();
        file.take(MAX_FILE as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| unread())?;
        #[cfg(unix)]
        let executable = {
            use std::os::unix::fs::PermissionsExt;
            meta.permissions().mode() & 0o111 != 0
        };
        #[cfg(not(unix))]
        let executable = false;
        package.add(path, Content { bytes, executable })
    })?;
    Ok(package)
}

enum Found<'a> {
    File(&'a Path),
    Link,
}

/// Visits every file below `folder`, by its path with `/` between the parts, following no link.
fn walk(
    folder: &Path,
    visit: &mut dyn FnMut(&str, Found) -> Result<(), String>,
) -> Result<(), String> {
    let mut walked = 0;
    let mut waiting = vec![(folder.to_path_buf(), String::new())];
    while let Some((dir, inside)) = waiting.pop() {
        let unread = || match inside.is_empty() {
            true => "the folder could not be read".to_owned(),
            false => format!("{} could not be read", quoted(&inside)),
        };
        let mut names = Vec::new();
        for entry in fs::read_dir(&dir).map_err(|_| unread())? {
            let entry = entry.map_err(|_| unread())?;
            walked += 1;
            if walked > MAX_WALKED {
                return Err(too_many());
            }
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "One of its files has a name that is not plain text.".to_owned())?;
            let kind = entry.file_type().map_err(|_| unread())?;
            names.push((name, kind));
        }
        names.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, kind) in names {
            if LEFT_OUT.contains(&name.as_str()) {
                continue;
            }
            let path = match inside.is_empty() {
                true => name.clone(),
                false => format!("{inside}/{name}"),
            };
            let real = dir.join(&name);
            if kind.is_symlink() {
                visit(&path, Found::Link)?;
            } else if kind.is_dir() {
                waiting.push((real, path));
            } else {
                visit(&path, Found::File(&real))?;
            }
        }
    }
    Ok(())
}

/// Renames a folder. On Windows it may be held for a moment longer: by a virus scanner that looks at
/// what was just written, or by a program that was just ended in it.
fn move_folder(from: &Path, to: &Path) -> io::Result<()> {
    let mut tries = 0;
    loop {
        match fs::rename(from, to) {
            Err(error)
                if cfg!(windows) && error.kind() != io::ErrorKind::NotFound && tries < 60 =>
            {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            done => return done,
        }
    }
}

/// Takes a folder of Ghost's own out of the way at once, then deletes it. What of it cannot be
/// deleted yet goes the next time ([`clear`]). Nothing to take away is fine.
pub(crate) fn away(folder: &Path) -> io::Result<()> {
    let aside = folder
        .parent()
        .unwrap_or(folder)
        .join(format!("{GONE}{}", crate::ids::new_id()));
    match move_folder(folder, &aside) {
        Ok(()) => {
            let _ = remove(&aside);
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// Deletes what an earlier Ghost left in `dir`, the folder of all extensions: a fetch, an extension
/// that is not `known` because it was removed while its files were in use, and in the folders of
/// those that are, a version that was being written or was on its way out.
pub(crate) fn clear(dir: &Path, known: &BTreeSet<String>) {
    let below = |folder: &Path| {
        let entries = fs::read_dir(folder).into_iter().flatten().flatten();
        let folders = entries.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()));
        folders
            .map(|entry| {
                (
                    entry.file_name().to_string_lossy().into_owned(),
                    entry.path(),
                )
            })
            .collect::<Vec<_>>()
    };
    for (name, folder) in below(dir) {
        if !known.contains(&name) {
            let _ = remove(&folder);
            continue;
        }
        for (name, folder) in below(&folder) {
            if name.starts_with(NEW) || name.starts_with(GONE) {
                let _ = remove(&folder);
            }
        }
    }
}

/// Deletes a folder. Nothing to delete is fine.
fn remove(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// A path that names the same plain file below a folder on Windows, macOS and Linux.
fn plain_path(path: &str) -> Result<(), String> {
    let parts: Vec<&str> = path.split('/').collect();
    if path.chars().count() > MAX_PATH || parts.len() > MAX_DEPTH {
        return Err(format!("The path {} is too long.", quoted(path)));
    }
    let fine = parts.iter().all(|part| {
        !part.is_empty()
            && *part != "."
            && *part != ".."
            && !part.ends_with(['.', ' '])
            && !part.starts_with(' ')
            && !manifest::reserved(part)
            && !part.eq_ignore_ascii_case(".git")
            && !part
                .chars()
                .any(|c| c.is_control() || manifest::hidden(c) || "\\:*?\"<>|".contains(c))
    });
    if fine {
        Ok(())
    } else {
        Err(format!(
            "The path {} cannot be written on every system. Rename the file.",
            quoted(path)
        ))
    }
}

/// A path inside the folder as this system writes it.
pub(crate) fn on_disk(path: &str) -> PathBuf {
    path.split('/').collect()
}

/// A stranger's path as a sentence quotes it.
pub(crate) fn quoted(path: &str) -> String {
    let mut shown: String = path
        .chars()
        .map(|c| match c.is_control() || manifest::hidden(c) {
            true => '\u{fffd}',
            false => c,
        })
        .take(80)
        .collect();
    if path.chars().count() > 80 {
        shown.push_str("...");
    }
    shown
}

fn too_many() -> String {
    format!(
        "This folder holds more than {MAX_FILES} files. An extension holds only what it needs to run."
    )
}

fn too_long(path: &str) -> String {
    format!(
        "{} is larger than {} MB, which is more than an extension's file may be.",
        quoted(path),
        MAX_FILE / 1024 / 1024
    )
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut text, byte| {
            let _ = write!(text, "{byte:02x}");
            text
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"{"id":"tell","name":"Tell","version":"1.0.0","description":"Tells.","author":"Ada","events":[{"on":"chat_finished","run":["node","main.mjs"]}]}"#;

    fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        for (path, text) in files {
            let path = dir.path().join(on_disk(path));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        dir
    }

    #[test]
    fn a_folder_is_read_whole_without_what_belongs_to_nobody() {
        let dir = folder(&[
            ("ghost-extension.json", FILE),
            ("main.mjs", "one"),
            ("lib/a/b.mjs", "two"),
            (".git/config", "secret"),
            ("lib/.DS_Store", "x"),
            (".gitignore", "node_modules"),
        ]);
        let package = read_folder(dir.path()).expect("reads");
        assert_eq!(
            package.paths(),
            [
                ".gitignore",
                "ghost-extension.json",
                "lib/a/b.mjs",
                "main.mjs"
            ]
        );
        assert_eq!(package.manifest().expect("the file").id, "tell");
    }

    #[test]
    fn a_folder_that_is_none_says_so() {
        let dir = folder(&[("main.mjs", "x")]);
        let error = read_folder(dir.path()).expect_err("no file");
        assert!(error.contains("ghost-extension.json"), "{error}");
        let error = read_folder(&dir.path().join("gone")).expect_err("no folder");
        assert!(error.contains("not there"), "{error}");
        let error = read_folder(&dir.path().join("main.mjs")).expect_err("a file");
        assert!(error.contains("not a file"), "{error}");
    }

    #[test]
    fn a_link_in_the_folder_is_refused() {
        let secret = folder(&[("secret", "x")]);
        let dir = folder(&[("ghost-extension.json", FILE)]);
        #[cfg(unix)]
        std::os::unix::fs::symlink(secret.path().join("secret"), dir.path().join("main.mjs"))
            .unwrap();
        #[cfg(windows)]
        {
            // A junction needs no rights, unlike a symbolic link.
            let made = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(dir.path().join("lib"))
                .arg(secret.path())
                .output()
                .unwrap();
            assert!(made.status.success(), "{made:?}");
        }
        let error = read_folder(dir.path()).expect_err("a link");
        assert!(error.contains("is a link"), "{error}");
    }

    #[test]
    fn too_much_is_refused_with_the_limit() {
        let mut package = Package::default();
        let content = |size: usize| Content {
            bytes: vec![b'x'; size],
            executable: false,
        };
        let error = package.add("big", content(MAX_FILE + 1)).unwrap_err();
        assert!(error.contains("10 MB"), "{error}");
        package.add("a", content(MAX_FILE)).unwrap();
        package.add("b", content(MAX_FILE)).unwrap();
        let error = package.add("c", content(MAX_FILE)).unwrap_err();
        assert!(error.contains("25 MB"), "{error}");

        let mut package = Package::default();
        for n in 0..MAX_FILES {
            package.add(&format!("f{n}"), content(1)).unwrap();
        }
        let error = package.add("one-more", content(1)).unwrap_err();
        assert!(error.contains("500 files"), "{error}");
    }

    /// Paths from a repository somebody made to write somewhere else, or to pass for another file.
    #[test]
    fn hostile_paths_are_refused() {
        let long = "a/".repeat(12) + "a";
        for path in [
            "",
            "/etc/passwd",
            "../up",
            "a/../../up",
            "a//b",
            "./a",
            "a/",
            "C:/x",
            "a\\..\\b",
            "main.mjs:hidden",
            "nul",
            "lib/com1.mjs",
            "a.",
            "a ",
            "lib. /x",
            " a",
            "a\nb",
            "a\u{202e}b",
            "a\u{200b}b",
            ".git/hooks/post-checkout",
            "lib/.GIT/config",
            "what?",
            "a*b",
            "a|b",
            &long,
            &"x".repeat(201),
        ] {
            let error = Package::default()
                .add(
                    path,
                    Content {
                        bytes: vec![],
                        executable: false,
                    },
                )
                .expect_err(path);
            assert!(error.contains("path"), "{path:?}: {error}");
            assert!(!error.chars().any(char::is_control), "{error:?}");
        }
        let mut package = Package::of(&[("Main.mjs", b"one")]);
        let error = package
            .add(
                "main.MJS",
                Content {
                    bytes: vec![],
                    executable: false,
                },
            )
            .unwrap_err();
        assert!(error.contains("upper and lower case"), "{error}");
        let error = Package::default()
            .add(
                "model.bin",
                Content {
                    bytes: b"version https://git-lfs.github.com/spec/v1\noid".to_vec(),
                    executable: false,
                },
            )
            .unwrap_err();
        assert!(error.contains("Git LFS"), "{error}");
    }

    #[test]
    fn a_program_of_its_own_has_to_be_there() {
        let file = FILE.replace(r#"["node","main.mjs"]"#, r#"["./bin/tell"]"#);
        let without = Package::of(&[("ghost-extension.json", file.as_bytes())]);
        let error = without.manifest().unwrap_err();
        assert!(error.contains("bin/tell"), "{error}");
        Package::of(&[
            ("ghost-extension.json", file.as_bytes()),
            ("bin/tell", b"x"),
        ])
        .manifest()
        .expect("there");
    }

    #[test]
    fn what_was_kept_is_what_is_started_or_nothing_is() {
        let home = tempfile::tempdir().unwrap();
        let package = Package::of(&[
            ("ghost-extension.json", FILE.as_bytes()),
            ("main.mjs", b"one"),
            ("lib/more.mjs", b"two"),
        ]);
        let entries = package.entries();
        let dir = home.path().join("tell").join("v1");
        package.write(&dir).expect("written");
        unchanged(&dir, &entries).expect("as written");
        // Written again over itself: the same.
        package.write(&dir).expect("written again");
        unchanged(&dir, &entries).expect("as written");
        assert_eq!(
            fs::read_dir(dir.parent().unwrap()).unwrap().count(),
            1,
            "nothing half made is left"
        );

        let spoil = |what: &str, spoil: &dyn Fn()| {
            package.write(&dir).unwrap();
            spoil();
            let error = unchanged(&dir, &entries).expect_err(what);
            assert!(error.contains(what), "{error}");
        };
        spoil("main.mjs is different", &|| {
            fs::write(dir.join("main.mjs"), "two").unwrap();
        });
        spoil("main.mjs is different", &|| {
            fs::write(dir.join("main.mjs"), "one and more").unwrap();
        });
        spoil("lib/evil.mjs is new", &|| {
            fs::write(dir.join("lib").join("evil.mjs"), "x").unwrap();
        });
        spoil("lib/more.mjs is gone", &|| {
            fs::remove_file(dir.join("lib").join("more.mjs")).unwrap();
        });
        remove(&dir).unwrap();
        unchanged(&dir, &entries).expect_err("the whole folder is gone");
        remove(&dir).expect("removing nothing is fine");
    }

    #[test]
    fn what_was_left_half_done_goes_and_nothing_else() {
        let home = tempfile::tempdir().unwrap();
        let there = |path: &str| home.path().join(on_disk(path));
        for path in [
            ".fetch-abc/objects",
            ".gone-1/main.mjs",
            "tell/.new-2/main.mjs",
            "tell/.gone-3/main.mjs",
            "tell/0123456789abcdef/main.mjs",
            "tell/data/kept.txt",
            "removed/data/old.txt",
        ] {
            fs::create_dir_all(there(path).parent().unwrap()).unwrap();
            fs::write(there(path), "x").unwrap();
        }
        let known = BTreeSet::from(["tell".to_owned(), "never-there".to_owned()]);
        clear(home.path(), &known);
        for gone in [
            ".fetch-abc",
            ".gone-1",
            "tell/.new-2",
            "tell/.gone-3",
            "removed",
        ] {
            assert!(!there(gone).exists(), "{gone}");
        }
        for kept in ["tell/0123456789abcdef/main.mjs", "tell/data/kept.txt"] {
            assert!(there(kept).is_file(), "{kept}");
        }
        away(&there("tell")).expect("away");
        assert!(!there("tell").exists());
        away(&there("tell")).expect("nothing there is fine");
        assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
        clear(&there("no such folder"), &known);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_keeps_that_it_can_be_started() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let mut package = Package::default();
        package
            .add(
                "run.sh",
                Content {
                    bytes: b"#!/bin/sh\n".to_vec(),
                    executable: true,
                },
            )
            .unwrap();
        let dir = home.path().join("v");
        package.write(&dir).unwrap();
        let entries = package.entries();
        unchanged(&dir, &entries).unwrap();
        fs::set_permissions(dir.join("run.sh"), fs::Permissions::from_mode(0o600)).unwrap();
        unchanged(&dir, &entries).expect_err("no longer a program");
    }

    #[test]
    fn the_digest_names_paths_contents_and_nothing_else() {
        let of = |files: &[(&str, &[u8])]| digest(&Package::of(files).entries());
        let one = of(&[("a", b"1"), ("b", b"2")]);
        assert_eq!(one.len(), 64);
        assert_eq!(one, of(&[("b", b"2"), ("a", b"1")]));
        for other in [
            of(&[("a", b"1")]),
            of(&[("a", b"2"), ("b", b"1")]),
            of(&[("ab", b"1"), ("c", b"2")]),
            of(&[("a", b"1"), ("b", b"2"), ("c", b"")]),
        ] {
            assert_ne!(one, other);
        }
        let mut entries = Package::of(&[("a", b"1"), ("b", b"2")]).entries();
        entries[0].executable = true;
        assert_ne!(one, digest(&entries));
    }
}
