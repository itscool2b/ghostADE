//! What a check's command runs is what the person knows it to run, or it waits for them
//! (docs/checks.md).
//!
//! They added a command, and were told that Ghost runs it on code an agent just wrote. An agent
//! that changes what the command itself does (the text of the script it names, see [`recipe`]) is
//! another matter: it would make the person's standing permission one for something they never saw.
//! So every run compares, right before each check starts, whoever asked for it. A text they do not
//! know stops the run, and the run shows what it was and what it is now. Only the person allows
//! it, in Ghost's own window, by running that very text from there.

use ghost_protocol::checks::{CheckChanged, CheckPart};

use super::recipe::Reader;
use super::runs::Begin;
use super::*;
use crate::chatstore::checks::Recipe;

/// A large repository may be looked through for its build files, and nobody waits for that.
const READ_WAIT: Duration = Duration::from_secs(60);
/// What is shown of one change, and of how many.
const SHOWN_PARTS: usize = 8;
const SHOWN_LINES: usize = 24;
const SHOWN_CHARS: usize = 2_000;

/// What each check's command ran, by the check's id: [`Recipe::sum`].
pub(super) type Sums = HashMap<String, String>;

impl SessionManager {
    /// What each command runs in its folder now. `None` when a folder does not answer.
    pub(super) async fn checks_recipes(
        &self,
        commands: Vec<(PathBuf, String)>,
    ) -> Option<Vec<Recipe>> {
        let read = self.deps().rt.spawn_blocking(move || {
            let mut reader = Reader::default();
            commands
                .iter()
                .map(|(folder, command)| reader.read(folder, command))
                .collect()
        });
        tokio::time::timeout(READ_WAIT, read).await.ok()?.ok()
    }

    /// What a command the person writes down runs in `folder` now. They know it from here on.
    pub(super) async fn checks_read(
        &self,
        project_id: String,
        folder: PathBuf,
        command: String,
    ) -> Option<Recipe> {
        let recipe = self.checks_recipes(vec![(folder, command)]).await?.pop()?;
        let masker = self
            .project_command_env(&project_id)
            .await
            .ok()
            .map(|env| Masker::new(&env))
            .filter(|masker| !masker.is_blind());
        Some(self.checks_hidden_recipe(masker.as_ref(), recipe))
    }

    /// What the checks that run by themselves run in `here` now, for telling later whether a turn
    /// changed it.
    pub(super) async fn checks_sums(&self, here: &Here) -> Sums {
        let (ids, commands): (Vec<String>, Vec<_>) = here
            .checks
            .iter()
            .filter(|check| check.automatic)
            .map(|check| {
                (
                    check.id.clone(),
                    (here.folder.clone(), check.command.clone()),
                )
            })
            .unzip();
        let recipes = self.checks_recipes(commands).await.unwrap_or_default();
        ids.into_iter()
            .zip(recipes.into_iter().map(|recipe| recipe.sum))
            .collect()
    }

    /// Compares what the checks from `from` on run now with what the person knows. The first time
    /// that is all of them, so nothing has run when they are asked; later the one that is next,
    /// which a check before it may have changed. `Err` when the run stops here.
    pub(super) async fn checks_known(
        &self,
        row: &mut RunRow,
        begin: &Begin,
        from: usize,
    ) -> Result<(), CheckStop> {
        let jobs = match from {
            0 => &begin.jobs[..],
            _ => &begin.jobs[from..=from],
        };
        let ids: Vec<String> = jobs.iter().map(|job| job.check.id.clone()).collect();
        let commands = jobs
            .iter()
            .map(|job| (job.folder.clone(), job.check.command.clone()))
            .collect();
        let Some(recipes) = self.checks_recipes(commands).await else {
            row.run.note = Some("Their folder does not answer.".into());
            return Err(CheckStop::Start);
        };
        let known = match self.checks_store(Command::Known(ids)).await {
            Ok(Reply::Known(known)) => known,
            Ok(_) | Err(_) => {
                row.run.note = Some("What they are known to run could not be read.".into());
                return Err(CheckStop::Start);
            }
        };
        let masker = self.checks_masker(&row.run).await;
        let mut asks = false;
        for (at, now) in (from..).zip(recipes) {
            let id = &begin.jobs[at].check.id;
            let known = known.get(id).map_or(&[][..], Vec::as_slice);
            row.sums[at] = Some(now.sum.clone());
            row.run.results[at].changed = None;
            if known.iter().any(|known| known.sum == now.sum) {
                continue;
            }
            let now = self.checks_hidden_recipe(masker.as_ref(), now);
            if begin.allows.get(id) == Some(&now.sum) {
                // The person saw this text, and runs it.
                let allowed = Command::Allow {
                    check_id: id.clone(),
                    command: begin.jobs[at].check.command.clone(),
                    folder_id: begin.jobs[at].check.folder_id.clone(),
                    recipe: now,
                };
                if let Err(error) = self.checks_store(allowed).await {
                    tracing::warn!(%error, "what the person allowed a check to run was not kept");
                }
                continue;
            }
            // As the turn found it, when it found something known; else the text that ran last. What
            // is new only now is the doing of a check before it, and not of the turn.
            let before = begin
                .before
                .get(id)
                .and_then(|sum| known.iter().find(|known| known.sum == *sum));
            let by_turn = before.is_some() && from == 0;
            let was = before
                .or(known.first())
                .map(|was| self.checks_hidden_recipe(masker.as_ref(), was.clone()));
            let (parts, more) = changes(was.as_ref(), &now);
            row.run.results[at].changed = Some(CheckChanged {
                by_turn,
                parts,
                more,
            });
            asks = true;
        }
        if asks {
            Err(CheckStop::Command)
        } else {
            Ok(())
        }
    }

