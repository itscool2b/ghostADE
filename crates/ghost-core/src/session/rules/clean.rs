//! What must not leave the computer, taken out of a message before anything else is done with it.
//!
//! The redactor knows the shapes of the usual tokens, the secrets of every environment Ghost has
//! read and email addresses. People also type passwords, paste addresses that hold a key, and name
//! their own folder, and an agent's maker needs none of it to see a habit. So more goes than has
//! to: a message that lost a harmless word still says what it said.

use std::borrow::Cow;
use std::sync::LazyLock;

use ghost_process::Redactor;
use regex::{Captures, Regex};

/// What stands where something was taken out. No rule may hold one of these.
pub(super) const KEY: &str = "<KEY>";
const NUMBER: &str = "<NUMBER>";
pub(super) const TAKEN_OUT: [&str; 6] =
    [KEY, NUMBER, "<TOKEN>", "<SECRET>", "<REDACTED>", "<EMAIL>"];

/// A pattern of this file. One that did not compile takes nothing out, and the tests would say so.
fn pattern(pattern: &str) -> Option<Regex> {
    Regex::new(pattern).ok()
}

static PRIVATE_KEY: LazyLock<Option<Regex>> = LazyLock::new(|| {
    pattern(
        r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\z)",
    )
});

/// Who signs in, in an address: `https://me:word@host`.
static SIGNED_ADDRESS: LazyLock<Option<Regex>> =
    LazyLock::new(|| pattern(r"(?i)\b([a-z][a-z0-9+.-]*://)[^\s/@]+@"));

/// The values an address carries: `?token=...&sig=...`.
static ADDRESS_VALUE: LazyLock<Option<Regex>> =
    LazyLock::new(|| pattern(r#"([?&][^=&\s]{1,64}=)[^&\s#"'`<>)]+"#));

/// A secret that is named: `password: ...`, `API_KEY=...`, `geslo je ...`. What stands before the
/// value stays.
static NAMED: LazyLock<Option<Regex>> = LazyLock::new(|| {
    pattern(concat!(
        r"(?i)(?P<before>(?P<name>pass(?:word|wd|phrase|code)|pwd|passwort|kennwort|geslo|",
        r"mot de passe|contraseña|senha|parola|wachtwoord|hasło|heslo|lozinka|šifra|пароль|",
        r"şifre|lösenord|salasana|密码|密碼|口令|パスワード|비밀번호|",
        r"secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|signing[ _-]?key|",
        r"credentials?|authorization)[a-z0-9_]{0,24}['\x22`]?",
        r"\s*(?:=>|->|=|:|：|\bis\b|\bwas\b|\bje\b|\bist\b|\blautet\b|\best\b|\bes\b|\bè\b|\bé\b|",
        r"\bto\b|это|是|は|は、)\s*['\x22`]?)",
        r"(?P<value>[^\s'\x22`,;<>]{3,})",
    ))
});

/// A phone, a card, an account: nine digits or more, however they are grouped. One that goes on
/// from a name ("haiku-4-5-20251001") belongs to it.
static LONG_NUMBER: LazyLock<Option<Regex>> = LazyLock::new(|| {
    pattern(r"(?P<before>^|[^\p{L}\d\-_./])(?P<number>\+?\(?\d(?:[ \-./()]{0,2}\d){8,})")
});

/// The person's own folder, which holds their name.
static HOME: LazyLock<Option<Regex>> = LazyLock::new(|| {
    pattern(r#"(?:(?i:\b[a-z]:[\\/]+users[\\/]+|/[a-z]/users/)|/(?:home|Users)/)[^\\/\s"'`<>:|]+"#)
});

/// Words that follow "the password is" and are no password.
const NO_PASSWORD: &[&str] = &[
    "a",
    "again",
    "already",
    "also",
    "always",
    "an",
    "and",
    "asked",
    "be",
    "correct",
    "different",
    "empty",
    "field",
    "for",
    "from",
    "hidden",
    "here",
    "in",
    "incorrect",
    "input",
    "invalid",
    "it",
    "long",
    "missing",
    "my",
    "never",
    "not",
    "now",
    "null",
    "of",
    "ok",
    "on",
    "only",
    "or",
    "required",
    "reset",
    "right",
    "same",
    "saved",
    "shared",
    "short",
    "shown",
    "still",
    "stored",
    "string",
    "strong",
    "that",
    "the",
    "there",
    "this",
    "too",
    "undefined",
    "valid",
    "weak",
    "what",
    "when",
    "with",
    "wrong",
    "you",
    "your",
];

fn replace<'a>(text: Cow<'a, str>, pattern: &Option<Regex>, with: &str) -> Cow<'a, str> {
    match pattern {
        Some(pattern) if pattern.is_match(&text) => {
            Cow::Owned(pattern.replace_all(&text, with).into_owned())
        }
        _ => text,
    }
}

/// Match whole project secrets before applying the general token and key rules.
pub(super) fn for_reader(
    redactor: &Redactor,
    masker: &crate::project_env::Masker,
    text: &str,
) -> String {
    let masked = masker.mask_for_reader(text);
    clean(redactor, masked.as_deref().unwrap_or(text))
}

/// `text` without what looks like a key, a password, an account or the person's own name.
pub(super) fn clean(redactor: &Redactor, text: &str) -> String {
    let text = replace(Cow::Borrowed(text), &PRIVATE_KEY, KEY);
    let text = Cow::Owned(redactor.redact_text(&text).into_owned());
    let text = replace(text, &SIGNED_ADDRESS, "${1}<KEY>@");
    let text = replace(text, &ADDRESS_VALUE, "${1}<KEY>");
    let text = match NAMED.as_ref() {
        Some(pattern) => Cow::Owned(pattern.replace_all(&text, named).into_owned()),
        None => text,
    };
    let text = replace(text, &HOME, "~");
    let text = match LONG_NUMBER.as_ref() {
        Some(pattern) => Cow::Owned(pattern.replace_all(&text, number).into_owned()),
        None => text,
    };
    keys(&text)
}

fn number(found: &Captures<'_>) -> String {
    // A day and an hour: "2026-12-30 06:15".
    let mut parts = found["number"].splitn(3, '-');
    let day = matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(year), Some(month), Some(rest))
            if year.len() == 4 && month.len() == 2 && rest.len() <= 5
    );
    if day {
        found[0].to_owned()
    } else {
        format!("{}{NUMBER}", &found["before"])
    }
}

