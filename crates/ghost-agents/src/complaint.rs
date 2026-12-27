//! What a program that failed says of it.

/// The line of its error output that says what went wrong. Programs in JavaScript, Python and Rust
/// print where an error came from before its own words (`file:///…/codex.js:107`, `Traceback (most
/// recent call last):`, `thread 'main' panicked at src/main.rs:4:5:`), so the error's own line is
/// looked for first. Other programs say it at once.
pub(crate) fn complaint(stderr: &str) -> Option<&str> {
    let told = counting(stderr);
    let lines = || told.iter().copied();
    traced(&told)
        .or_else(|| panicked(lines()))
        .or_else(|| lines().find(|line| names_an_error(line.trim())))
        .or_else(|| lines().next())
        // Where it ignored whatever went wrong, the last of that is all there is to tell.
        .or_else(|| written(stderr).last())
        .map(str::trim)
}

/// The lines that say something.
fn written(stderr: &str) -> impl Iterator<Item = &str> {
    stderr.lines().filter(|line| !line.trim().is_empty())
}

/// They without what went wrong while a Python program was cleared away. That ended nothing, and
/// Python says so: "Exception ignored in: <function …>", mostly with a trace, then the error.
fn counting(stderr: &str) -> Vec<&str> {
    let mut lines = written(stderr).peekable();
    let mut counting = Vec::new();
    while let Some(line) = lines.next() {
        if line.starts_with("Exception ignored ") {
            let traced = |line: &&str| line.starts_with(' ') || line.starts_with(TRACE);
            while lines.next_if(traced).is_some() {}
            lines.next();
        } else {
            counting.push(line);
        }
    }
    counting
}

const TRACE: &str = "Traceback (most recent call last):";

/// What ended a Python program. The errors that led to it come first, each with a trace of its own,
/// whose lines stand in; the error under it does not, whatever it is called.
fn traced<'a>(lines: &[&'a str]) -> Option<&'a str> {
    let error = |line: &&str| !line.starts_with(char::is_whitespace);
    let traces = lines.split(|line| line.contains(TRACE)).skip(1);
    traces
        .filter_map(|trace| trace.iter().copied().find(error))
        .last()
}

/// A Rust program's words, under the line that says where it gave up.
fn panicked<'a>(mut lines: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    lines.find(|line| line.contains(" panicked at ") && line.trim_end().ends_with(':'))?;
    lines.next()
}

/// `Error: …`, `TypeError [ERR_INVALID_URL]: …`, `json.decoder.JSONDecodeError: …`, and `error: …`,
/// which is how Bun calls it.
fn names_an_error(line: &str) -> bool {
    let Some((name, _)) = line.split_once(": ") else {
        return false;
    };
    let name = name.split_once(" [").map_or(name, |(name, _)| name);
    name.eq_ignore_ascii_case("error")
        || (name.ends_with("Error") || name.ends_with("Exception"))
            && (name.chars())
                .all(|letter| letter.is_ascii_alphanumeric() || matches!(letter, '.' | '_'))
}

#[cfg(test)]
mod tests {
    use super::complaint;

    #[test]
    fn a_thrown_error_is_told_in_its_own_words() {
        // Codex's launcher when npm left its program out (0.180.0 on a Mac, 26 December 2026).
        let node = "file:///opt/lib/node_modules/@openai/codex/bin/codex.js:107\n  throw new Error(\n        ^\n\nError: Missing optional dependency @openai/codex-darwin-x64. Reinstall Codex: npm install -g @openai/codex@latest\n    at findCodexExecutable (file:///opt/lib/node_modules/@openai/codex/bin/codex.js:107:9)\n\nNode.js v24.15.0\n";
        let python = "Traceback (most recent call last):\n  File \"/opt/hermes/bin/hermes\", line 3, in <module>\n    raise ImportError(\"No module: x\")\nImportError: No module named 'hermes_cli'\n";
        for (stderr, said) in [
            (
                node,
                "Error: Missing optional dependency @openai/codex-darwin-x64. Reinstall Codex: npm install -g @openai/codex@latest",
            ),
            (python, "ImportError: No module named 'hermes_cli'"),
            (
                "node:internal/url:1\n  throw e;\nTypeError [ERR_INVALID_URL]: Invalid URL\n",
                "TypeError [ERR_INVALID_URL]: Invalid URL",
            ),
            (
                "Traceback (most recent call last):\njson.decoder.JSONDecodeError: Expecting value\n",
                "json.decoder.JSONDecodeError: Expecting value",
            ),
            (
                "Traceback\nmy_tool.StartException: no home\n",
                "my_tool.StartException: no home",
            ),
            // Bun shows the lines around it, and writes it small.
            (
                "11 | const addon = join(home, \"addon.node\");\n12 | if (!existsSync(addon))\n13 |   throw new Error(\"No addon\");\n              ^\nerror: No addon at /opt/omp/addon.node\n      at load (/opt/omp/cli.js:13:9)\n\nBun v1.3.4 (Linux x64)\n",
                "error: No addon at /opt/omp/addon.node",
            ),
            (
                "thread 'main' (812) panicked at core/src/config.rs:88:14:\nno home folder\nnote: run with `RUST_BACKTRACE=1`\n",
                "no home folder",
            ),
        ] {
            assert_eq!(complaint(stderr), Some(said));
        }
    }

