//! Updates for an installed Linux server. Never execute a downloaded installer.
//! Keep the running process intact and replace just the binary for its next start.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use flate2::read::GzDecoder;
use ghost_serve::{Result, SITE, VERSION};
use minisign_verify::{PublicKey, Signature};
use reqwest::{Client, redirect::Policy};
use rustix::process::geteuid;
use semver::Version;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::Path,
    time::Duration,
};
use tempfile::{NamedTempFile, TempPath};

const RELEASES: &str = "https://github.com/itscool2b/ghostADE/releases/download";
const INVALID: &str = "The server release list is missing or invalid.";
const NETWORK: &str = "Ghost could not download the server update. Try again later.";
const BAD: &str = "The update did not match the published server release.";
const UNTRUSTED: &str = "The update's signature or signed version is invalid.";
const DISK: &str = "Could not save the server update. Check free space and permissions.";
const INSTALL: &str = "Only a server installed with the Ghost installer can update itself.";
const MAX_BYTES: u64 = 512 * 1024 * 1024;

struct Release<'a> {
    file: &'a str,
    checksum: &'a str,
    version: Version,
}

fn release<'a>(text: &'a str, arch: &str) -> Result<Release<'a>> {
    let suffix = format!("_linux_{arch}.tar.gz");
    let mut lines = text.lines().filter(|line| line.ends_with(&suffix));
    let (checksum, file) = lines
        .next()
        .and_then(|s| s.split_once("  "))
        .ok_or(INVALID)?;
    let number = file
        .strip_prefix("ghost-serve_")
        .and_then(|s| s.strip_suffix(&suffix))
        .ok_or(INVALID)?;
    let version = Version::parse(number).map_err(|_| INVALID)?;
    if lines.next().is_some()
        || checksum.len() != 64
        || !checksum.bytes().all(|b| b.is_ascii_hexdigit())
        || !version.pre.is_empty()
        || !version.build.is_empty()
    {
        return Err(INVALID);
    }
    Ok(Release {
        file,
        checksum,
        version,
    })
}

fn verify(bytes: &mut File, wanted: &Release<'_>, key: &str, sig: &str) -> Result<()> {
    let decoded = |field: &str| {
        let raw = STANDARD.decode(field.trim()).map_err(|_| UNTRUSTED)?;
        String::from_utf8(raw).map_err(|_| UNTRUSTED)
    };
    let key = PublicKey::decode(&decoded(key)?).map_err(|_| UNTRUSTED)?;
    let sig = Signature::decode(&decoded(sig)?).map_err(|_| UNTRUSTED)?;
    let mut verifier = key.verify_stream(&sig).map_err(|_| UNTRUSTED)?;
    let mut hash = Sha256::new();
    let mut buf = [0; 32 * 1024];
    loop {
        let n = bytes.read(&mut buf).map_err(|_| DISK)?;
        if n == 0 {
            break;
        }
        verifier.update(&buf[..n]);
        hash.update(&buf[..n]);
    }
    verifier.finalize().map_err(|_| UNTRUSTED)?;
    let mut versions = sig
        .trusted_comment()
        .split('\t')
        .filter_map(|s| s.strip_prefix("version:"));
    if versions.next().map(|v| v.strip_prefix('v').unwrap_or(v))
        != Some(&wanted.version.to_string())
        || versions.next().is_some()
    {
        return Err(UNTRUSTED);
    }
    if format!("{:x}", hash.finalize()) != wanted.checksum {
        return Err(BAD);
    }
    Ok(())
}

fn unpack(bytes: File, folder: &Path) -> Result<TempPath> {
    let mut archive = tar::Archive::new(GzDecoder::new(bytes).take(MAX_BYTES + 1024 * 1024));
    let mut entries = archive.entries().map_err(|_| BAD)?;
    let mut item = entries.next().ok_or(BAD)?.map_err(|_| BAD)?;
    if !item.header().entry_type().is_file()
        || item.path_bytes().as_ref() != b"ghost"
        || !(1..=MAX_BYTES).contains(&item.size())
    {
        return Err(BAD);
    }
    let mut staged = NamedTempFile::new_in(folder).map_err(|_| DISK)?;
    if std::io::copy(&mut item, staged.as_file_mut()).map_err(|_| DISK)? != item.size()
        || entries.next().is_some()
    {
        return Err(BAD);
    }
    staged
        .as_file()
        .set_permissions(fs::Permissions::from_mode(0o700))
        .map_err(|_| DISK)?;
    staged.as_file().sync_all().map_err(|_| DISK)?;
    Ok(staged.into_temp_path())
}

fn client() -> Result<Client> {
    Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(180))
        .redirect(Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() < 3
                && url.port_or_known_default() == Some(443)
                && matches!(
                    url.host_str(),
                    Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
                )
                && attempt
                    .previous()
                    .first()
                    .is_some_and(|source| source.host_str() == Some("github.com"))
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)
}

async fn get(client: &Client, url: &str) -> Result<reqwest::Response> {
    let response = client.get(url).send().await.map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    Ok(response)
}

