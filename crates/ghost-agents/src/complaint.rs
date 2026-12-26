//! What a program that failed says of it.

/// The line of its error output that says what went wrong. Node and Python print where a thrown
/// error came from before its own words (`file:///…/codex.js:107`, `Traceback (most recent call
/// last):`), so the error's own line is looked for first. Other programs say it at once.
pub(crate) fn complaint(stderr: &str) -> Option<&str> {
    let lines = || {
        stderr
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
    };
    lines()
        .find(|line| names_an_error(line))
        .or_else(|| lines().next())
}

/// `Error: …`, `TypeError [ERR_INVALID_URL]: …`, `json.decoder.JSONDecodeError: …`.
fn names_an_error(line: &str) -> bool {
    let Some((name, _)) = line.split_once(": ") else {
        return false;
    };
    let name = name.split_once(" [").map_or(name, |(name, _)| name);
    (name.ends_with("Error") || name.ends_with("Exception"))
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
            (" \n\n", None),
            ("", None),
        ] {
            assert_eq!(complaint(stderr), said);
        }
    }
}
