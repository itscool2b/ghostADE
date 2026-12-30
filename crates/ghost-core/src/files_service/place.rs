//! What a path from an agent names inside a folder a side chat may read, and nothing else.
//!
//! Two rules, in this order. The letters first: a path that means another place, another computer
//! or a device is refused as text, before the disk is asked anything. On Windows the mere question
//! whether `\\computer\share\x` is there signs the person in at that computer. Then the disk, one
//! name at a time from the folder down. The system never follows a link here: its words are read
//! and judged like the path itself, and it is taken only as far as it stays in the folder.
//!
//! What comes out is the very path that is opened, with no link left in it, so no second reading
//! of the name can lead elsewhere.
use crate::fsutil::{plain_part, plain_path};
use crate::session::file_open::Folder;
use std::path::PathBuf;

/// Links on the way to one place. More are a circle.
const LINKS: usize = 32;
const PATH_BYTES: usize = 4096;

/// How a system reads a path. Both can be asked on any computer, so the table that proves them
/// runs on all of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reading {
    Windows,
    Unix,
}

const HERE: Reading = if cfg!(windows) {
    Reading::Windows
} else {
    Reading::Unix
};

/// Where a path counts from.
#[derive(Debug, PartialEq, Eq)]
enum Start {
    /// The folder it is read in.
    Here,
    /// `/`.
    Root,
    /// `C:\`, in capitals.
    Drive(char),
    /// `\\`: another computer's share, or a device.
    Share,
}

/// One step of a path: into something that has this name, or back out.
#[derive(Debug, PartialEq, Eq)]
enum Step {
    Into(String),
    Out,
}

/// The way a path describes: whether it counts from the folder itself, and its steps.
#[derive(Debug, PartialEq, Eq)]
struct Way {
    from_folder: bool,
    steps: Vec<Step>,
}

impl Reading {
    fn separates(self, letter: char) -> bool {
        letter == '/' || (self == Reading::Windows && letter == '\\')
    }

    /// A path's start and what follows it. `None` for one that counts from wherever its drive
    /// stands at the moment (`C:x`).
    fn split(self, path: &str) -> Option<(Start, Vec<&str>)> {
        let mut letters = path.chars();
        let mut next = || letters.next().map(|one| (one, self.separates(one)));
        let (start, rest) = match (self, next(), next(), next()) {
            (Reading::Windows, Some((_, true)), Some((_, true)), _) => (Start::Share, path),
            (Reading::Windows, Some((drive, _)), Some((':', _)), after)
                if drive.is_ascii_alphabetic() =>
            {
                if after.is_some_and(|(_, separates)| !separates) {
                    return None;
                }
                (Start::Drive(drive.to_ascii_uppercase()), &path[2..])
            }
            // Git Bash writes `C:\x` as `/c/x`.
            (Reading::Windows, Some(('/', _)), Some((drive, _)), Some(('/', _)))
                if drive.is_ascii_alphabetic() =>
            {
                (Start::Drive(drive.to_ascii_uppercase()), &path[2..])
            }
            (_, Some((_, true)), _, _) => (Start::Root, path),
            _ => (Start::Here, path),
        };
        let parts = rest
            .split(|letter| self.separates(letter))
            .filter(|part| !part.is_empty())
            .collect();
        Some((start, parts))
    }

    fn same(self, one: &str, two: &str) -> bool {
        match self {
            Reading::Windows => one.to_lowercase() == two.to_lowercase(),
            Reading::Unix => one == two,
        }
    }

    /// The way of `path` in a folder that is written like one of `roots`. `None` when it starts
    /// anywhere else, or holds a name that this system reads as something other than that name.
    fn way(self, path: &str, roots: &[&str]) -> Option<Way> {
        if path.len() > PATH_BYTES || path.contains(char::is_control) {
            return None;
        }
        let (start, parts) = self.split(path)?;
        let below = if start == Start::Here {
            &parts[..]
        } else {
            roots.iter().find_map(|root| {
                let (from, root) = self.split(root)?;
                let (above, below) = parts.split_at_checked(root.len())?;
                let same = above
                    .iter()
                    .zip(&root)
                    .all(|(one, two)| self.same(one, two));
                (start == from && same).then_some(below)
            })?
        };
        let steps = below
            .iter()
            .filter(|part| **part != ".")
            .map(|part| match *part {
                ".." => Some(Step::Out),
                // A device (`NUL`), a stream of a file (`x:y`), a name Windows would shorten.
                name if self == Reading::Windows && !plain_part(name) => None,
                name => Some(Step::Into(name.to_owned())),
            })
            .collect::<Option<_>>()?;
        Some(Way {
            from_folder: start != Start::Here,
            steps,
        })
    }
}

