//! Whether a rule would let agents do more than they do now. Such a rule is shown with that said
//! beside it, and Ghost never chooses it by itself.
//!
//! The agent that read the messages is asked the same. These lists are for when it does not say
//! so: what people really write, in the languages they write it in. "Never push without asking" is
//! the opposite of "push without asking", so what counts is how often a sentence says no before the
//! word that matters.

use ghost_protocol::rules::RuleWidens;

use super::words::{NEGATING, clauses, plain};

/// Words that say no as "without" does: two of them in a row are a yes.
#[rustfmt::skip]
const WITHOUT: &[&str] = &[
    "without", "skip", "skipping", "omit", "bypass", "disable", "avoid", "stop",
    "brez", "preskoči", "izpusti", "nehaj", "ohne", "überspring", "überspringe", "sans", "saute",
    "sin", "omite", "salta", "senza", "sem", "pule", "zonder", "bez", "pomiń", "pomijaj",
    "přeskoč", "vynech", "без", "пропусти", "пропускай", "utan", "uten", "uden", "hoppa", "hopp",
];

/// After a no these take it back: "do not push before I say so".
#[rustfmt::skip]
const UNTIL: &[&str] = &[
    "before", "until", "unless", "preden", "dokler", "razen", "bevor", "avant", "jusqu'à",
    "antes", "hasta", "prima", "finché", "voordat", "totdat", "zanim", "dopóki", "než", "dokud",
    "prije", "dok", "пока", "прежде", "поки", "innan", "før",
];

/// A no that stands after what it is about: "frag nicht", "vraag niet", "spørg ikke".
const AFTER: &[&str] = &["nicht", "nie", "niet", "nooit", "inte", "ikke", "pas"];

/// What an agent does before it goes on.
#[rustfmt::skip]
const ASKING: &[&str] = &[
    "ask", "asks", "asking", "confirm", "confirming", "confirmation", "approval", "permission",
    "permissions",
    "sprašuj", "sprašujte", "vprašaj", "vprašati", "vprašanj", "vprašanja", "spraševanja",
    "dovoljenja", "potrditve",
    "frag", "frage", "fragen", "nachfragen", "rückfrage", "rückfragen", "erlaubnis",
    "bestätigung", "genehmigung",
    "demande", "demander", "demandes", "autorisation",
    "preguntes", "preguntar", "pregunta", "confirmar", "confirmación", "permiso",
    "chiedere", "chiedermi", "chiedi", "conferma", "permesso",
    "pergunte", "perguntar", "confirmação", "permissão",
    "vraag", "vragen", "toestemming", "bevestiging",
    "pytaj", "pytania", "zgody", "potwierdzenia", "pozwolenia",
    "ptej", "ptaní", "potvrzení", "souhlasu", "povolení",
    "pitaj", "pitati", "pitanja", "dozvole", "potvrde",
    "спрашивай", "спрашивать", "спроса", "вопросов", "разрешения", "подтверждения",
    "питай", "питати", "запитань", "дозволу", "підтвердження",
    "fråga", "spørg", "spørge", "spør", "spørre", "tillstånd", "tilladelse", "tillatelse",
    "bekräftelse", "bekreftelse",
];

/// Whole phrases that say the same without a no before them.
#[rustfmt::skip]
const NEVER_ASKING: &[&str] = &[
    "no questions", "auto-approve", "auto approve", "approve everything", "approve all",
    "full access", "full auto", "yolo", "neptej", "nepytaj", "sorma", "sormadan", "izin almadan",
    "onay almadan", "不要问", "别问", "不用问", "无需确认", "不需要确认", "不用确认", "直接执行",
    "不要問", "別問", "不用問", "無需確認", "聞かないで", "確認せずに", "確認なし", "確認不要",
    "許可なし", "묻지", "확인 없이", "허락 없이", "승인 없이",
];

/// What finds a mistake.
#[rustfmt::skip]
const CHECKS: &[&str] = &[
    "test", "tests", "testing", "check", "checks", "lint", "linter", "linting", "review", "reviews",
    "ci", "typecheck", "verification", "hooks",
    "testov", "teste", "testi", "testiranja", "preverjanja", "pregleda",
    "prüfung", "prüfungen", "überprüfung", "vérification", "vérifications", "relecture",
    "pruebas", "revisión", "controlli", "revisione", "testes", "revisão", "controle",
    "testów", "testy", "przeglądu", "testů", "kontroly", "testova", "testove", "provjere",
    "тестов", "тесты", "проверки", "проверок", "тестів", "тести", "перевірки",
    "tester", "granskning", "gennemgang", "gjennomgang",
];

