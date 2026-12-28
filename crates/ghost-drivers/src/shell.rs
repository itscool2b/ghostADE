//! How a command reads on one line: by the script a shell was given, where it is nothing else.

/// A command's first line, with an ellipsis when more lines follow (a script, a heredoc).
pub(crate) fn first_line(command: &str) -> String {
    let mut lines = command
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let first = lines.next().unwrap_or_default();
    if lines.next().is_some() {
        format!("{first} …")
    } else {
        first.to_owned()
    }
}

/// The script of a command that does nothing but hand it to a shell: the `cargo test` of
/// `/bin/zsh -lc 'cargo test'`, of PowerShell's `-Command` or of cmd's `/c`. Codex runs every
/// command so, and on Windows the path of the shell alone is as long as a line. `None` for a
/// command that says anything else, which reads as it stands.
pub(crate) fn script(command: &str) -> Option<String> {
    let words = words(command)?;
    let [shell, switches @ .., switch, script] = &words[..] else {
        return None;
    };
    if script.trim().is_empty() || !switches.iter().all(|word| word.starts_with('-')) {
        return None;
    }
    let name = shell.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let handed = match name.strip_suffix(".exe").unwrap_or(&name) {
        "bash" | "dash" | "fish" | "ksh" | "sh" | "zsh" => matches!(&switch[..], "-c" | "-lc"),
        "powershell" | "pwsh" => ["-command", "-c"]
            .iter()
            .any(|one| switch.eq_ignore_ascii_case(one)),
        "cmd" => switch.eq_ignore_ascii_case("/c"),
        _ => false,
    };
    handed.then(|| script.clone())
}

/// A command line's words, as a POSIX shell splits it and as Codex joins them. `None` where a quote
/// stays open or a comment begins: that is no joined command.
fn words(line: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut letters = line.chars();
    while let Some(letter) = letters.next() {
        match letter {
            ' ' | '\t' | '\n' => words.extend(word.take()),
            '#' if word.is_none() => return None,
            '\'' => {
                let held = word.get_or_insert_default();
                loop {
                    match letters.next()? {
                        '\'' => break,
                        inside => held.push(inside),
                    }
                }
            }
            '"' => {
                let held = word.get_or_insert_default();
                loop {
                    match letters.next()? {
                        '"' => break,
                        '\\' => match letters.next()? {
                            '\n' => {}
                            escaped @ ('$' | '`' | '"' | '\\') => held.push(escaped),
                            other => held.extend(['\\', other]),
                        },
                        inside => held.push(inside),
                    }
                }
            }
            '\\' => match letters.next()? {
                '\n' => {}
                escaped => word.get_or_insert_default().push(escaped),
            },
            plain => word.get_or_insert_default().push(plain),
        }
    }
    words.extend(word);
    Some(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_reads_as_the_script_its_shell_was_given() {
        for (command, reads) in [
            // As Codex writes them: on Windows, on a Mac and on Linux.
            (
                r#""C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'echo hello > made.txt'"#,
                "echo hello > made.txt",
            ),
            (
                r#""C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "Get-Content \"it's.txt\"""#,
                r#"Get-Content "it's.txt""#,
            ),
            ("/bin/zsh -lc 'cargo test'", "cargo test"),
            ("bash -lc ls", "ls"),
            ("cmd.exe /c 'dir C:\\work'", "dir C:\\work"),
            (r#"sh -c "grep '\\$x' a\b""#, r"grep '\$x' a\b"),
            // What a shell is given beside its script stays in sight, and so does all else.
            ("bash -lc 'echo $1' name", "bash -lc 'echo $1' name"),
            (
                "powershell.exe -ExecutionPolicy Bypass -Command ls",
                "powershell.exe -ExecutionPolicy Bypass -Command ls",
            ),
            ("bash build.sh", "bash build.sh"),
            ("ssh db1 -c 'rm -rf build'", "ssh db1 -c 'rm -rf build'"),
            ("psql -c 'DROP TABLE users'", "psql -c 'DROP TABLE users'"),
            ("bash -lc ''", "bash -lc ''"),
            ("bash -lc 'open", "bash -lc 'open"),
            ("bash -lc #x", "bash -lc #x"),
            ("echo test", "echo test"),
            ("", ""),
        ] {
            let read = script(command).unwrap_or_else(|| command.into());
            assert_eq!(read, reads, "{command}");
        }
    }

    #[test]
    fn a_longer_command_reads_as_its_first_line() {
        assert_eq!(first_line("\n  cat a.txt \n"), "cat a.txt");
        assert_eq!(first_line("cat <<EOF\none\nEOF"), "cat <<EOF …");
        assert_eq!(first_line(" "), "");
    }
}