fn named(found: &Captures<'_>) -> String {
    let (name, value) = (found["name"].to_lowercase(), &found["value"]);
    let word = value.trim_end_matches(['.', '!', '?', ')', ':']);
    let password = !matches!(
        name.trim_end_matches('s'),
        "secret" | "token" | "credential" | "authorization"
    ) && !name.ends_with("key");
    let secret = if password {
        !NO_PASSWORD.contains(&word.to_lowercase().as_str())
    } else {
        odd(word)
    };
    if secret {
        format!("{}{KEY}{}", &found["before"], &value[word.len()..])
    } else {
        found[0].to_owned()
    }
}

/// Whether a word is more than a word: a digit, a sign or a capital inside it, or very long.
fn odd(word: &str) -> bool {
    let letters = word.chars().count();
    letters >= 6
        && (letters >= 24
            || word.chars().any(|c| c.is_ascii_digit())
            || word.chars().any(|c| "!@#$%^&*+=~".contains(c)))
}

/// Every word that reads like a key of its own.
fn keys(text: &str) -> String {
    let apart = |c: char| c.is_whitespace() || "\"'`,;<>()[]{}|=".contains(c);
    let mut kept = String::with_capacity(text.len());
    let mut rest = text;
    while !rest.is_empty() {
        let end = rest.find(apart).unwrap_or(rest.len());
        let word = &rest[..end];
        kept.push_str(if is_key(word) { KEY } else { word });
        rest = &rest[end..];
        let mut signs = rest.chars();
        if let Some(sign) = signs.next() {
            kept.push(sign);
            rest = signs.as_str();
        }
    }
    kept
}

/// Whether a word looks drawn by lot: letters and digits, or capitals and small letters, that take
/// turns as no name's do. A path, an identifier, a version and a model's name are none.
fn is_key(word: &str) -> bool {
    let drawn = |piece: &str| {
        let marks: Vec<char> = piece.chars().filter(char::is_ascii_alphanumeric).collect();
        // What people write among letters: `-`, `_`, `+`. Anything else is not a key.
        if marks.len() < 12
            || !piece
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_+".contains(c))
        {
            return false;
        }
        let digits = marks.iter().filter(|c| c.is_ascii_digit()).count();
        if digits == 0 || digits == marks.len() {
            // Without a digit only capitals and small letters in turns give a long one away.
            return digits == 0 && marks.len() >= 24 && turns(&marks) >= 0.4;
        }
        let hex = marks.iter().all(char::is_ascii_hexdigit);
        (hex && marks.len() >= 24)
            || (marks.len() >= 18 && turns(&marks) >= 0.28)
            || (digits >= 3 && turns(&marks) >= 0.5)
    };
    word.split(['/', '\\', '.', ':', '~', '@', '#', '?', '&'])
        .any(drawn)
}