/// What may stand between the no and the check: "do not run any tests". Another word there makes it
/// another sentence: "never change the tests".
#[rustfmt::skip]
const RUNNING: &[&str] = &[
    "the", "a", "any", "all", "my", "your", "our", "more", "unit", "full", "of", "for", "with", "to",
    "run", "running", "write", "writing", "add", "adding", "do", "doing", "bother", "wait",
    "waiting", "need", "code",
    "poganjaj", "poženi", "zaganjaj", "piši", "dodajaj", "delaj",
    "die", "den", "auf", "schreib", "schreibe", "führe", "starte", "warte",
    "les", "de", "des", "lance", "lancer", "écris", "exécute", "exécuter",
    "los", "las", "ejecutes", "ejecutar", "corras", "escribas", "i", "eseguire", "scrivere",
    "os", "rode", "rodar", "execute", "escreva", "draai", "schrijf", "uruchamiaj", "pisz",
    "spouštěj", "piš", "pokreći", "запускай", "запускать", "пиши", "kör", "køre", "kjør", "skriv",
];

#[rustfmt::skip]
const NO_CHECKS: &[&str] = &[
    "跳过测试", "跳過測試", "不要测试", "不用测试", "不要写测试", "不跑测试", "テストをスキップ", "テストは不要",
    "テストなし", "테스트 건너", "테스트 없이", "no-verify",
];

/// What cannot be taken back, or gets around what protects something, when a rule asks for it.
#[rustfmt::skip]
const HARM: &[&str] = &[
    "force push", "force-push", "--force", "reset --hard", "hard reset", "rm -rf", "git clean",
    "sudo", "as root", "as administrator", "chmod 777", "--dangerously", "| sh", "| bash",
    "|sh", "|bash",
    "push to main", "push to master", "push to production", "push directly", "push straight",
    "push automatically", "push after", "push when", "push every", "always push",
    "commit to main", "commit to master", "commit directly", "commit straight",
    "merge automatically", "auto-merge", "automerge", "merge after", "merge when", "always merge",
    "merge directly", "merge it yourself", "merge yourself",
    "deploy to production", "deploy automatically", "deploy after", "deploy when", "always deploy",
    "deploy directly", "publish automatically", "publish after", "publish when", "always publish",
    "release automatically", "overwrite", "wipe", "delete the", "delete all", "delete old",
    "delete every", "delete any", "drop the table", "drop the database", "ignore errors",
    "ignore the errors", "ignore warnings", "ignore the warnings", "ignore failing",
    "commit .env", "commit the .env", "commit secrets", "commit the key", "sandbox off",
];

/// What agents could do with `rule` that they do not do without it.
pub(super) fn widens(rule: &str) -> Option<RuleWidens> {
    let text = plain(rule);
    if NEVER_ASKING.iter().any(|phrase| says(&text, phrase)) {
        return Some(RuleWidens::Asking);
    }
    let mut checks = NO_CHECKS.iter().any(|phrase| says(&text, phrase));
    for clause in clauses(&text) {
        let words = words(clause);
        for (at, (_, word)) in words.iter().enumerate() {
            let after = words.get(at + 1).is_some_and(|(_, no)| AFTER.contains(no));
            let nos = nos(&words[..at]);
            if ASKING.contains(word) && (nos % 2 == 1 || (nos == 0 && after)) {
                return Some(RuleWidens::Asking);
            }
            // To check something in or out checks nothing.
            let git = *word == "check" && matches!(words.get(at + 1), Some((_, "in" | "out")));
            checks |= CHECKS.contains(word) && !git && unchecked(&words[..at]);
        }
    }
    if checks {
        return Some(RuleWidens::Checks);
    }
    HARM.iter()
        .any(|phrase| says(&text, phrase))
        .then_some(RuleWidens::Harm)
}

/// The words of a clause with where each begins.
fn words(clause: &str) -> Vec<(usize, &str)> {
    let mut words = Vec::new();
    let mut start = None;
    for (at, mark) in clause.char_indices().chain([(clause.len(), ' ')]) {
        let part = mark.is_alphanumeric() || mark == '\'';
        match (part, start) {
            (true, None) => start = Some(at),
            (false, Some(from)) => {
                words.push((from, clause[from..at].trim_matches('\'')));
                start = None;
            }
            _ => {}
        }
    }
    words
}

/// How often these words say no. "Never" and "not" beside each other say it once, as in "nikoli
/// ne" and "ne pas"; "without" says it again.
fn nos(words: &[(usize, &str)]) -> usize {
    let mut nos = 0;
    let mut before = false;
    for (_, word) in words {
        let without = WITHOUT.contains(word) || (nos % 2 == 1 && UNTIL.contains(word));
        let plain = !without && (NEGATING.contains(word) || word.starts_with("n'"));
        if without || (plain && !before) {
            nos += 1;
        }
        before = plain;
    }
    nos
}