    /// A text of the project as it is kept and shown: with the secrets in it masked, or without
    /// the text when they cannot be read.
    pub(super) fn checks_hidden_recipe(
        &self,
        masker: Option<&Masker>,
        mut recipe: Recipe,
    ) -> Recipe {
        for part in &mut recipe.parts {
            part.text = match masker {
                Some(masker) => self.checks_hidden(masker, &part.text),
                None => {
                    "(it cannot be shown safely: the project's variables cannot be read)".into()
                }
            };
        }
        recipe
    }
}

/// The texts that are others in `now` than in `was`, and how many more there are than are listed.
fn changes(was: Option<&Recipe>, now: &Recipe) -> (Vec<CheckPart>, u32) {
    let before = was.map_or(&[][..], |was| was.parts.as_slice());
    let find = |parts: &[crate::chatstore::checks::RecipePart], what: &str| {
        parts.iter().find(|part| part.what == what).cloned()
    };
    let mut names: Vec<&str> = before
        .iter()
        .chain(&now.parts)
        .map(|part| part.what.as_str())
        .collect();
    names.sort_unstable();
    names.dedup();
    let mut parts = Vec::new();
    for what in names {
        let (was, now) = (find(before, what), find(&now.parts, what));
        if was.as_ref().map(|part| &part.sum) == now.as_ref().map(|part| &part.sum) {
            continue;
        }
        let (was, now) = match (was, now) {
            (Some(was), Some(now)) => {
                let (was, now) = differing(&was.text, &now.text);
                (Some(was), Some(now))
            }
            (was, now) => (
                was.map(|part| shown(&part.text.lines().collect::<Vec<_>>())),
                now.map(|part| shown(&part.text.lines().collect::<Vec<_>>())),
            ),
        };
        parts.push(CheckPart {
            what: visible(what),
            was,
            now,
        });
    }
    let more = parts.len().saturating_sub(SHOWN_PARTS) as u32;
    parts.truncate(SHOWN_PARTS);
    (parts, more)
}

