//! How much a tree of files takes up on the disk.
//!
//! - **A link is never followed.** What it leads to is somebody else's, and a link in a circle would
//!   never end. Only the folder a walk is asked for may itself be a link: Ghost's own folders can be
//!   on another disk that way, and Ghost uses them through it.
//! - **A file with several names counts once.** pnpm gives a project's packages the same files again
//!   and again under new names, and so does Cargo with what it builds: by their names, the worktrees
//!   of one project would come to many times what they take up.
//! - **What a file takes up, not how long it is**, where the system says it: a file with holes, a
//!   compressed one and one that is only in the cloud take up less.
//! - What cannot be read is counted as that and the walk goes on. What disappears meanwhile is not:
//!   folders change while somebody looks at them.
//!
//! [`Walk`] asks whether to go on after every folder, so it can be stopped, and rest, at any time.

use std::collections::HashSet;
use std::io;
use std::ops::AddAssign;
use std::path::{Path, PathBuf};

/// What a tree comes to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tally {
    pub bytes: u64,
    pub files: u64,
    /// Folders and files that could not be read: the tree is at least this large.
    pub unread: u64,
}

impl AddAssign for Tally {
    fn add_assign(&mut self, other: Tally) {
        self.bytes = self.bytes.saturating_add(other.bytes);
        self.files = self.files.saturating_add(other.files);
        self.unread = self.unread.saturating_add(other.unread);
    }
}

/// A walk was told to stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stopped;

/// One name in a folder.
struct Entry {
    path: PathBuf,
    what: What,
}

enum What {
    Folder,
    /// A link, a socket: something that takes up nothing worth naming.
    Nothing,
    File {
        bytes: u64,
        /// The file's number on its disk, where it may have more names than this one.
        id: Option<(u64, u64)>,
    },
}

/// At most this many files are remembered (some 40 MB). Past that a file counts under each name.
const REMEMBERED: usize = 4_000_000;

/// Goes through trees, one after another, and counts no file twice.
#[derive(Default)]
pub struct Walk {
    seen: HashSet<(u64, u64)>,
    lister: platform::Lister,
}

impl Walk {
    /// Everything under `path`, or the file that is there. Nothing there is an empty tally.
    /// `go_on` is told what it came to so far after each folder; false stops the walk.
    pub fn tree(
        &mut self,
        path: &Path,
        go_on: &mut dyn FnMut(Tally) -> bool,
    ) -> Result<Tally, Stopped> {
        let mut tally = Tally::default();
        // Followed: this one is Ghost's own (see the module docs).
        match std::fs::metadata(path) {
            Ok(meta) if meta.is_dir() => {}
            Ok(meta) => {
                tally.bytes = platform::taken(&meta);
                tally.files = 1;
                return if go_on(tally) {
                    Ok(tally)
                } else {
                    Err(Stopped)
                };
            }
            Err(error) => {
                tally.unread = u64::from(!gone(&error));
                return Ok(tally);
            }
        }
        let Walk { seen, lister } = self;
        let mut folders = vec![path.to_path_buf()];
        while let Some(folder) = folders.pop() {
            let listed = lister.list(&folder, &mut |entry| match entry {
                Ok(Entry { path, what }) => match what {
                    What::Folder => folders.push(path),
                    What::Nothing => {}
                    What::File { bytes, id } => {
                        let again = id.is_some_and(|id| {
                            if seen.len() < REMEMBERED {
                                !seen.insert(id)
                            } else {
                                seen.contains(&id)
                            }
                        });
                        if !again {
                            tally.bytes = tally.bytes.saturating_add(bytes);
                            tally.files += 1;
                        }
                    }
                },
                Err(error) => tally.unread += u64::from(!gone(&error)),
            });
            if let Err(error) = listed {
                tally.unread += u64::from(!gone(&error));
            }
            if !go_on(tally) {
                return Err(Stopped);
            }
        }
        Ok(tally)
    }
}

/// Whether it is simply not there (any more).
fn gone(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::NotFound
}

/// What one listed name is, from the standard library's listing.
fn listed(entry: io::Result<std::fs::DirEntry>) -> io::Result<Entry> {
    let entry = entry?;
    let kind = entry.file_type()?;
    let path = entry.path();
    if kind.is_dir() {
        return Ok(Entry {
            path,
            what: What::Folder,
        });
    }
    if !kind.is_file() {
        return Ok(Entry {
            path,
            what: What::Nothing,
        });
    }
    // Of the entry itself: a link is not followed here either.
    let meta = entry.metadata()?;
    Ok(Entry {
        path,
        what: What::File {
            bytes: platform::taken(&meta),
            id: platform::number(&meta),
        },
    })
}

