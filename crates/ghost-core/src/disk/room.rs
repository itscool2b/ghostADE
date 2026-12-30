//! How much room a disk has left, and sizes in words.

use std::io;
use std::path::Path;

/// How many bytes this person's programs can still write to the disk `folder` is on. The folder has
/// to exist. A link on the way is followed, as writing into the folder would.
pub fn free(folder: &Path) -> io::Result<u64> {
    platform::free(folder)
}

/// A size as the window writes it too (`formatBytes` in `lib/dataCleanup.ts`): "9.9 GB", "340 MB",
/// "12 KB".
pub fn words(bytes: u64) -> String {
    let units = ["KB", "MB", "GB", "TB"];
    let mut value = bytes.max(1) as f64 / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    let rounded = if value < 10.0 && unit > 0 {
        (value * 10.0).round() / 10.0
    } else {
        value.ceil()
    };
    format!("{rounded} {}", units[unit])
}

#[cfg(windows)]
mod platform {
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::null_mut;

    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    #[allow(unsafe_code)]
    pub(super) fn free(folder: &Path) -> io::Result<u64> {
        let mut wide: Vec<u16> = folder.as_os_str().encode_wide().collect();
        // Windows asks for it where the folder is a share of its own (`\\server\share`).
        if !matches!(wide.last(), Some(&last) if last == u16::from(b'\\') || last == u16::from(b'/'))
        {
            wide.push(u16::from(b'\\'));
        }
        wide.push(0);
        let mut free = 0u64;
        // SAFETY: `wide` ends with a NUL and outlives the call, `free` is a live local, and the two
        // other results may be null when they are not wanted.
        let read = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, null_mut(), null_mut()) };
        if read == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(free)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::c_void;
    use std::io;
    use std::path::Path;
    use std::ptr::null_mut;

    use objc2_core_foundation::{
        CFNumber, CFRetained, CFURL, kCFURLVolumeAvailableCapacityForImportantUsageKey,
    };

    /// What Finder calls available. `statvfs` leaves out what macOS gives back by itself once a
    /// program needs it (local snapshots, files that are in iCloud too), often tens of gigabytes, so
    /// by its number alone Ghost would refuse on a Mac that has the room.
    pub(super) fn free(folder: &Path) -> io::Result<u64> {
        let plain = super::statvfs(folder);
        match (for_important_use(folder), plain) {
            // Zero is what volumes that do not keep this number answer (a network share, a stick).
            (Some(available), Ok(plain)) => Ok(available.max(plain)),
            (Some(available), Err(_)) if available > 0 => Ok(available),
            (_, plain) => plain,
        }
    }

    #[allow(unsafe_code)]
    fn for_important_use(folder: &Path) -> Option<u64> {
        let url = CFURL::from_directory_path(folder)?;
        let mut number: *const CFNumber = null_mut();
        // SAFETY: the key is a constant of CoreFoundation, the value's pointer points at a live
        // local, and no error is asked for.
        let read = unsafe {
            url.resource_property_for_key(
                kCFURLVolumeAvailableCapacityForImportantUsageKey,
                (&raw mut number).cast::<c_void>(),
                null_mut(),
            )
        };
        if !read {
            return None;
        }
        // SAFETY: for this key a successful call answers a CFNumber this code then owns, or null.
        let number = unsafe {
            std::ptr::NonNull::new(number.cast_mut()).map(|number| CFRetained::from_raw(number))
        }?;
        number.as_i64().and_then(|bytes| u64::try_from(bytes).ok())
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod platform {
    pub(super) use super::statvfs as free;
}

/// Unix's own count of what an ordinary account may still write.
#[cfg(unix)]
fn statvfs(folder: &Path) -> io::Result<u64> {
    let disk = nix::sys::statvfs::statvfs(folder)?;
    // Their widths differ from system to system.
    #[allow(clippy::useless_conversion, clippy::unnecessary_cast)]
    let (blocks, size) = (disk.blocks_available() as u64, disk.fragment_size() as u64);
    Ok(blocks.saturating_mul(size))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_as_the_window_writes_them() {
        for (bytes, text) in [
            (0, "1 KB"),
            (12_000, "12 KB"),
            (356_515_840, "340 MB"),
            (1_288_490_189, "1.2 GB"),
            (1024 * 1024 * 1024, "1 GB"),
            (9 * 1024 * 1024 * 1024 + 966_367_642, "9.9 GB"),
            (20_937_965_568, "20 GB"),
        ] {
            assert_eq!(words(bytes), text, "{bytes}");
        }
    }

    #[test]
    fn a_disk_says_how_much_room_it_has() {
        let dir = tempfile::tempdir().expect("tempdir");
        let free = free(dir.path()).expect("free");
        assert!(free > 0, "the tests run on a disk with room");
        assert!(free < 1 << 60, "in bytes: {free}");
    }

    #[test]
    fn a_folder_that_is_not_there_is_an_error() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert!(free(&dir.path().join("gone")).is_err());
    }
}
