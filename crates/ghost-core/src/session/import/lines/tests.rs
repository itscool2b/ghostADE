//! Files read a line at a time, whole and damaged.
use std::io::Write;

use super::super::made_up::{Home, MINUTE, MORNING, Talk, pack};
use super::*;

const ID: &str = "019f2f0e-3f4b-7a60-8d0e-2b7f9a51c3d4";

fn thread(home: &Home, said: &[&str]) -> std::path::PathBuf {
    home.codex(&Talk {
        id: ID,
        cwd: &home.path().join("app"),
        at: MORNING,
        said,
    })
}

fn prompts(read: &Imported) -> Vec<&str> {
    read.turns.iter().map(|turn| turn.prompt.as_str()).collect()
}

fn read(path: &Path) -> Imported {
    whole(Vendor::Codex, path, &|| false)
        .expect("read")
        .expect("not stopped")
}

#[test]
fn a_packed_session_reads_as_it_did_before() {
    let home = Home::new();
    let path = thread(&home, &["one", "a", "two", "b"]);
    let plain = read(&path);
    assert_eq!(prompts(&plain), ["one", "two"]);
    assert_eq!((plain.skipped, plain.truncated), (0, false));
    assert_eq!(read(&pack(&path)), plain);
}

#[test]
fn a_line_too_long_to_hold_is_passed_over() {
    let home = Home::new();
    let path = thread(&home, &["one", "a"]);
    let mut text = std::fs::read(&path).expect("read");
    // Packed it is small, and it is read as the 70 MiB it holds.
    text.extend_from_slice(b"{\"type\":\"response_item\",\"payload\":\"");
    text.resize(text.len() + (70 << 20), b'x');
    text.extend_from_slice(b"\"}\n");
    let more = thread(&home, &["two", "b"]);
    text.extend_from_slice(&std::fs::read(&more).expect("read"));
    std::fs::write(&path, text).expect("write");
    let read = read(&pack(&path));
    assert_eq!(prompts(&read), ["one", "two"]);
    assert_eq!((read.skipped, read.truncated), (1, false));
}

#[test]
fn what_a_file_gives_before_it_breaks_off_is_kept() {
    let home = Home::new();
    let path = thread(&home, &["one", "a", "two", "b"]);
    let mut file = std::fs::OpenOptions::new().append(true).open(&path);
    let file = file.as_mut().expect("open");
    for n in 0..200_000 {
        writeln!(file, "{{\"type\":\"event_msg\",\"payload\":{n}}}").expect("write");
    }
    let packed = pack(&path);
    let bytes = std::fs::read(&packed).expect("read");
    std::fs::write(&packed, &bytes[..bytes.len() - 100]).expect("write");
    let read = read(&packed);
    assert_eq!(prompts(&read), ["one", "two"]);
    assert!(read.truncated);
    // Of one that breaks off at once there is nothing to keep.
    std::fs::write(&packed, &bytes[..2]).expect("write");
    assert!(whole(Vendor::Codex, &packed, &|| false).is_err());
}

#[test]
fn a_reading_can_be_stopped() {
    let home = Home::new();
    let path = thread(&home, &["one", "a"]);
    assert_eq!(whole(Vendor::Codex, &path, &|| true).expect("read"), None);
}

#[test]
fn only_what_was_said_since_a_time_is_read() {
    let home = Home::new();
    let path = pack(&thread(&home, &["one", "a", "two", "b", "three", "c"]));
    let read = since(Vendor::Codex, &path, MORNING + 2 * MINUTE);
    assert_eq!(prompts(&read), ["two", "three"]);
    assert!(since(Vendor::Codex, &path.join("gone"), 0).turns.is_empty());
}

#[test]
fn a_files_end_begins_with_a_whole_line() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("a");
    std::fs::write(&path, "one\ntwo\nthree\n").expect("write");
    assert_eq!(tail(&path, 100).expect("read"), ["one", "two", "three"]);
    assert_eq!(tail(&path, 8).expect("read"), ["three"]);
    // Half a line is no line.
    assert_eq!(tail(&path, 3).expect("read"), [""; 0]);
}
