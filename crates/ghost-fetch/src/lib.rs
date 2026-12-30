//! Fetching a pinned file: the two steps every tool Ghost downloads after installation goes
//! through, in one place.
//!
//! - [`download`] takes one file over HTTPS from hosts the caller names, never writes past the
//!   pinned size, and gives the file its name only when its size and digest are the pinned ones.
//! - [`unzip`] unpacks a checked archive into an empty folder so that no entry lands outside it:
//!   not by its own path, and not through a link. [`untar_gz`] and [`untar_bz2`] do the same
//!   for a `.tar.gz` and a `.tar.bz2`.
//!
//! - [`download_entry`] takes one pinned file out of a published zip archive without the archive,
//!   and [`zip_folder`] packs a folder.
//!
//! - [`Web`] is for the one case where the build does not know the address: an agent from the
//!   public list, which names its own host and checksum. Public HTTPS only, checked the same way.
//!
//! None of them decides what may be fetched or who may ask. That is the caller's: the pin is a
//! constant of the build, or a checksum the person was shown the source of, and the person
//! starts the fetch.

mod bunzip;
mod download;
mod entry;
mod open;
mod untar;
mod unzip;

pub use download::{Checked, Digest, DownloadError, Pin, Progress, client, download};
pub use entry::{EntryPin, ZipError, download_entry, unpack_entry, zip_folder};
pub use open::{Sum, Web, is_public};
pub use untar::{untar_bz2, untar_gz};
pub use unzip::{UnzipError, unzip};