fn plain_list(folder: &Path, each: &mut dyn FnMut(io::Result<Entry>)) -> io::Result<()> {
    for entry in std::fs::read_dir(folder)? {
        each(listed(entry));
    }
    Ok(())
}

#[cfg(unix)]
mod platform {
    use std::fs::Metadata;
    use std::io;
    use std::os::unix::fs::MetadataExt;
    use std::path::Path;

    use super::Entry;

    #[derive(Default)]
    pub(super) struct Lister;

    impl Lister {
        pub(super) fn list(
            &mut self,
            folder: &Path,
            each: &mut dyn FnMut(io::Result<Entry>),
        ) -> io::Result<()> {
            super::plain_list(folder, each)
        }
    }

    /// Always counted in blocks of this size, whatever the disk's own are.
    const BLOCK: u64 = 512;

    pub(super) fn taken(meta: &Metadata) -> u64 {
        meta.blocks().saturating_mul(BLOCK)
    }

    /// Only where the file has another name: nothing else needs remembering.
    pub(super) fn number(meta: &Metadata) -> Option<(u64, u64)> {
        (meta.nlink() > 1).then(|| (meta.dev(), meta.ino()))
    }
}

/// Windows says the numbers of a folder's files, and what each takes up, in the listing itself, but
/// only to `GetFileInformationByHandleEx`: the standard library's listing knows only how long a file
/// is, and asking each one for the rest opens every file.
#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::fs::{File, Metadata, OpenOptions};
    use std::io;
    use std::os::windows::ffi::OsStringExt;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::{Component, Path};

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_LIST_DIRECTORY, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        FileIdBothDirectoryInfo, GetFileInformationByHandleEx,
    };

    use super::{Entry, What};

    /// Room for some hundred names at a time, in whole `u64` for the records' alignment.
    const WORDS: usize = 8 * 1024;

    /// Keeps the room for the answers from folder to folder.
    #[derive(Default)]
    pub(super) struct Lister {
        answer: Vec<u64>,
    }

    /// Where the parts of a `FILE_ID_BOTH_DIR_INFO` are.
    const NEXT: usize = 0;
    const LENGTH: usize = 40;
    const TAKEN: usize = 48;
    const ATTRIBUTES: usize = 56;
    const NAME_BYTES: usize = 60;
    const NUMBER: usize = 96;
    const NAME: usize = 104;

    /// How long the file is, which is all the standard library says of it.
    pub(super) fn taken(meta: &Metadata) -> u64 {
        meta.file_size()
    }

    pub(super) fn number(_: &Metadata) -> Option<(u64, u64)> {
        None
    }

    impl Lister {
        pub(super) fn list(
            &mut self,
            folder: &Path,
            each: &mut dyn FnMut(io::Result<Entry>),
        ) -> io::Result<()> {
            let open = OpenOptions::new()
                .access_mode(FILE_LIST_DIRECTORY)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                // How Windows opens a folder.
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .open(folder)?;
            let disk = disk(folder);
            self.answer.resize(WORDS, 0);
            let mut first = true;
            loop {
                match ask(&open, &mut self.answer) {
                    Ok(answer) => records(answer, folder, disk, &mut |entry| each(Ok(entry))),
                    Err(error)
                        if [ERROR_NO_MORE_FILES, ERROR_FILE_NOT_FOUND]
                            .iter()
                            .any(|end| error.raw_os_error() == i32::try_from(*end).ok()) =>
                    {
                        return Ok(());
                    }
                    // Not every disk knows this question (a share, an older format).
                    Err(_) if first => return super::plain_list(folder, each),
                    Err(error) => return Err(error),
                }
                first = false;
            }
        }
    }

    /// The next names of an open folder, as Windows writes them into `answer`.
    #[allow(unsafe_code)]
    fn ask<'a>(folder: &File, answer: &'a mut [u64]) -> io::Result<&'a [u8]> {
        let size = std::mem::size_of_val(answer);
        // SAFETY: the handle is open for as long as `folder` is, and `answer` is a live, writable
        // stretch of `size` bytes, aligned as the records want it.
        let read = unsafe {
            GetFileInformationByHandleEx(
                folder.as_raw_handle(),
                FileIdBothDirectoryInfo,
                answer.as_mut_ptr().cast(),
                u32::try_from(size).unwrap_or(u32::MAX),
            )
        };
        if read == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the same live stretch, borrowed for as long as the bytes are, and any bytes are `u8`.
        Ok(unsafe { std::slice::from_raw_parts(answer.as_ptr().cast::<u8>(), size) })
    }

    /// Goes through the records in `bytes`. A record that says it goes on past the end is the last.
    pub(super) fn records(bytes: &[u8], folder: &Path, disk: u64, each: &mut dyn FnMut(Entry)) {
        let word = |at: usize| -> Option<u64> {
            Some(u64::from_ne_bytes(bytes.get(at..at + 8)?.try_into().ok()?))
        };
        let half = |at: usize| -> Option<u32> {
            Some(u32::from_ne_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
        };
        let mut at = 0usize;
        loop {
            let (
                Some(next),
                Some(length),
                Some(taken),
                Some(attributes),
                Some(named),
                Some(number),
            ) = (
                half(at + NEXT),
                word(at + LENGTH),
                word(at + TAKEN),
                half(at + ATTRIBUTES),
                half(at + NAME_BYTES),
                word(at + NUMBER),
            )
            else {
                return;
            };
            let Some(name) = usize::try_from(named)
                .ok()
                .and_then(|named| bytes.get(at + NAME..at + NAME + named))
            else {
                return;
            };
            let name: Vec<u16> = name
                .as_chunks::<2>()
                .0
                .iter()
                .map(|unit| u16::from_ne_bytes(*unit))
                .collect();
            let name = OsString::from_wide(&name);
            if name != "." && name != ".." {
                let link = attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
                let folder_here = attributes & FILE_ATTRIBUTE_DIRECTORY != 0;
                let what = match (folder_here, link) {
                    (true, false) => What::Folder,
                    // A junction, or a disk that is mounted here, is a link too.
                    (true, true) => What::Nothing,
                    // A link to a file. A compressed file, and one that is kept in the cloud, is
                    // marked the same way, but has a length.
                    (false, true) if length == 0 => What::Nothing,
                    (false, _) => What::File {
                        bytes: taken,
                        // Neither is a number.
                        id: (number != 0 && number != u64::MAX).then_some((disk, number)),
                    },
                };
                each(Entry {
                    path: folder.join(name),
                    what,
                });
            }
            let Some(step) = usize::try_from(next).ok().filter(|step| *step > 0) else {
                return;
            };
            at += step;
        }
    }

    /// Something that tells one disk from another: a file's number says nothing without it. No walk
    /// goes from one disk to another below the folder it starts in, so the folder's own is enough.
    fn disk(folder: &Path) -> u64 {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        if let Some(Component::Prefix(prefix)) = folder.components().next() {
            prefix.as_os_str().to_ascii_lowercase().hash(&mut hasher);
        }
        hasher.finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(path: &Path) -> Tally {
        Walk::default()
            .tree(path, &mut |_| true)
            .expect("not stopped")
    }

    fn write(path: &Path, bytes: usize) {
        std::fs::create_dir_all(path.parent().expect("parent")).expect("folder");
        // Not zeros, which some disks do not write.
        let text: Vec<u8> = (0..bytes).map(|at| (at % 251) as u8 + 1).collect();
        std::fs::write(path, text).expect("write");
    }

    /// Files as large as whole blocks take up what they are long, on every disk the tests run on.
    const BLOCK: usize = 64 * 1024;

    #[test]
    fn a_tree_is_the_sum_of_its_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(&dir.path().join("a"), BLOCK);
        write(&dir.path().join("sub/b"), 2 * BLOCK);
        write(&dir.path().join("sub/deeper/still/c"), 3 * BLOCK);
        write(&dir.path().join("sub/empty"), 0);
        std::fs::create_dir(dir.path().join("nothing")).expect("folder");
        assert_eq!(
            tree(dir.path()),
            Tally {
                bytes: 6 * BLOCK as u64,
                files: 4,
                unread: 0
            }
        );
    }

    #[test]
    fn one_file_is_a_tree_too_and_nothing_is_nothing() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(&dir.path().join("a"), BLOCK);
        let one = tree(&dir.path().join("a"));
        assert_eq!((one.bytes, one.files, one.unread), (BLOCK as u64, 1, 0));
        assert_eq!(tree(&dir.path().join("gone")), Tally::default());
    }

    /// More names than one answer of the system has room for.
    #[test]
    fn a_large_folder_is_read_to_its_end() {
        let dir = tempfile::tempdir().expect("tempdir");
        for at in 0..1_500 {
            std::fs::write(
                dir.path()
                    .join(format!("a file with quite a long name, number {at}")),
                b"",
            )
            .expect("write");
        }
        assert_eq!(tree(dir.path()).files, 1_500);
    }

    /// pnpm and Cargo do this by the thousand.
    #[test]
    fn a_file_with_several_names_counts_once_in_one_walk() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = dir.path().join("one/file");
        write(&first, BLOCK);
        std::fs::create_dir(dir.path().join("two")).expect("folder");
        std::fs::hard_link(&first, dir.path().join("one/again")).expect("link");
        std::fs::hard_link(&first, dir.path().join("two/file")).expect("link");
        let counted = tree(dir.path());
        assert_eq!((counted.bytes, counted.files), (BLOCK as u64, 1));

        let mut walk = Walk::default();
        let mut bytes = |name: &str| {
            walk.tree(&dir.path().join(name), &mut |_| true)
                .expect("not stopped")
                .bytes
        };
        assert_eq!(bytes("one"), BLOCK as u64);
        assert_eq!(bytes("two"), 0, "counted with the first tree");
    }

    #[test]
    fn a_walk_stops_when_it_is_told_to() {
        let dir = tempfile::tempdir().expect("tempdir");
        for folder in 0..10 {
            write(&dir.path().join(format!("{folder}/file")), 10);
        }
        let mut asked = 0;
        let stopped = Walk::default().tree(dir.path(), &mut |_| {
            asked += 1;
            asked < 4
        });
        assert_eq!((stopped, asked), (Err(Stopped), 4), "at once");
        assert_eq!(
            Walk::default().tree(&dir.path().join("0/file"), &mut |_| false),
            Err(Stopped),
            "a single file too"
        );
    }

    /// What it has so far only grows, so whoever shows it never has to take something back.
    #[test]
    fn it_says_how_far_it_is_after_every_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(&dir.path().join("a"), BLOCK);
        write(&dir.path().join("sub/b"), BLOCK);
        let mut said = Vec::new();
        Walk::default()
            .tree(dir.path(), &mut |tally| {
                said.push(tally.bytes);
                true
            })
            .expect("tree");
        assert_eq!(said, [BLOCK as u64, 2 * BLOCK as u64]);
    }

    /// A folder somebody works in: files and folders appear and disappear under the walk.
    #[test]
    fn a_folder_that_changes_meanwhile_is_no_fault() {
        let dir = tempfile::tempdir().expect("tempdir");
        for folder in 0..40 {
            write(&dir.path().join(format!("{folder}/file")), 100);
        }
        let root = dir.path().to_path_buf();
        let mut at = 40;
        let tally = Walk::default()
            .tree(dir.path(), &mut |_| {
                // One goes and one comes with every folder that is read, for a while.
                if at < 60 {
                    let _ = std::fs::remove_dir_all(root.join(format!("{}", at - 40)));
                    write(&root.join(format!("{at}/file")), 100);
                    at += 1;
                }
                true
            })
            .expect("it ends");
        assert_eq!(tally.unread, 0, "{tally:?}");
        assert!(tally.files >= 20, "{tally:?}");
    }

    #[cfg(unix)]
    mod unix {
        use std::os::unix::fs::{PermissionsExt, symlink};

        use super::*;

        #[test]
        fn a_link_inside_is_never_followed() {
            let dir = tempfile::tempdir().expect("tempdir");
            let elsewhere = tempfile::tempdir().expect("tempdir");
            write(&elsewhere.path().join("large"), 4 * BLOCK);
            write(&dir.path().join("own"), BLOCK);
            symlink(elsewhere.path(), dir.path().join("folder")).expect("link");
            symlink(elsewhere.path().join("large"), dir.path().join("file")).expect("link");
            symlink(dir.path(), dir.path().join("circle")).expect("link");
            symlink("nowhere", dir.path().join("broken")).expect("link");
            assert_eq!(
                tree(dir.path()),
                Tally {
                    bytes: BLOCK as u64,
                    files: 1,
                    unread: 0
                }
            );
        }

        /// Ghost's own folders may be on another disk, behind a link.
        #[test]
        fn the_folder_it_starts_in_may_be_a_link() {
            let elsewhere = tempfile::tempdir().expect("tempdir");
            write(&elsewhere.path().join("file"), BLOCK);
            let dir = tempfile::tempdir().expect("tempdir");
            let link = dir.path().join("profiles");
            symlink(elsewhere.path(), &link).expect("link");
            assert_eq!(tree(&link).bytes, BLOCK as u64);
        }

        #[test]
        fn a_folder_without_the_right_to_read_it_is_said_and_the_rest_is_counted() {
            let dir = tempfile::tempdir().expect("tempdir");
            write(&dir.path().join("open/file"), BLOCK);
            write(&dir.path().join("closed/file"), BLOCK);
            let closed = dir.path().join("closed");
            std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(0o000))
                .expect("close it");
            if std::fs::read_dir(&closed).is_ok() {
                // An administrator may read everything.
                return;
            }
            let tally = tree(dir.path());
            std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(0o700))
                .expect("open it");
            assert_eq!((tally.bytes, tally.unread), (BLOCK as u64, 1));
        }

        /// It is a gigabyte long and takes up next to nothing.
        #[test]
        fn a_file_with_holes_counts_what_it_takes_up() {
            let dir = tempfile::tempdir().expect("tempdir");
            let file = std::fs::File::create(dir.path().join("holes")).expect("create");
            file.set_len(1024 * 1024 * 1024).expect("length");
            assert!(tree(dir.path()).bytes < 1024 * 1024);
        }
    }

    #[cfg(windows)]
    mod windows {
        use super::*;

        fn junction(link: &Path, target: &Path) {
            let made = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .expect("mklink");
            assert!(made.status.success(), "{made:?}");
        }

        #[test]
        fn a_junction_inside_is_never_followed() {
            let dir = tempfile::tempdir().expect("tempdir");
            let elsewhere = tempfile::tempdir().expect("tempdir");
            write(&elsewhere.path().join("large"), 4 * BLOCK);
            write(&dir.path().join("own"), BLOCK);
            junction(&dir.path().join("folder"), elsewhere.path());
            junction(&dir.path().join("circle"), dir.path());
            assert_eq!(
                tree(dir.path()),
                Tally {
                    bytes: BLOCK as u64,
                    files: 1,
                    unread: 0
                }
            );
        }

        #[test]
        fn the_folder_it_starts_in_may_be_a_junction() {
            let elsewhere = tempfile::tempdir().expect("tempdir");
            write(&elsewhere.path().join("file"), BLOCK);
            let dir = tempfile::tempdir().expect("tempdir");
            let link = dir.path().join("profiles");
            junction(&link, elsewhere.path());
            assert_eq!(tree(&link).bytes, BLOCK as u64);
        }

        /// What Windows answers is read by its lengths: an answer that is cut off, or says it goes on
        /// past its end, ends there.
        #[test]
        fn an_answer_that_is_cut_off_ends_there() {
            let mut bytes = vec![0u8; 160];
            let name: Vec<u8> = "ab".encode_utf16().flat_map(u16::to_ne_bytes).collect();
            for (at, value) in [(0usize, 112u32), (60, 4)] {
                bytes[at..at + 4].copy_from_slice(&value.to_ne_bytes());
            }
            for (at, value) in [(40usize, 7u64), (48, 4096), (96, 42)] {
                bytes[at..at + 8].copy_from_slice(&value.to_ne_bytes());
            }
            bytes[104..108].copy_from_slice(&name);
            let read = |bytes: &[u8]| {
                let mut found = Vec::new();
                platform::records(bytes, Path::new("C:/x"), 9, &mut |entry| {
                    if let What::File { bytes, id } = entry.what {
                        found.push((entry.path, bytes, id));
                    }
                });
                found
            };
            let one = (Path::new("C:/x").join("ab"), 4096, Some((9, 42)));
            assert_eq!(
                read(&bytes),
                std::slice::from_ref(&one),
                "the next one is cut off"
            );
            assert_eq!(read(&bytes[..107]), [], "its own name is");
            assert_eq!(read(&[]), []);
            bytes[..4].copy_from_slice(&u32::MAX.to_ne_bytes());
            assert_eq!(read(&bytes), [one], "the next one is nowhere");
        }
    }
}