    #[test]
    fn the_error_that_ended_a_python_program_is_the_one_that_is_told() {
        let frame = "  File \"/opt/hermes/run.py\", line 3, in start\n    raise it\n";
        let traced = |error: &str| format!("Traceback (most recent call last):\n{frame}{error}\n");
        let because = "\nDuring handling of the above exception, another exception occurred:\n\n";
        for (stderr, said) in [
            (
                [
                    &*traced("KeyError: 'port'"),
                    because,
                    &traced("RuntimeError: no port is set"),
                ]
                .concat(),
                "RuntimeError: no port is set",
            ),
            // Not every one is called an error, and one may have nothing to say.
            (
                traced("subprocess.TimeoutExpired: Command 'git' timed out after 5 seconds"),
                "subprocess.TimeoutExpired: Command 'git' timed out after 5 seconds",
            ),
            (traced("AssertionError"), "AssertionError"),
            (
                format!("starting\n{}bye\n", traced("KeyboardInterrupt")),
                "KeyboardInterrupt",
            ),
            // A trace that was cut off is no reason to say nothing.
            (
                format!("starting\nTraceback (most recent call last):\n{frame}"),
                "starting",
            ),
            (
                format!(
                    "{}{because}Traceback (most recent call last):\n{frame}",
                    traced("subprocess.TimeoutExpired: Command 'git' timed out")
                ),
                "subprocess.TimeoutExpired: Command 'git' timed out",
            ),
            // What it ignored as it went ended nothing.
            (
                format!(
                    "{}Exception ignored in: <function Connection.__del__ at 0x7f0c>\n{}",
                    traced("RuntimeError: no port is set"),
                    traced("AttributeError: 'NoneType' object has no attribute 'close'")
                ),
                "RuntimeError: no port is set",
            ),
            (
                format!(
                    "no home folder\nException ignored in: <module 'threading'>\n{}",
                    traced("SystemExit")
                ),
                "no home folder",
            ),
            // Nor does the name of such an error say what went wrong, with a trace or without.
            (
                format!(
                    "no home folder\nException ignored in: <function Pipe.__del__ at 0x7f0c>\n{}",
                    traced("ValueError: I/O operation on closed pipe")
                ),
                "no home folder",
            ),
            (
                "bad flag\nException ignored in: <stdout>\nBrokenPipeError: [Errno 32] Broken pipe\n"
                    .into(),
                "bad flag",
            ),
            (
                format!(
                    "Exception ignored in: <module 'threading'>\n{}ValueError: no port is set\n",
                    traced("SystemExit")
                ),
                "ValueError: no port is set",
            ),
            // It is told where there is nothing else.
            (
                "Exception ignored in: <stdout>\nOSError: [Errno 28] No space left on device\n"
                    .into(),
                "OSError: [Errno 28] No space left on device",
            ),
        ] {
            assert_eq!(complaint(&stderr), Some(said), "{stderr}");
        }
    }

    #[test]
    fn a_program_that_warns_first_is_quoted_from_its_error() {
        for (stderr, said) in [
            (
                "warning: the file is old\nerror: no such file\n",
                "error: no such file",
            ),
            ("starting\nERROR: no key\n", "ERROR: no key"),
            (
                "nothing panicked at all\nreally\n",
                "nothing panicked at all",
            ),
        ] {
            assert_eq!(complaint(stderr), Some(said));
        }
    }

    #[test]
    fn a_program_that_says_it_at_once_is_quoted_from_its_first_line() {
        for (stderr, said) in [
            ("\n  something broke\nand more\n", Some("something broke")),
            (
                "error: unknown option '--x'\nSome Error: not this\n",
                Some("error: unknown option '--x'"),
            ),
            ("no Error here\nError:\n", Some("no Error here")),
            (
                "nothing works\nThis is an Error: not a name\n",
                Some("nothing works"),
            ),
            (" \n\n", None),
            ("", None),
        ] {
            assert_eq!(complaint(stderr), said);
        }
    }
}
