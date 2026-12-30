//! Wall-clock time as stored in the database and in JSON files, and how far this computer's own
//! clock is from it.

use std::time::{SystemTime, UNIX_EPOCH};

/// Current Unix time in milliseconds.
///
/// A clock set before 1970 yields 0 instead of panicking: these timestamps order records and label
/// backups, and a wrong-but-valid value is far better than refusing to start.
pub fn now_millis() -> i64 {
    millis_since_epoch(SystemTime::now())
}

fn millis_since_epoch(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(elapsed) => i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX),
        Err(_) => 0,
    }
}

/// How far this computer's clock is ahead of UTC at `at` (Unix milliseconds), in seconds: behind
/// is negative. By the zone the computer is in now, asked anew each time, so one it moved to while
/// Ghost runs counts at once, and by that zone's own rules for the year. A system that does not
/// say reads as UTC.
pub fn utc_offset(at: i64) -> i64 {
    system_offset(at.div_euclid(1000)).unwrap_or(0)
}

#[cfg(windows)]
#[allow(unsafe_code)] // Read-only questions about the clock; the contract is stated at each call.
fn system_offset(at: i64) -> Option<i64> {
    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::System::Time::{
        FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTimeEx,
    };
    /// Seconds from 1601, where a FILETIME starts, to 1970.
    const EPOCH: i64 = 11_644_473_600;
    /// A FILETIME counts tenths of a microsecond.
    const TICKS: i64 = 10_000_000;
    let ticks = u64::try_from(at.checked_add(EPOCH)?.checked_mul(TICKS)?).ok()?;
    let utc = FILETIME {
        dwLowDateTime: (ticks & 0xffff_ffff) as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut parts = SYSTEMTIME::default();
    let mut local_parts = SYSTEMTIME::default();
    let mut local = FILETIME::default();
    // SAFETY: each call reads one value of this function and writes another, and they outlive it.
    // No zone given is the zone the computer is in.
    let read = unsafe {
        FileTimeToSystemTime(&utc, &mut parts) != 0
            && SystemTimeToTzSpecificLocalTimeEx(std::ptr::null(), &parts, &mut local_parts) != 0
            && SystemTimeToFileTime(&local_parts, &mut local) != 0
    };
    let local = (u64::from(local.dwHighDateTime) << 32) | u64::from(local.dwLowDateTime);
    read.then(|| i64::try_from(local).ok())
        .flatten()
        .map(|local| local.div_euclid(TICKS) - EPOCH - at)
}

#[cfg(unix)]
#[allow(unsafe_code)] // Read-only questions about the clock; the contract is stated at each call.
// Both time_t and tm_gmtoff can be narrower than i64 on 32-bit systems.
#[allow(clippy::useless_conversion)]
fn system_offset(at: i64) -> Option<i64> {
    let at = TryFrom::try_from(at).ok()?;
    // SAFETY: a tm is plain numbers and a pointer that may be null.
    let mut parts: libc::tm = unsafe { std::mem::zeroed() };
    parts.tm_year = 100;
    parts.tm_mday = 1;
    // SAFETY: mktime reads and writes only the tm it is given. It is asked for what POSIX has it do
    // first: read the zone again, which localtime_r need not. Nothing in Ghost changes the
    // environment while it runs.
    unsafe { libc::mktime(&mut parts) };
    // SAFETY: localtime_r is the reentrant form: it writes only the tm it is given.
    let read = unsafe { libc::localtime_r(&at, &mut parts) };
    (!read.is_null()).then(|| i64::from(parts.tm_gmtoff))
}

#[cfg(not(any(windows, unix)))]
fn system_offset(_at: i64) -> Option<i64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// SQLite asks the C library, another way to the same zone.
    #[test]
    fn the_offset_is_the_one_of_the_computers_zone() {
        let sql = rusqlite::Connection::open_in_memory().expect("open");
        // Both halves of the year, for a zone with summer time.
        for at in [
            1_768_478_400_000,
            1_784_116_800_000,
            1_800_014_400_000,
            now_millis(),
        ] {
            let other: i64 = sql
                .query_row(
                    "SELECT strftime('%s', ?1, 'unixepoch', 'localtime') - ?1",
                    [at / 1000],
                    |row| row.get(0),
                )
                .expect("offset");
            assert_eq!(utc_offset(at), other, "{at}");
            assert!((-12 * 3600..=14 * 3600).contains(&utc_offset(at)));
        }
    }

    #[test]
    fn now_is_a_plausible_unix_millis_value() {
        let now = now_millis();
        // 2024-01-01 and 2200-01-01.
        assert!(now > 1_704_067_200_000, "{now}");
        assert!(now < 7_258_118_400_000, "{now}");
    }

    #[test]
    fn a_clock_before_the_epoch_yields_zero() {
        if let Some(before) = UNIX_EPOCH.checked_sub(Duration::from_secs(86_400)) {
            assert_eq!(millis_since_epoch(before), 0);
        }
        assert_eq!(millis_since_epoch(UNIX_EPOCH), 0);
        assert_eq!(
            millis_since_epoch(UNIX_EPOCH + Duration::from_millis(1500)),
            1500
        );
    }

    #[test]
    fn times_beyond_i64_millis_saturate() {
        // Representable on unix (i64 seconds), not on Windows (FILETIME); skip where it isn't.
        if let Some(far) = UNIX_EPOCH.checked_add(Duration::from_secs(u64::MAX / 4)) {
            assert_eq!(millis_since_epoch(far), i64::MAX);
        }
    }
}