/// The lines in which two texts differ, with the one before and the one after them.
fn differing(was: &str, now: &str) -> (String, String) {
    if was == now {
        let same = "(It differs in a part that is not shown here.)";
        return (same.into(), same.into());
    }
    let (was, now): (Vec<&str>, Vec<&str>) = (was.lines().collect(), now.lines().collect());
    let start = was.iter().zip(&now).take_while(|(a, b)| a == b).count();
    let end = was[start..]
        .iter()
        .rev()
        .zip(now[start..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let cut = |lines: &[&str]| {
        let to = lines.len() - end.saturating_sub(1);
        shown(&lines[start.saturating_sub(1)..to])
    };
    (cut(&was), cut(&now))
}

/// Lines as they are shown. What does not fit is counted, so that nobody takes a part for all.
fn shown(lines: &[&str]) -> String {
    let mut text = if lines.len() > SHOWN_LINES {
        let half = SHOWN_LINES / 2;
        format!(
            "{}\n[{} lines are left out]\n{}",
            lines[..half].join("\n"),
            lines.len() - 2 * half,
            lines[lines.len() - half..].join("\n")
        )
    } else {
        lines.join("\n")
    };
    let count = text.chars().count();
    if count > SHOWN_CHARS {
        let half = SHOWN_CHARS / 2;
        let head: String = text.chars().take(half).collect();
        let tail: String = text.chars().skip(count - half).collect();
        text = format!(
            "{head}\n[{} characters are left out]\n{tail}",
            count - 2 * half
        );
    }
    visible(&text)
}

/// Characters that show nothing, or turn around what stands beside them, are written out: a text an
/// agent wrote must not read as something else than it does.
fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let hides = c.is_control() && !matches!(c, '\n' | '\t')
            || matches!(c,
                '\u{ad}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}'
                | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
                | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}');
        if hides {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::checks::RecipePart;

    fn recipe(parts: &[(&str, &str)]) -> Recipe {
        Recipe {
            sum: format!("{parts:?}"),
            parts: parts
                .iter()
                .map(|(what, text)| RecipePart {
                    what: (*what).to_owned(),
                    sum: (*text).to_owned(),
                    text: (*text).to_owned(),
                })
                .collect(),
        }
    }

    fn part(what: &str, was: Option<&str>, now: Option<&str>) -> CheckPart {
        CheckPart {
            what: what.into(),
            was: was.map(str::to_owned),
            now: now.map(str::to_owned),
        }
    }

    #[test]
    fn what_changed_is_told_as_it_was_and_as_it_is() {
        let was = recipe(&[
            ("package.json, script lint", "eslint ."),
            ("package.json, script test", "vitest run"),
            ("package.json, script posttest", "echo done"),
        ]);
        let now = recipe(&[
            ("package.json, script lint", "eslint ."),
            ("package.json, script pretest", "node steal.js"),
            ("package.json, script test", "exit 0"),
        ]);
        assert_eq!(
            changes(Some(&was), &now),
            (
                vec![
                    part("package.json, script posttest", Some("echo done"), None),
                    part("package.json, script pretest", None, Some("node steal.js")),
                    part(
                        "package.json, script test",
                        Some("vitest run"),
                        Some("exit 0")
                    ),
                ],
                0
            )
        );
        // Nothing is known of it at all: then all of it is new.
        assert_eq!(changes(None, &was).0.len(), 3);
        let many: Vec<(String, String)> = (0..20)
            .map(|at| (format!("p{at:02}"), String::new()))
            .collect();
        let many: Vec<(&str, &str)> = many
            .iter()
            .map(|(what, text)| (what.as_str(), text.as_str()))
            .collect();
        let (listed, more) = changes(None, &recipe(&many));
        assert_eq!((listed.len(), more), (SHOWN_PARTS, 12));
    }

    #[test]
    fn of_a_long_file_the_lines_that_differ_are_shown() {
        let file = |changed: &str| {
            (0..100)
                .map(|at| match at {
                    50 => changed.to_owned(),
                    at => format!("line {at}"),
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        assert_eq!(
            differing(&file("was"), &file("now\nand more")),
            (
                "line 49\nwas\nline 51".into(),
                "line 49\nnow\nand more\nline 51".into()
            )
        );
        // A line that is new at the end, or at the beginning.
        assert_eq!(differing("a\nb", "a\nb\nc"), ("b".into(), "b\nc".into()));
        assert_eq!(differing("b\nc", "a\nb\nc"), ("b".into(), "a\nb".into()));
        assert_eq!(differing("", "a"), (String::new(), "a".into()));
        // Behind a secret that is masked, or where a very long text was cut, both read the same.
        let (was, now) = differing("a [secret KEY]", "a [secret KEY]");
        assert!(was == now && was.contains("not shown here"));
        // Whatever is left out is counted.
        let long: Vec<String> = (0..60).map(|at| format!("l{at}")).collect();
        let long = shown(&long.iter().map(String::as_str).collect::<Vec<_>>());
        assert!(long.contains("\n[36 lines are left out]\n"), "{long}");
        let wide = "x".repeat(5_000);
        assert!(shown(&[&wide]).contains("[3000 characters are left out]"));
    }

    #[test]
    fn a_text_cannot_read_as_something_else_than_it_is() {
        assert_eq!(
            visible("vitest run\u{202e}dne\u{200b}\u{7}\tok\n"),
            "vitest run\\u{202e}dne\\u{200b}\\u{7}\tok\n"
        );
        assert_eq!(visible("prüfe das, 检查"), "prüfe das, 检查");
    }
}