async fn text(client: &Client, url: &str, limit: usize) -> Result<String> {
    let mut response = get(client, url).await?;
    let mut bytes = Vec::new();
    while let Some(block) = response.chunk().await.map_err(|_| NETWORK)? {
        if block.len() > limit - bytes.len() {
            return Err(BAD);
        }
        bytes.extend_from_slice(&block);
    }
    String::from_utf8(bytes).map_err(|_| BAD)
}

fn installed(target: &Path, running: &fs::Metadata) -> bool {
    target.symlink_metadata().is_ok_and(|m| {
        m.is_file()
            && m.uid() == geteuid().as_raw()
            && m.dev() == running.dev()
            && m.ino() == running.ino()
            && m.mode() & 0o022 == 0
    })
}

pub async fn install(home: &Path) -> Result<Option<Version>> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err(INSTALL),
    };
    let key = option_env!("GHOST_UPDATER_PUBLIC_KEY")
        .filter(|s| !s.is_empty())
        .ok_or(INSTALL)?;
    let folder = home.join(".local/lib/ghost-serve");
    let target = folder.join("ghost");
    let running = fs::metadata("/proc/self/exe").map_err(|_| INSTALL)?;
    if geteuid().is_root()
        || !installed(&target, &running)
        || !folder
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && m.uid() == geteuid().as_raw() && m.mode() & 0o022 == 0)
    {
        return Err(INSTALL);
    }
    let held = File::open(&target).map_err(|_| INSTALL)?;
    held.try_lock().map_err(|_| "Another update is running.")?;
    let client = client()?;
    let list = text(&client, &format!("{SITE}/server-release.txt"), 4096).await?;
    let next = release(&list, arch)?;
    if next.version <= Version::parse(VERSION.trim()).map_err(|_| INSTALL)? {
        return Ok(None);
    }
    let source = format!("{RELEASES}/v{}", next.version);
    let sums = text(&client, &format!("{source}/SHA256SUMS"), 65536).await?;
    let row = format!("{}  {}", next.checksum, next.file);
    if sums.lines().filter(|s| *s == row).count() != 1 {
        return Err(BAD);
    }
    let url = format!("{source}/{}", next.file);
    let signature = text(&client, &format!("{url}.sig"), 16384).await?;
    let mut response = get(&client, &url).await?;
    let mut package = NamedTempFile::new_in(&folder).map_err(|_| DISK)?;
    let mut left = MAX_BYTES;
    while let Some(block) = response.chunk().await.map_err(|_| NETWORK)? {
        left = left.checked_sub(block.len() as u64).ok_or(BAD)?;
        package.write_all(&block).map_err(|_| DISK)?;
    }
    // Reopen the same inode for verification and extraction, without trusting any archive paths.
    let version = next.version.clone();
    let staged = tokio::task::spawn_blocking(move || {
        let next = release(&list, arch)?;
        verify(
            &mut package.reopen().map_err(|_| DISK)?,
            &next,
            key,
            &signature,
        )?;
        unpack(package.reopen().map_err(|_| DISK)?, &folder)
    })
    .await
    .map_err(|_| DISK)??;
    replace(staged, &target, &running, &version).await?;
    Ok(Some(version))
}

async fn replace(
    staged: TempPath,
    target: &Path,
    running: &fs::Metadata,
    version: &Version,
) -> Result<()> {
    let mut check = tokio::process::Command::new(&staged);
    let answer = tokio::time::timeout(
        Duration::from_secs(10),
        check
            .args(["serve", "--version"])
            .env_clear()
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| BAD)?
    .map_err(|_| BAD)?;
    if !answer.status.success() || answer.stdout != format!("Ghost {version}\n").as_bytes() {
        return Err(BAD);
    }
    if !installed(target, running) {
        return Err("The installation changed. Check its version before updating.");
    }
    staged.persist(target).map_err(|_| DISK)?;
    Ok(())
}