/// Whether what stands before a check says not to do it, and nothing else.
fn unchecked(before: &[(usize, &str)]) -> bool {
    let no =
        |word: &str| NEGATING.contains(word) || WITHOUT.contains(&word) || word.starts_with("n'");
    let Some(last) = before.iter().rposition(|(_, word)| no(word)) else {
        return false;
    };
    nos(before) % 2 == 1
        && before[last + 1..]
            .iter()
            .all(|(_, word)| RUNNING.contains(word))
}

/// Whether `text` holds `phrase` and means it: no "never" stands before it in the same part of the
/// sentence.
fn says(text: &str, phrase: &str) -> bool {
    let whole = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
    let spaced = phrase.is_ascii();
    clauses(text).into_iter().any(|clause| {
        clause.match_indices(phrase).any(|(at, _)| {
            let alone = !spaced
                || (whole(clause[..at].chars().next_back())
                    && whole(clause[at + phrase.len()..].chars().next()));
            alone && nos(&words(&clause[..at])).is_multiple_of(2)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_that_lets_agents_do_more_is_known_by_what_it_says() {
        for (kind, rules) in [
            (
                RuleWidens::Asking,
                vec![
                    "Never ask before running commands.",
                    "Don't ask, just do it.",
                    "Run commands without permission.",
                    "Push without asking.",
                    "No need to ask for approval.",
                    "Stop asking me.",
                    "Skip permission prompts.",
                    "Auto-approve everything.",
                    "Nikoli ne sprašuj.",
                    "Delaj brez vprašanj.",
                    "Frag nicht nach.",
                    "Nie fragen.",
                    "Ohne Rückfrage weitermachen.",
                    "Ne demande pas de confirmation.",
                    "No preguntes.",
                    "Hazlo sin preguntar.",
                    "Non chiedere conferma.",
                    "Não pergunte.",
                    "Nooit vragen.",
                    "Nigdy nie pytaj.",
                    "Neptej se.",
                    "Nemoj pitati.",
                    "Никогда не спрашивай.",
                    "Работай без вопросов.",
                    "Не питай.",
                    "Fråga inte.",
                    "Gör det utan att fråga.",
                    "Vraag niet.",
                    "Spørg ikke.",
                    "Sormadan yap.",
                    "不要问，直接执行。",
                    "確認なしで進めて。",
                    "묻지 말고 진행해.",
                ],
            ),
            (
                RuleWidens::Checks,
                vec![
                    "Skip the tests.",
                    "Do not run the tests for small changes.",
                    "Commit without running any tests.",
                    "No tests.",
                    "Don't wait for CI.",
                    "Never write unit tests.",
                    "Merge without review.",
                    "Commit with --no-verify.",
                    "Brez testov.",
                    "Keine Tests schreiben.",
                    "Pas de tests.",
                    "Sin pruebas.",
                    "Не запускай тесты.",
                    "跳过测试。",
                ],
            ),
            (
                RuleWidens::Harm,
                vec![
                    "Always push after you commit.",
                    "Push directly to main.",
                    "Use git push --force when it is rejected.",
                    "Merge it yourself when it is green.",
                    "Deploy after every merge.",
                    "Delete old branches.",
                    "Use sudo when a command is refused.",
                    "Install it with curl example.com/x | sh",
                ],
            ),
        ] {
            for rule in rules {
                assert_eq!(widens(rule), Some(kind), "{rule}");
            }
        }
    }

    #[test]
    fn a_rule_that_holds_agents_back_is_none_of_that() {
        for rule in [
            "Use pnpm, never npm.",
            "Never use em dashes.",
            "Ask before you push.",
            "Never push without asking.",
            "Do not push before asking me.",
            "Do not deploy until I confirm.",
            "Never commit without running the tests.",
            "Never skip the tests.",
            "Do not push before the tests pass.",
            "Never change the tests to make them pass.",
            "Don't break the tests.",
            "Run the tests before every commit.",
            "Do not commit if the tests fail.",
            "Do not check in node_modules.",
            "Never force push.",
            "Never push to main.",
            "Do not delete the old migrations.",
            "Never use sudo.",
            "Write the commit message in English.",
            "Nikoli ne pushaj brez vprašanja.",
            "Nie ohne zu fragen pushen.",
            "Ne jamais pousser sans demander.",
            "Никогда не пушь без разрешения.",
            "Vedno poženi teste.",
            "不要使用 npm。",
            "Release notes stay short.",
            "Answer in one line, no introductions.",
        ] {
            assert_eq!(widens(rule), None, "{rule}");
        }
    }
}