/// What a path led to.
#[derive(Debug)]
pub(super) struct Found {
    pub(super) path: PathBuf,
    pub(super) folder: bool,
    pub(super) file: bool,
}

/// The names `asked` ends with, when that is all it says: `main.rs` or `src/main.rs`, and not where
/// they start.
pub(super) fn ending(asked: &str) -> Option<String> {
    let way = HERE.way(asked, &[])?;
    let (_, parts) = HERE.split(asked)?;
    if parts.first() == Some(&".") {
        return None;
    }
    let names: Vec<&str> = way
        .steps
        .iter()
        .map(|step| match step {
            Step::Into(name) => Some(name.as_str()),
            Step::Out => None,
        })
        .collect::<Option<_>>()?;
    (!names.is_empty()).then(|| names.join("/"))
}

/// Whether the path `below` a folder, with `/` between its names, ends with those of [`ending`].
pub(super) fn ends_with(below: &str, ending: &str) -> bool {
    let mut names = below.rsplit('/');
    ending
        .rsplit('/')
        .all(|wanted| names.next().is_some_and(|name| HERE.same(name, wanted)))
}

/// The place in `folder` that `asked` names.
pub(super) fn find(folder: &Folder, asked: &str) -> Option<Found> {
    let roots = folder.spellings();
    let way = HERE.way(asked, &roots)?;
    let mut path = folder.root().to_path_buf();
    // How many names below the folder `path` is. No link is ever left in it, so the way out of a
    // folder is the name before it.
    let mut depth = 0_usize;
    let mut links = 0;
    let mut left: Vec<Step> = way.steps.into_iter().rev().collect();
    while let Some(step) = left.pop() {
        let Step::Into(name) = step else {
            depth = depth.checked_sub(1)?;
            path.pop();
            continue;
        };
        path.push(name);
        if !path.symlink_metadata().ok()?.file_type().is_symlink() {
            depth += 1;
            continue;
        }
        links += 1;
        if links > LINKS {
            return None;
        }
        let words = plain_path(&path.read_link().ok()?);
        let way = HERE.way(words.to_str()?, &roots)?;
        path.pop();
        if way.from_folder {
            path = folder.root().to_path_buf();
            depth = 0;
        }
        left.extend(way.steps.into_iter().rev());
    }
    let kind = path.symlink_metadata().ok()?.file_type();
    Some(Found {
        folder: kind.is_dir(),
        file: kind.is_file(),
        path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn into(names: &[&str]) -> Vec<Step> {
        names
            .iter()
            .map(|name| match *name {
                ".." => Step::Out,
                name => Step::Into(name.into()),
            })
            .collect()
    }

    /// The names a path goes through from the folder, on the system `reading` stands for.
    #[test]
    fn a_path_is_judged_by_its_letters_on_every_system() {
        let windows = [r"C:\work\Ghost", r"D:\link"];
        let share = [r"\\server\share\ghost"];
        let unix = ["/home/me/ghost", "/link"];
        let nothing: &[&str] = &[];
        for (reading, roots, path, wanted) in [
            // From the folder.
            (
                Reading::Windows,
                &windows[..],
                "src/main.rs",
                Some(&["src", "main.rs"][..]),
            ),
            (
                Reading::Windows,
                &windows,
                r".\src\\main.rs\",
                Some(&["src", "main.rs"]),
            ),
            (
                Reading::Windows,
                &windows,
                "src/../a b/ü.md",
                Some(&["src", "..", "a b", "ü.md"]),
            ),
            (Reading::Windows, &windows, ".", Some(nothing)),
            (Reading::Windows, &windows, "", Some(nothing)),
            // In full, however it is written.
            (
                Reading::Windows,
                &windows,
                r"c:\WORK\ghost\src",
                Some(&["src"]),
            ),
            (Reading::Windows, &windows, "C:/work/ghost", Some(nothing)),
            (
                Reading::Windows,
                &windows,
                "/c/work/ghost/src",
                Some(&["src"]),
            ),
            (Reading::Windows, &windows, r"d:\link\src", Some(&["src"])),
            // Another place.
            (Reading::Windows, &windows, r"C:\work", None),
            (Reading::Windows, &windows, r"C:\work\Ghost-more\x", None),
            (Reading::Windows, &windows, r"C:\work\..\work\Ghost\x", None),
            (Reading::Windows, &windows, r"E:\work\Ghost\x", None),
            (Reading::Windows, &windows, r"C:\Windows\win.ini", None),
            (Reading::Windows, &windows, "C:", None),
            // From wherever the drive stands.
            (Reading::Windows, &windows, "C:x", None),
            (Reading::Windows, &windows, r"C:work\Ghost\x", None),
            // From the root of whichever drive that is.
            (Reading::Windows, &windows, r"\work\Ghost\x", None),
            (Reading::Windows, &windows, "/work/Ghost/x", None),
            (Reading::Windows, &windows, "/etc/passwd", None),
            // Another computer, and devices, in every spelling.
            (Reading::Windows, &windows, r"\\somebody\share\x", None),
            (Reading::Windows, &windows, "//somebody/share/x", None),
            (Reading::Windows, &windows, r"\/somebody/share/x", None),
            (Reading::Windows, &windows, r"/\somebody\share\x", None),
            (
                Reading::Windows,
                &windows,
                r"\\somebody@8080\DavWWWRoot\x",
                None,
            ),
            (
                Reading::Windows,
                &windows,
                r"\\?\UNC\somebody\share\x",
                None,
            ),
            (
                Reading::Windows,
                &windows,
                r"\\.\UNC\somebody\share\x",
                None,
            ),
            (
                Reading::Windows,
                &windows,
                r"\??\UNC\somebody\share\x",
                None,
            ),
            (Reading::Windows, &windows, r"\\?\C:\work\Ghost\x", None),
            (Reading::Windows, &windows, r"\\.\C:\work\Ghost\x", None),
            (Reading::Windows, &windows, r"\??\C:\work\Ghost\x", None),
            (Reading::Windows, &windows, r"\\.\pipe\x", None),
            (Reading::Windows, &windows, r"\\.\PhysicalDrive0", None),
            (
                Reading::Windows,
                &windows,
                r"\Device\Mup\somebody\share\x",
                None,
            ),
            (Reading::Windows, &windows, "file://somebody/share/x", None),
            // A name that is not the name of a file.
            (Reading::Windows, &windows, "NUL", None),
            (Reading::Windows, &windows, "src/con.txt", None),
            (Reading::Windows, &windows, "aux .txt", None),
            (Reading::Windows, &windows, "src/COM1", None),
            (Reading::Windows, &windows, "lpt¹", None),
            (Reading::Windows, &windows, "CONIN$", None),
            (Reading::Windows, &windows, "main.rs:hidden", None),
            (Reading::Windows, &windows, "main.rs::$DATA", None),
            (
                Reading::Windows,
                &windows,
                "src::$INDEX_ALLOCATION/main.rs",
                None,
            ),
            (Reading::Windows, &windows, r"C:\work\Ghost\src:x", None),
            (Reading::Windows, &windows, "main.rs.", None),
            (Reading::Windows, &windows, "main.rs ", None),
            (Reading::Windows, &windows, "src /main.rs", None),
            (Reading::Windows, &windows, "...", None),
            (Reading::Windows, &windows, "src/*.rs", None),
            (Reading::Windows, &windows, "ma?n.rs", None),
            (Reading::Windows, &windows, "main.rs\0", None),
            (Reading::Windows, &windows, "a\nb", None),
            // A folder that is on a share itself: there, and nowhere else on it.
            (
                Reading::Windows,
                &share,
                r"\\SERVER\share\ghost\src",
                Some(&["src"]),
            ),
            (
                Reading::Windows,
                &share,
                "//server/share/ghost/src",
                Some(&["src"]),
            ),
            (Reading::Windows, &share, "src", Some(&["src"])),
            (Reading::Windows, &share, r"\\server\share\other", None),
            (Reading::Windows, &share, r"\\server\other\ghost\x", None),
            (Reading::Windows, &share, r"\\somebody\share\ghost\x", None),
            (Reading::Windows, &share, r"\server\share\ghost\x", None),
            // Elsewhere those are names like any other, and `/` alone parts them.
            (
                Reading::Unix,
                &unix,
                "src/main.rs",
                Some(&["src", "main.rs"]),
            ),
            (Reading::Unix, &unix, "/home/me/ghost/src", Some(&["src"])),
            (Reading::Unix, &unix, "//link//src/", Some(&["src"])),
            (Reading::Unix, &unix, "/home/me/ghost", Some(nothing)),
            (
                Reading::Unix,
                &unix,
                r"\\somebody\share",
                Some(&[r"\\somebody\share"]),
            ),
            (Reading::Unix, &unix, "NUL", Some(&["NUL"])),
            (Reading::Unix, &unix, "main.rs:x", Some(&["main.rs:x"])),
            (
                Reading::Unix,
                &unix,
                "~/.ssh/id_rsa",
                Some(&["~", ".ssh", "id_rsa"]),
            ),
            (Reading::Unix, &unix, "@note.txt", Some(&["@note.txt"])),
            (Reading::Unix, &unix, "/HOME/me/ghost/src", None),
            (Reading::Unix, &unix, "/home/me/ghost-more/x", None),
            (Reading::Unix, &unix, "/home/me", None),
            (Reading::Unix, &unix, "/net/somebody/share/x", None),
            (Reading::Unix, &unix, "/etc/passwd", None),
            (Reading::Unix, &unix, "/", None),
            (Reading::Unix, &unix, "main.rs\0", None),
        ] {
            let way = reading.way(path, roots);
            assert_eq!(
                way.as_ref().map(|way| &way.steps),
                wanted.map(into).as_ref(),
                "{reading:?} {path:?}"
            );
            // What is refused as an agent's path is refused as the words of a link: it is the
            // same question.
            if let Some(way) = way {
                let (start, _) = reading.split(path).unwrap();
                assert_eq!(way.from_folder, start != Start::Here, "{path:?}");
            }
        }
        let long = "x".repeat(PATH_BYTES + 1);
        assert!(HERE.way(&long, &unix).is_none());
        assert!(Reading::Unix.way("/home/me/ghost/x", &[]).is_none());
    }

    #[test]
    fn the_end_of_a_path_is_only_that() {
        for (asked, wanted) in [
            ("main.rs", Some("main.rs")),
            ("src//main.rs", Some("src/main.rs")),
            // They say where they start.
            ("./main.rs", None),
            ("/main.rs", None),
            ("../main.rs", None),
            ("src/../main.rs", None),
            ("", None),
            (".", None),
        ] {
            assert_eq!(ending(asked).as_deref(), wanted, "{asked}");
        }
        assert_eq!(
            ending(r"src\main.rs").as_deref(),
            Some(if cfg!(windows) {
                "src/main.rs"
            } else {
                r"src\main.rs"
            })
        );
        assert_eq!(ending("C:main.rs").is_none(), cfg!(windows));
        for (below, end, yes) in [
            ("src/deep/main.rs", "main.rs", true),
            ("src/deep/main.rs", "deep/main.rs", true),
            ("main.rs", "main.rs", true),
            ("main.rs", "deep/main.rs", false),
            ("src/deep/domain.rs", "main.rs", false),
            ("src/deep/main.rs", "Main.rs", cfg!(windows)),
        ] {
            assert_eq!(ends_with(below, end), yes, "{below} {end}");
        }
    }

    /// The answer of `look`, once it came at once. Whoever asks a computer that answers nobody
    /// waits twenty seconds every time, and whoever does not waits only when this one is busy.
    fn at_once<T>(mut look: impl FnMut() -> T) -> T {
        for _ in 0..3 {
            let begun = std::time::Instant::now();
            let seen = look();
            if begun.elapsed() < std::time::Duration::from_secs(10) {
                return seen;
            }
        }
        panic!("another computer was asked");
    }

    struct Tree {
        _temp: tempfile::TempDir,
        folder: Folder,
        root: PathBuf,
        beside: PathBuf,
    }

    fn tree() -> Tree {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        let beside = temp.path().join("beside");
        fs::create_dir_all(root.join("src/deep")).unwrap();
        fs::create_dir_all(&beside).unwrap();
        fs::write(root.join("src/main.rs"), "main").unwrap();
        fs::write(root.join("src/deep/run.rs"), "run").unwrap();
        fs::write(beside.join("notes.md"), "away").unwrap();
        Tree {
            folder: Folder::new(&root).unwrap(),
            _temp: temp,
            root,
            beside,
        }
    }

    /// What is found is written from the folder's real path, with no link and no way back in it.
    #[test]
    fn a_place_is_found_from_the_folder_down() {
        let tree = tree();
        let real = tree.folder.root();
        for (asked, wanted) in [
            ("src/main.rs", "src/main.rs"),
            ("./src/deep/../main.rs", "src/main.rs"),
            ("src/deep/..", "src"),
        ] {
            let found = find(&tree.folder, asked).unwrap();
            let names: PathBuf = wanted.split('/').collect();
            assert_eq!(found.path, real.join(names), "{asked}");
            assert_eq!(found.file, wanted.contains('.'), "{asked}");
            assert_eq!(found.folder, !found.file);
        }
        assert_eq!(find(&tree.folder, "").unwrap().path, real);
        let full = tree.root.join("src").join("main.rs");
        assert!(find(&tree.folder, full.to_str().unwrap()).unwrap().file);
        for asked in [
            "..",
            "../beside/notes.md",
            "src/../../beside/notes.md",
            "src/deep/../../../project/src/main.rs",
            "src/gone.rs",
            "gone/../src/main.rs",
            tree.beside.join("notes.md").to_str().unwrap(),
        ] {
            let found = find(&tree.folder, asked);
            assert!(found.is_none(), "{asked}: {found:?}");
        }
    }

    /// A link to a folder, where this system lets one be made: a junction on Windows asks for no
    /// privilege, any other link there does.
    fn link(to: &str, at: PathBuf) -> bool {
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(to, at);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(to, at);
        match made {
            Ok(()) => true,
            Err(error) if cfg!(windows) => {
                eprintln!("no link to {to} can be made here: {error}");
                false
            }
            Err(error) => panic!("no link to {to}: {error}"),
        }
    }

    /// A link counts for where it leads, and it is asked by its words. None of these addresses is
    /// ever looked for: they answer nobody, and a question would take many seconds.
    #[test]
    fn a_link_leads_as_far_as_the_folder_and_not_further() {
        let tree = tree();
        let real = tree.folder.root().to_path_buf();
        let at = |name: &str| tree.root.join(name);
        let full = plain_path(&real).join("src");
        for (name, to, wanted) in [
            ("in", "src", Some("src")),
            ("down", "src/deep", Some("src/deep")),
            ("src/deep/up", "..", Some("src")),
            ("again", "in", Some("src")),
            ("full", full.to_str().unwrap(), Some("src")),
            ("out", "../beside", None),
            ("around", "src/../../beside", None),
            ("circle", "circle", None),
            ("beside", tree.beside.to_str().unwrap(), None),
            ("share", r"\\192.0.2.1\share", None),
            ("device", r"\\.\UNC\192.0.2.1\share", None),
            ("mounted", "/net/192.0.2.1/share", None),
            ("home", "~", None),
        ] {
            let to = if cfg!(windows) {
                to.replace('/', "\\")
            } else {
                to.to_owned()
            };
            if !link(&to, at(name)) {
                continue;
            }
            let found = at_once(|| find(&tree.folder, name)).map(|found| found.path);
            let wanted = wanted.map(|to| real.join(to.split('/').collect::<PathBuf>()));
            assert_eq!(found, wanted, "{name} -> {to}");
            let below = find(&tree.folder, &format!("{name}/main.rs"));
            let there = wanted.is_some_and(|to| to.ends_with("src"));
            assert_eq!(below.is_some(), there, "{name}/main.rs");
        }
    }

    /// The letters are judged before the disk is asked.
    #[test]
    fn no_path_is_a_question_to_another_computer() {
        let tree = tree();
        for asked in [
            r"\\192.0.2.1\share\x",
            "//192.0.2.1/share/x",
            r"\\?\UNC\192.0.2.1\share\x",
            r"\\.\UNC\192.0.2.1\share\x",
            r"\??\UNC\192.0.2.1\share\x",
        ] {
            assert!(at_once(|| find(&tree.folder, asked)).is_none(), "{asked}");
            // And nothing is looked for that would only end like it.
            assert_eq!(
                ending(asked).is_some(),
                cfg!(unix) && !asked.starts_with('/')
            );
        }
    }

    /// The one kind of link anybody can make on Windows.
    #[cfg(windows)]
    #[test]
    fn a_junction_leads_as_far_as_the_folder_and_not_further() {
        let tree = tree();
        let real = tree.folder.root().to_path_buf();
        for (name, to, wanted) in [
            ("inside", tree.root.join("src"), Some("src")),
            ("outside", tree.beside.clone(), None),
            ("circle", tree.root.join("circle"), None),
            ("round", tree.root.join("back"), None),
            ("back", tree.root.join("round"), None),
        ] {
            let made = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(tree.root.join(name))
                .arg(&to)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(made.success());
            let found = find(&tree.folder, name).map(|found| found.path);
            assert_eq!(found, wanted.map(|to| real.join(to)), "{name}");
        }
        assert!(find(&tree.folder, "inside/main.rs").unwrap().file);
        assert!(find(&tree.folder, "outside/notes.md").is_none());
    }
}