pub async fn periodic(home: &Path) {
    tokio::time::sleep(Duration::from_secs(60)).await;
    loop {
        match install(home).await {
            Ok(Some(version)) => {
                eprintln!("Installed Ghost {version}. Restart the server when its work is done.");
                return;
            }
            Err(INSTALL) => {
                eprintln!("{INSTALL}");
                return;
            }
            Err(why) => eprintln!("{why} Ghost will check again tomorrow."),
            Ok(None) => {}
        }
        tokio::time::sleep(Duration::from_secs(86400)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Seek;

    #[test]
    fn only_one_exact_stable_build_for_this_computer() {
        let digest = "b".repeat(64);
        let good = format!("{digest}  ghost-serve_0.32.1_linux_x64.tar.gz");
        let arm = good.replace("_x64", "_arm64");
        let rows = format!("{arm}\n{good}\n");
        let release_x64 = release(&rows, "x64").unwrap();
        assert_eq!(release_x64.version, Version::new(0, 32, 1));
        assert_eq!(release_x64.file, "ghost-serve_0.32.1_linux_x64.tar.gz");
        for wrong in [
            format!("{good}\n{good}"),
            arm,
            good.replace("0.32.1", "0.32.1-rc1"),
            good.replace("0.32.1", "../0.32.1"),
            good.replace("0.32.1", "0.32.1+build"),
            good.replacen('b', "z", 1),
        ] {
            assert!(release(&wrong, "x64").is_err());
        }
    }

    #[test]
    fn checks_the_bytes_and_the_version_with_the_release_tools_test_signature() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../ghost-release/tests/fixtures/signatures.json"
        ))
        .unwrap();
        let plain = fixture["artifact"].as_str().unwrap().as_bytes();
        let key = fixture["public_key"].as_str().unwrap();
        let signature = fixture["signature"].as_str().unwrap();
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(plain).unwrap();
        let hash = format!("{:x}", Sha256::digest(plain));
        let mut row = Release {
            file: "sample",
            checksum: &hash,
            version: Version::new(0, 1, 0),
        };
        file.rewind().unwrap();
        verify(&mut file, &row, key, signature).unwrap();
        row.version = Version::new(0, 1, 1);
        file.rewind().unwrap();
        assert_eq!(verify(&mut file, &row, key, signature), Err(UNTRUSTED));
        row.version = Version::new(0, 1, 0);
        row.checksum = "wrong";
        file.rewind().unwrap();
        assert_eq!(verify(&mut file, &row, key, signature), Err(BAD));
        file.write_all(b"x").unwrap();
        file.rewind().unwrap();
        assert_eq!(verify(&mut file, &row, key, signature), Err(UNTRUSTED));
    }

    fn archive(items: &[(&str, tar::EntryType)]) -> File {
        let out = GzEncoder::new(tempfile::tempfile().unwrap(), Compression::fast());
        let mut archive = tar::Builder::new(out);
        for &(path, kind) in items {
            let mut header = tar::Header::new_gnu();
            header.set_size(4);
            header.set_entry_type(kind);
            header.set_cksum();
            archive
                .append_data(&mut header, path, b"demo" as &[u8])
                .unwrap();
        }
        let mut file = archive.into_inner().unwrap().finish().unwrap();
        file.rewind().unwrap();
        file
    }

    #[test]
    fn only_one_regular_program_can_reach_the_staging_file() {
        use tar::EntryType::{Regular, Symlink};
        let home = tempfile::tempdir().unwrap();
        let binary = ("ghost", Regular);
        let target = home.path().join("ghost");
        fs::write(&target, "unchanged").unwrap();
        for items in [
            &[("elsewhere", Regular)][..],
            &[("ghost", Symlink)],
            &[binary, binary],
            &[],
        ] {
            assert!(unpack(archive(items), home.path()).is_err());
        }
        let path = unpack(archive(&[binary]), home.path()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "demo");
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o700);
        assert_eq!(fs::read_to_string(&target).unwrap(), "unchanged");
    }

    #[tokio::test]
    async fn replacement_needs_the_advertised_program_and_preserves_running_handles() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("ghost");
        fs::write(&target, b"previous").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o700)).unwrap();
        let mut running = File::open(&target).unwrap();
        let identity = running.metadata().unwrap();
        let candidate = || {
            let mut staged = NamedTempFile::new_in(folder.path()).unwrap();
            staged
                .write_all(b"#!/bin/sh\nprintf 'Ghost 0.32.1\\n'\n")
                .unwrap();
            staged
                .as_file()
                .set_permissions(fs::Permissions::from_mode(0o700))
                .unwrap();
            staged.into_temp_path()
        };
        assert_eq!(
            replace(candidate(), &target, &identity, &Version::new(0, 32, 2)).await,
            Err(BAD)
        );
        assert_eq!(fs::read(&target).unwrap(), b"previous");
        replace(candidate(), &target, &identity, &Version::new(0, 32, 1))
            .await
            .unwrap();
        assert!(fs::read(&target).unwrap().starts_with(b"#!/bin/sh"));
        let mut read = Vec::new();
        running.read_to_end(&mut read).unwrap();
        assert_eq!(read, b"previous");
        assert!(
            replace(candidate(), &target, &identity, &Version::new(0, 32, 1))
                .await
                .is_err()
        );
    }

    #[test]
    fn cannot_replace_a_symlink_or_an_unrelated_binary() {
        let home = tempfile::tempdir().unwrap();
        let a = home.path().join("first");
        fs::write(&a, "first").unwrap();
        fs::set_permissions(&a, fs::Permissions::from_mode(0o700)).unwrap();
        let old = fs::metadata(&a).unwrap();
        assert!(installed(&a, &old));
        let b = home.path().join("other");
        std::os::unix::fs::symlink(&a, &b).unwrap();
        assert!(!installed(&b, &old));
        let c = home.path().join("updated");
        fs::write(&c, "second").unwrap();
        fs::rename(&c, &a).unwrap();
        assert!(!installed(&a, &old));
    }
}