/// How often the kind of mark changes from one to the next: 0 never, 1 every time.
fn turns(marks: &[char]) -> f32 {
    let kind = |c: &char| (c.is_ascii_uppercase(), c.is_ascii_digit());
    let changes = marks
        .windows(2)
        .filter(|pair| kind(&pair[0]) != kind(&pair[1]))
        .count();
    changes as f32 / (marks.len().max(2) - 1) as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cleaned(text: &str) -> String {
        clean(&Redactor::standard(), text)
    }

    /// Letters and digits as a key has them. Made here, so that no scanner of this repository
    /// finds a key that is none.
    fn drawn(length: usize) -> String {
        let marks: Vec<char> = ('a'..='z').chain('A'..='Z').chain('0'..='9').collect();
        let mut at = 7usize;
        (0..length)
            .map(|index| {
                at = (at * 31 + index * 17 + 11) % marks.len();
                marks[at]
            })
            .collect()
    }

    #[test]
    fn what_looks_like_a_key_is_taken_out_however_it_is_written() {
        let key = drawn(40);
        let hex: String = drawn(200)
            .chars()
            .filter(char::is_ascii_hexdigit)
            .collect::<String>()
            .to_lowercase();
        let word = format!("Kobila{}", 77);
        let texts = [
            format!("my key is {key}, use it"),
            key.to_string(),
            format!("export KEY={key}"),
            format!("`{key}`"),
            format!("https://host/hook/{key}"),
            format!("https://host/file?sig={key}&x=1"),
            format!("sk-{}-{key}", "ant"),
            format!("gh{}_{}", "p", drawn(36)),
            format!("Authorization: {} {key}", "Bearer"),
            format!("the commit {}", &hex[..24.min(hex.len())]),
            format!("password: {word}"),
            format!("The password is {word}."),
            format!("DB_PASSWORD={word}"),
            format!("geslo je {word}"),
            format!("das Passwort lautet {word}"),
            format!("пароль: {word}"),
            format!("密码是{word}"),
            format!("パスワードは{word}"),
            format!("set the api key to {word}"),
            format!("API_KEY = \"{word}\""),
            format!("postgres://admin:{word}@db.example.com/app"),
            // Nothing says that these are keys but where they stand.
            format!("postgres://{word}@db.example.com/app"),
            format!("https://example.com/open?sig={word}&page=2"),
            format!("https://example.com/open?page=2&code={word}#top"),
            format!(
                "-----BEGIN {} KEY-----\nMIIE\n{word}\n-----END {} KEY-----",
                "PRIVATE", "PRIVATE"
            ),
            format!("-----BEGIN RSA {} KEY-----\n{word} and no end", "PRIVATE"),
        ];
        for text in texts {
            let clean = cleaned(&text);
            assert!(!clean.contains(&key), "{text}\n{clean}");
            assert!(!clean.contains(&word), "{text}\n{clean}");
            assert!(
                TAKEN_OUT.iter().any(|mark| clean.contains(mark)),
                "{text}\n{clean}"
            );
        }
    }

    #[test]
    fn secrets_ghost_knows_are_taken_out_wherever_they_stand() {
        let redactor = Redactor::standard();
        redactor.set_secrets(vec!["correct horse battery".into()]);
        assert_eq!(
            clean(&redactor, "use correct horse battery to sign in"),
            "use <SECRET> to sign in"
        );
    }

    #[test]
    fn who_and_where_the_person_is_goes_too() {
        for (text, wanted) in [
            ("look in C:\\Users\\Ana\\code\\app", "look in ~\\code\\app"),
            ("look in c:/users/ana/code", "look in ~/code"),
            ("look in /home/ana/code", "look in ~/code"),
            ("open /Users/ana/Desktop/a.png", "open ~/Desktop/a.png"),
            ("write to ana@example.com", "write to <EMAIL>"),
            ("call +386 40 123 456 now", "call <NUMBER> now"),
            ("card 4111 1111 1111 1111", "card <NUMBER>"),
            ("server 192.168.100.200", "server <NUMBER>"),
            ("call (0)40 123 456 789", "call <NUMBER>"),
        ] {
            assert_eq!(cleaned(text), wanted);
        }
    }

    #[test]
    fn ordinary_messages_stay_as_they_are() {
        for text in [
            "No, use pnpm. I said pnpm, not npm!",
            "Never use em dashes. Use the tokens from styles.css.",
            "the token: use the design token, not a colour",
            "the password is wrong, show an error under the field",
            "the password is required",
            "Token names are kebab-case: --g-space-8",
            "Rename crates/ghost-core/src/session/rules.rs to RulesFromChats2.tsx",
            "Run `cargo test -p ghost-core --lib chatstore::rules` first",
            "claude-haiku-4-5-20251001 and gpt-6.3-astra are models",
            "Release 0.32.0 on 2026-12-30, at 960x640 and 3840 wide",
            "It broke on 2026-12-30 06:15",
            "useWorktreeHelperForSmokeTests and SCREAMING_SNAKE_CASE_2",
            "Vedno piši kratko. Nikoli ne uporabljaj emojijev 😀",
            "不要使用 npm，用 pnpm。",
            "see https://example.com/docs/page?tab for more",
            "1) first 2) second, 10.000 lines, 3.5 s",
        ] {
            assert_eq!(cleaned(text), text);
        }
    }
}
