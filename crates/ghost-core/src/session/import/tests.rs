//! Looking for older chats and reading them, on sessions written here by hand in the agents' own
//! formats.
use std::time::Instant;

use super::*;

/// This computer's own sessions, read and never changed: counts and times, not a name or a word.
/// `cargo test -p ghost-core --lib session::import -- --ignored --nocapture this_computers`
#[test]
#[ignore = "reads the sessions of whoever runs it"]
fn this_computers_own_sessions_in_numbers() {
    let env = ghost_process::ResolvedEnv {
        vars: ghost_process::process_env(),
        source: ghost_process::EnvSource::Fallback {
            reason: "test".into(),
        },
        warnings: Vec::new(),
        resolved_at_ms: 0,
    };
    let homes = homes::own(&env);
    let started = Instant::now();
    let mut files = 0;
    let listed = list::list(&homes, &|_, _| false, &mut |seen, _| {
        files = seen;
        true
    })
    .expect("not stopped");
    println!(
        "looked at {files} sessions in {:?}: {} chats, {} left out as Ghost's, {} unreadable",
        started.elapsed(),
        listed.found.len(),
        listed.known,
        listed.unreadable
    );
    let class = |cwd: &str| {
        let text = cwd.replace('\\', "/").to_lowercase();
        let here = if std::path::Path::new(cwd).is_dir() {
            "here"
        } else {
            "gone"
        };
        let kind = if text.contains("/profiles/") && text.contains("/worktrees/") {
            "Ghost's worktree"
        } else if text.contains("/.claude/worktrees/") {
            "Claude's worktree"
        } else if text.contains("/.codex/worktrees/") {
            "Codex's worktree"
        } else if text.contains("/temp/") {
            "temporary"
        } else {
            "folder"
        };
        format!("{kind}, {here}")
    };
    let mut kinds =
        std::collections::BTreeMap::<String, (u32, std::collections::BTreeSet<&str>)>::new();
    for found in &listed.found {
        for key in [
            format!("agent {}", found.agent),
            format!("folders: {}", class(&found.cwd)),
        ] {
            let entry = kinds.entry(key).or_default();
            entry.0 += 1;
            entry.1.insert(&found.cwd);
        }
        if found.title.is_some() {
            kinds.entry("named by the agent".into()).or_default().0 += 1;
        }
    }
    for (kind, (chats, folders)) in kinds {
        println!("{chats:>5} chats in {:>3} folders  {kind}", folders.len());
    }
    let started = Instant::now();
    let (mut bytes, mut turns, mut words, mut skipped, mut failed, mut cut) = (0, 0, 0, 0, 0, 0);
    let (mut most_turns, mut most_words, mut slowest) = (0, 0, std::time::Duration::ZERO);
    for found in &listed.found {
        let list::Source::File { vendor, path } = &found.source else {
            continue;
        };
        let one = Instant::now();
        bytes += std::fs::metadata(path).map_or(0, |meta| meta.len());
        match lines::whole(*vendor, path, &|| false) {
            Ok(Some(read)) => {
                let said: usize = read
                    .turns
                    .iter()
                    .map(|turn| turn.prompt.len() + turn.answer.len())
                    .sum();
                turns += read.turns.len();
                words += said;
                skipped += read.skipped;
                cut += usize::from(read.truncated);
                most_turns = most_turns.max(read.turns.len());
                most_words = most_words.max(said);
            }
            _ => failed += 1,
        }
        slowest = slowest.max(one.elapsed());
    }
    println!(
        "read whole in {:?} ({} MiB of files, the slowest took {slowest:?}): {turns} turns with {} KiB of words, {skipped} lines unread, {failed} files failed, {cut} cut; the longest has {most_turns} turns, the wordiest {} KiB",
        started.elapsed(),
        bytes >> 20,
        words >> 10,
        most_words >> 10,
    );
}
