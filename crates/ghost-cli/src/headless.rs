//! The CLI uses the same runtime, owner lock and shutdown as the headless host.

use std::path::{Path, PathBuf};

use ghost_core::paths::DataRoot;
pub use ghost_host::headless::*;

use crate::CliError;

/// The data root a run without `--data-dir` registers in and installs adapters into: the one the
/// app uses.
pub fn real_data_root() -> Result<PathBuf, CliError> {
    Ok(DataRoot::resolve()?.root().to_path_buf())
}

/// A path as given, made absolute against the current folder.
pub fn absolute(path: &Path) -> Result<PathBuf, CliError> {
    std::path::absolute(path)
        .map_err(|error| CliError::io(format!("resolve {}", path.display()), error))
}
