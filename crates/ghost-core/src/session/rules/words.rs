//! What a sentence is about, whether it tells an agent to do it or not, and whether it reads like a
//! correction. Plain lists of words in the languages people write to agents in, not a model: this
//! runs over a month of messages on the person's own computer, and decides only what is looked at
//! first and what is the same as what. A language that is not listed still counts by its words.

use std::collections::{BTreeSet, HashSet};
use std::sync::LazyLock;

/// Words a correction begins with, and words that make a rule wherever they stand. A phrase counts
/// at the start of a message; one that ends in a space or a letter of these scripts counts whole.
#[rustfmt::skip]
const STARTS: &[&[&str]] = &[
    // English
    &["no", "nope", "nah", "not", "don't", "dont", "do not", "stop", "never", "always", "again",
      "instead", "i said", "i told", "as i said", "i already", "like i said", "wrong", "that's not",
      "thats not", "that is not", "that's wrong", "this is not", "this is wrong", "you forgot",
      "you didn't", "you did not", "you keep", "you still", "why did you", "why are you",
      "why do you", "why is it still", "undo", "revert", "still", "from now on", "remember",
      "make sure", "please don't", "please do not", "please stop", "please always", "please never",
      "please use", "use", "keep", "avoid", "actually", "wait"],
    // Slovenian
    &["ne", "nikoli", "nikar", "vedno", "zmeraj", "spet", "namesto", "rekel sem", "rekla sem",
      "sem rekel", "sem rekla", "nehaj", "ustavi", "napačno", "narobe", "ni prav", "od zdaj",
      "zapomni si", "zakaj si", "pozabil si", "raje", "uporabi", "uporabljaj", "brez"],
    // German
    &["nein", "nicht", "nie", "niemals", "immer", "stopp", "halt", "hör auf", "lass", "wieder",
      "schon wieder", "stattdessen", "ich sagte", "ich habe gesagt", "ich hab gesagt",
      "ich habe doch", "falsch", "kein", "keine", "bitte nicht", "bitte kein", "ab jetzt",
      "merk dir", "warum hast du", "du hast vergessen", "benutze", "verwende"],
    // French
    &["non", "pas", "ne", "n'", "arrête", "arrete", "stop", "jamais", "toujours", "encore",
      "plutôt", "à la place", "j'ai dit", "je t'ai dit", "je t'avais dit", "faux", "c'est faux",
      "désormais", "souviens-toi", "pourquoi as-tu", "tu as oublié", "évite", "utilise"],
    // Spanish
    &["no", "nunca", "jamás", "siempre", "para de", "deja de", "otra vez", "de nuevo", "en vez",
      "en lugar", "te dije", "ya te dije", "he dicho", "dije", "está mal", "incorrecto",
      "a partir de ahora", "recuerda", "por qué has", "olvidaste", "evita", "usa"],
    // Italian
    &["no", "non", "mai", "sempre", "smetti", "smettila", "basta", "di nuovo", "invece",
      "ho detto", "ti ho detto", "sbagliato", "è sbagliato", "d'ora in poi", "ricorda", "ricordati",
      "perché hai", "hai dimenticato", "evita", "usa"],
    // Portuguese
    &["não", "nao", "nunca", "sempre", "pare", "para de", "de novo", "outra vez", "em vez",
      "eu disse", "já disse", "errado", "está errado", "a partir de agora", "lembre", "lembra",
      "por que você", "você esqueceu", "evite", "use", "usa"],
    // Dutch
    &["nee", "niet", "nooit", "altijd", "stop", "weer", "alweer", "in plaats", "ik zei",
      "ik heb gezegd", "fout", "geen", "vanaf nu", "onthoud", "waarom heb je", "je bent vergeten",
      "vermijd", "gebruik"],
    // Polish
    &["nie", "nigdy", "zawsze", "przestań", "stop", "znowu", "zamiast", "mówiłem", "mówiłam",
      "powiedziałem", "powiedziałam", "źle", "od teraz", "pamiętaj", "dlaczego", "zapomniałeś",
      "unikaj", "używaj"],
    // Czech, Slovak
    &["ne", "nie", "nikdy", "vždy", "vždycky", "přestaň", "prestaň", "zase", "znovu", "místo",
      "namiesto", "říkal jsem", "řekl jsem", "řekla jsem", "povedal som", "špatně", "zle",
      "od teď", "odteraz", "pamatuj", "zapomněl jsi", "používej", "používaj"],
    // Croatian, Bosnian, Serbian
    &["ne", "nemoj", "nikad", "nikada", "uvijek", "uvek", "stani", "prestani", "opet", "umjesto",
      "umesto", "rekao sam", "rekla sam", "krivo", "pogrešno", "od sada", "zapamti", "zaboravio si",
      "koristi", "izbjegavaj"],
    // Russian
    &["нет", "не", "никогда", "всегда", "стоп", "хватит", "перестань", "опять", "снова", "вместо",
      "я сказал", "я сказала", "я же сказал", "я говорил", "неправильно", "неверно",
      "с этого момента", "запомни", "почему ты", "ты забыл", "используй", "избегай"],
    // Ukrainian
    &["ні", "не", "ніколи", "завжди", "стоп", "досить", "припини", "знову", "замість", "я сказав",
      "я казав", "я казала", "неправильно", "відтепер", "запам'ятай", "чому ти", "ти забув",
      "використовуй"],
    // Turkish
    &["hayır", "hayir", "değil", "yapma", "dur", "asla", "her zaman", "yine", "tekrar", "yerine",
      "dedim", "söyledim", "yanlış", "bundan sonra", "unutma", "neden", "kullan"],
    // Swedish, Danish, Norwegian
    &["nej", "nei", "inte", "ikke", "aldrig", "aldri", "alltid", "altid", "sluta", "slutt", "stop",
      "stopp", "igen", "istället", "i stedet", "jag sa", "jeg sa", "jeg sagde", "fel", "feil",
      "forkert", "från och med nu", "kom ihåg", "husk", "använd", "bruk", "brug", "undvik"],
];

/// The same in scripts that put no space between words, looked for at the start.
#[rustfmt::skip]
const STARTS_UNSPACED: &[&str] = &[
    // Chinese
    "不", "别", "別", "停", "从不", "從不", "永远", "永遠", "总是", "總是", "始终", "始終", "又", "再次",
    "我说", "我說", "错了", "錯了", "以后", "以後", "记住", "記住", "为什么", "為什麼", "请不要", "請不要",
    "请用", "請用", "应该", "應該",
    // Japanese
    "いや", "いいえ", "違う", "違います", "違って", "ちがう", "ダメ", "だめ", "駄目", "やめて", "止めて", "決して",
    "絶対", "必ず", "いつも", "また", "代わりに", "言った", "言いました", "間違", "今後", "覚えて",
    "使わない",
    // Korean
    "아니", "안 돼", "안돼", "하지 마", "하지마", "멈춰", "그만", "절대", "항상", "언제나", "또", "다시",
    "대신", "말했", "틀렸", "앞으로", "기억해", "왜",
];

/// Words that make a rule of the sentence they stand in.
#[rustfmt::skip]
const RULES: &[&str] = &[
    "always", "never", "don't", "dont", "do not", "stop", "i said", "i told you", "from now on",
    "every time", "instead of", "instead", "avoid", "must", "should always", "make sure", "remember",
    "vedno", "nikoli", "namesto", "ne uporabljaj", "rekel sem", "rekla sem", "od zdaj", "nehaj",
    "immer", "nie", "niemals", "nicht", "kein", "keine", "statt", "stattdessen", "ab jetzt",
    "toujours", "jamais", "au lieu", "désormais", "arrête", "évite",
    "siempre", "nunca", "jamás", "en vez", "en lugar", "deja de",
    "sempre", "mai", "invece", "d'ora in poi", "smetti",
    "não", "em vez", "a partir de agora",
    "altijd", "nooit", "geen", "in plaats", "vanaf nu",
    "zawsze", "nigdy", "zamiast", "od teraz", "nie używaj",
    "vždy", "nikdy", "místo", "namiesto", "od teď",
    "uvijek", "uvek", "nikad", "nikada", "umjesto", "umesto", "nemoj", "od sada",
    "всегда", "никогда", "вместо", "с этого момента", "не используй", "не надо",
    "завжди", "ніколи", "замість", "відтепер", "не використовуй",
    "her zaman", "asla", "yerine", "bundan sonra", "kullanma",
    "alltid", "altid", "aldrig", "aldri", "istället", "i stedet", "inte", "ikke",
];

#[rustfmt::skip]
const RULES_UNSPACED: &[&str] = &[
    "总是", "總是", "始终", "始終", "永远不", "永遠不", "从不", "從不", "不要", "别再", "別再", "而不是", "以后",
    "以後", "必须", "必須", "禁止",
    "いつも", "必ず", "決して", "絶対に", "しないで", "代わりに", "今後", "使わないで",
    "항상", "언제나", "절대", "하지 마", "하지마", "대신", "앞으로",
];

/// Words after which a sentence says what not to do, up to the next comma.
#[rustfmt::skip]
const NOT: &[&str] = &[
    "no", "not", "never", "don't", "dont", "doesn't", "without", "avoid", "stop",
    "ne", "nikoli", "brez", "namesto", "nobenih", "nobene", "noben", "nehaj",
    "nicht", "nie", "niemals", "kein", "keine", "keinen", "ohne", "statt", "anstatt", "vermeide",
    "n'", "pas", "jamais", "sans", "lieu", "évite", "aucun", "aucune",
    "nunca", "jamás", "sin", "vez", "lugar", "evita", "ningún",
    "non", "mai", "senza", "invece", "nessun", "nessuna",
    "não", "nao", "sem", "evite", "nenhum", "nenhuma",
    "niet", "nooit", "geen", "zonder", "plaats", "vermijd",
    "nie", "nigdy", "bez", "zamiast", "unikaj",
    "nikdy", "místo", "namiesto", "žádné",
    "nemoj", "nikad", "nikada", "umjesto", "umesto", "izbjegavaj",
    "не", "никогда", "без", "вместо", "избегай", "ніколи", "замість",
    "asla", "yerine", "değil",
    "inte", "ikke", "aldrig", "aldri", "ingen", "inga", "utan", "uten", "uden", "istället", "stedet",
    "undvik",
];

/// Words that turn it back.
#[rustfmt::skip]
const BUT: &[&str] = &[
    "but", "instead", "ampak", "temveč", "aber", "sondern", "stattdessen", "mais", "plutôt", "pero",
    "sino", "ma", "bensì", "mas", "maar", "ale", "lecz", "nego", "već", "но", "а", "але", "men",
];

/// Marks of the same in scripts without spaces, where the word may come last.
const NOT_UNSPACED: &[&str] = &[
    "不",
    "别",
    "別",
    "勿",
    "没",
    "沒",
    "无",
    "無",
    "禁止",
    "ない",
    "ません",
    "ずに",
    "않",
    "말고",
    "지 마",
    "지마",
    "금지",
    "없이",
];

/// Words that say nothing about what a rule is about.
#[rustfmt::skip]
const FILLERS: &[&str] = &[
    "a", "an", "the", "this", "that", "these", "those", "it", "its", "is", "are", "was", "be",
    "been", "to", "of", "in", "on", "at", "by", "for", "from", "with", "as", "and", "or", "so",
    "if", "then", "when", "you", "your", "i", "i'm", "me", "my", "we", "our", "they", "them",
    "do", "does", "did", "done", "have", "has", "had", "can", "could", "would", "should", "will",
    "just", "please", "pls", "also", "too", "very", "really", "always", "again", "now", "still",
    "there", "here", "what", "which", "why", "how", "all", "any", "every", "each", "some", "more",
    "use", "uses", "using", "used", "make", "sure", "want", "need", "like", "get", "keep", "said", "told",
    "must", "ever", "ok", "okay", "yes", "hey", "one", "thing", "things", "way", "time", "up",
    "je", "in", "na", "za", "se", "si", "da", "ki", "so", "sem", "ali", "pa", "vedno", "spet",
    "der", "die", "das", "den", "dem", "ein", "eine", "einen", "und", "oder", "ist", "sind", "ich",
    "du", "es", "zu", "mit", "von", "im", "auf", "für", "immer", "bitte", "wieder", "doch",
    "le", "la", "les", "un", "une", "des", "de", "du", "et", "ou", "est", "il", "tu", "ce", "que",
    "qui", "dans", "sur", "pour", "toujours", "encore",
    "el", "los", "las", "una", "uno", "y", "o", "es", "en", "que", "con", "por", "para", "lo",
    "siempre", "gli", "i", "e", "che", "per", "di", "del", "della", "sempre", "os", "as", "um",
    "uma", "do", "em", "het", "een", "van", "en", "ik", "je", "altijd", "op", "te",
    "w", "z", "i", "to", "się", "jest", "zawsze", "v", "a", "je", "vždy", "u", "i", "uvijek",
    "и", "в", "на", "с", "это", "я", "ты", "всегда", "что", "як", "що", "це", "завжди", "у", "і",
    "ve", "bir", "bu", "her", "zaman", "och", "att", "det", "som", "en", "ett", "jag", "du", "är",
    "og", "at", "er", "jeg", "alltid", "altid",
];

static SKIPPED: LazyLock<HashSet<&str>> = LazyLock::new(|| FILLERS.iter().copied().collect());
pub(super) static NEGATING: LazyLock<HashSet<&str>> =
    LazyLock::new(|| NOT.iter().copied().collect());

/// Lower case with straight apostrophes and one space between words.
pub(super) fn plain(text: &str) -> String {
    let lower = text.to_lowercase().replace(['’', '‘', 'ʼ', '`'], "'");
    lower.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether the script of `c` puts no space between words.
fn unspaced(c: char) -> bool {
    matches!(u32::from(c),
        0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF
        | 0x20000..=0x2FFFF | 0x0E00..=0x0EFF | 0x1000..=0x109F | 0x1780..=0x17FF)
}

fn hangul(c: char) -> bool {
    matches!(u32::from(c), 0xAC00..=0xD7AF)
}

/// Whether `text` begins with `phrase` as whole words.
fn begins(text: &str, phrase: &str) -> bool {
    text.strip_prefix(phrase).is_some_and(|rest| {
        phrase.ends_with('\'') || rest.chars().next().is_none_or(|c| !c.is_alphanumeric())
    })
}

/// Whether `text` holds `phrase` as whole words.
fn holds(text: &str, phrase: &str) -> bool {
    text.match_indices(phrase).any(|(at, _)| {
        text[..at]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric())
            && begins(&text[at..], phrase)
    })
}

/// The longest message that may be a correction: people correct in a line or two.
const SHORT: usize = 600;

/// Whether a message reads like a correction: short, and it begins as one does ("No, ...", "Stop
/// ...", "I said ..."), or says so in its first words.
pub(super) fn corrects(text: &str) -> bool {
    if text.len() > SHORT {
        return false;
    }
    let text = plain(text);
    let text = text.trim_start_matches(|c: char| !c.is_alphanumeric());
    STARTS
        .iter()
        .flat_map(|language| language.iter())
        .any(|phrase| begins(text, phrase))
        || STARTS_UNSPACED
            .iter()
            .any(|phrase| text.starts_with(phrase))
}

/// Whether a sentence says how to work, whatever else it says.
pub(super) fn rules(sentence: &str) -> bool {
    let text = plain(sentence);
    RULES.iter().any(|phrase| holds(&text, phrase))
        || RULES_UNSPACED.iter().any(|phrase| text.contains(phrase))
}

/// The sentences and lines of `text`. A full stop inside a name ("tb2.sh", "1.2") ends none.
pub(super) fn sentences(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    for line in text.lines() {
        let mut start = 0;
        let mut marks = line.char_indices().peekable();
        while let Some((at, mark)) = marks.next() {
            let next = marks.peek().map(|(_, next)| *next);
            let ends = match mark {
                '。' | '！' | '？' | '；' => true,
                '.' | '!' | '?' | ';' => next.is_none_or(char::is_whitespace),
                _ => false,
            };
            if ends {
                let end = at + mark.len_utf8();
                found.push(&line[start..end]);
                start = end;
            }
        }
        found.push(&line[start..]);
    }
    found
        .into_iter()
        .map(str::trim)
        .filter(|sentence| !sentence.is_empty())
        .collect()
}

/// What a sentence is about: the beginnings of its telling words, each with whether it is to be
/// done (`true`) or not.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Sense {
    marks: BTreeSet<(String, bool)>,
}

impl Sense {
    pub(super) fn of(sentence: &str) -> Sense {
        let text = plain(sentence);
        let mut marks = BTreeSet::new();
        for clause in clauses(&text) {
            let mut wanted = !NOT_UNSPACED.iter().any(|mark| clause.contains(mark));
            let words: Vec<&str> = clause
                .split(|c: char| !(c.is_alphanumeric() || c == '\''))
                .filter(|word| !word.is_empty())
                .collect();
            for (at, word) in words.iter().enumerate() {
                let bare = word.trim_matches('\'');
                let after = |other: &str| at > 0 && words[at - 1] == other;
                if (*word == "instead" && words.get(at + 1) == Some(&"of"))
                    || (*word == "than" && after("rather"))
                    || NEGATING.contains(bare)
                {
                    wanted = false;
                } else if let Some(verb) = word.strip_prefix("n'") {
                    // French writes it onto the verb: n'utilise.
                    wanted = false;
                    put(&mut marks, verb, wanted);
                } else if BUT.contains(&bare) {
                    wanted = true;
                } else {
                    put(&mut marks, bare, wanted);
                }
            }
        }
        Sense { marks }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.marks.is_empty()
    }

    fn about(&self) -> BTreeSet<&str> {
        self.marks.iter().map(|(word, _)| word.as_str()).collect()
    }

    /// The words themselves, whether to be done or not.
    pub(super) fn words(&self) -> impl Iterator<Item = &str> {
        self.about().into_iter()
    }

    /// How many of the words of both are in both, 0 to 1.
    fn shared(&self, other: &Sense) -> f32 {
        let (one, two) = (self.about(), other.about());
        let both = one.intersection(&two).count();
        let all = one.union(&two).count();
        if all == 0 {
            0.0
        } else {
            both as f32 / all as f32
        }
    }

    /// The same, for words that also say the same: do it, or do not.
    fn agreed(&self, other: &Sense) -> f32 {
        let both = self.marks.intersection(&other.marks).count();
        let all = self.marks.union(&other.marks).count();
        if all == 0 {
            0.0
        } else {
            both as f32 / all as f32
        }
    }

    /// Whether two rules say the same, in other words or another order.
    pub(super) fn same(&self, other: &Sense) -> bool {
        self.agreed(other) >= 0.6
    }

    /// Whether two rules are about the same and say the opposite of it.
    pub(super) fn opposite(&self, other: &Sense) -> bool {
        self.shared(other) >= 0.6 && self.agreed(other) <= 0.25
    }

    /// Whether `other` says all that this says, and perhaps more.
    pub(super) fn within(&self, other: &Sense) -> bool {
        let said = self.marks.intersection(&other.marks).count();
        !self.marks.is_empty() && said * 5 >= self.marks.len() * 4
    }
}

/// The parts of a sentence between its commas. A full stop inside a name parts nothing.
pub(super) fn clauses(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    let mut start = 0;
    let mut marks = text.char_indices().peekable();
    while let Some((at, mark)) = marks.next() {
        let next = marks.peek().map(|(_, next)| *next);
        let parts = match mark {
            ',' | ';' | '(' | ')' | '!' | '?' | '，' | '。' | '、' | '；' | '！' | '？' => {
                true
            }
            '.' | ':' => next.is_none_or(char::is_whitespace),
            _ => false,
        };
        if parts {
            found.push(&text[start..at]);
            start = at + mark.len_utf8();
        }
    }
    found.push(&text[start..]);
    found
}

fn put(marks: &mut BTreeSet<(String, bool)>, word: &str, wanted: bool) {
    if word.chars().any(unspaced) {
        // Two characters at a time, the nearest thing to a word there.
        let run: Vec<char> = word.chars().collect();
        if run.len() == 1 {
            marks.insert((word.to_owned(), wanted));
        }
        for pair in run.windows(2) {
            marks.insert((pair.iter().collect(), wanted));
        }
        return;
    }
    if word.is_empty() || SKIPPED.contains(word) {
        return;
    }
    marks.insert((stem(word), wanted));
}

/// The beginning of a word, so that commit, commits and committed are one.
fn stem(word: &str) -> String {
    let long = word.chars().count();
    let word = if long >= 5
        && ["shes", "ches", "xes", "sses"]
            .iter()
            .any(|end| word.ends_with(end))
    {
        &word[..word.len() - 2]
    } else if long >= 4 && word.ends_with('s') && !word.ends_with("ss") {
        &word[..word.len() - 1]
    } else {
        word
    };
    let most = if word.chars().any(hangul) { 2 } else { 5 };
    word.chars().take(most).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_correction_is_told_in_the_languages_people_write() {
        for (language, corrections, others) in [
            (
                "English",
                vec![
                    "No, use pnpm.",
                    "not like that, keep it short",
                    "Don’t add comments",
                    "STOP using em dashes",
                    "I said no emojis!!",
                    "again: run the tests first",
                    "... never commit to main",
                    "From now on, answer in one line",
                    "why did you change the lockfile",
                ],
                vec![
                    "Add a settings page",
                    "Notebook support would be nice",
                    "nobody reads this list",
                    "Stopwatch in the header",
                    "The build fails on Windows",
                    "Can you look at the error?",
                ],
            ),
            (
                "Slovenian",
                vec![
                    "Ne, uporabi pnpm.",
                    "Nikoli ne dodajaj emojijev",
                    "Spet si pozabil teste",
                    "rekel sem brez animacij",
                ],
                vec![
                    "Nekaj ne dela na tej strani",
                    "Dodaj nov gumb",
                    "Nehote sem zbrisal datoteko",
                ],
            ),
            (
                "German",
                vec![
                    "Nein, nicht so.",
                    "Kein Kommentar im Code",
                    "schon wieder npm",
                    "Ich habe gesagt: kurz",
                ],
                vec![
                    "Neue Seite für Einstellungen",
                    "Niederlande in die Liste",
                    "Füge einen Knopf hinzu",
                ],
            ),
            (
                "French",
                vec![
                    "Non, pas comme ça",
                    "N'utilise pas npm",
                    "J’ai dit court",
                    "toujours lancer les tests",
                ],
                vec![
                    "Nouvelle page de réglages",
                    "Passe en revue ce fichier",
                    "Ajoute un bouton",
                ],
            ),
            (
                "Spanish",
                vec![
                    "No, usa pnpm",
                    "Nunca hagas push",
                    "Otra vez lo mismo",
                    "ya te dije que no",
                ],
                vec![
                    "Nota en el pie de página",
                    "Para el menú, añade un botón",
                    "Agrega una página",
                ],
            ),
            (
                "Italian",
                vec![
                    "No, usa pnpm",
                    "Non usare npm",
                    "ti ho detto di no",
                    "sempre in italiano",
                ],
                vec![
                    "Nota nel piè di pagina",
                    "Aggiungi un pulsante",
                    "Maiuscole nel titolo",
                ],
            ),
            (
                "Portuguese",
                vec!["Não, use pnpm", "nunca faça push", "eu disse curto"],
                vec!["Nova página", "Adicione um botão"],
            ),
            (
                "Dutch",
                vec!["Nee, gebruik pnpm", "Geen emoji", "ik zei toch kort"],
                vec!["Nieuwe pagina", "Voeg een knop toe"],
            ),
            (
                "Polish",
                vec![
                    "Nie, użyj pnpm",
                    "Zawsze uruchamiaj testy",
                    "mówiłem krótko",
                ],
                vec!["Niebieski przycisk", "Dodaj stronę"],
            ),
            (
                "Czech",
                vec!["Ne, použij pnpm", "Nikdy nepushuj", "říkal jsem krátce"],
                vec!["Nová stránka", "Přidej tlačítko"],
            ),
            (
                "Croatian",
                vec!["Nemoj koristiti npm", "Uvijek pokreni testove", "opet isto"],
                vec!["Nova stranica", "Dodaj gumb"],
            ),
            (
                "Russian",
                vec![
                    "Нет, используй pnpm",
                    "Не так",
                    "Я же сказал коротко",
                    "опять эмодзи",
                ],
                vec!["Новая страница", "Добавь кнопку", "Небольшая правка"],
            ),
            (
                "Ukrainian",
                vec!["Ні, використовуй pnpm", "Ніколи не пуш", "я казав коротко"],
                vec!["Нова сторінка", "Додай кнопку"],
            ),
            (
                "Turkish",
                vec!["Hayır, pnpm kullan", "Asla push yapma", "yine aynı"],
                vec!["Yeni sayfa ekle", "Durum çubuğu"],
            ),
            (
                "Swedish",
                vec!["Nej, använd pnpm", "Aldrig emoji", "jag sa kort"],
                vec!["Ny sida", "Lägg till en knapp"],
            ),
            (
                "Chinese",
                vec!["不要用 npm", "别加注释", "我说过要简短", "总是先跑测试"],
                vec!["添加一个设置页面", "修复登录"],
            ),
            (
                "Japanese",
                vec![
                    "いや、pnpmを使って",
                    "違う、もっと短く",
                    "必ずテストを実行して",
                ],
                vec!["設定ページを追加", "ログインを直して"],
            ),
            (
                "Korean",
                vec!["아니, pnpm을 써", "절대 푸시하지 마", "항상 테스트를 먼저"],
                vec!["설정 페이지 추가", "로그인 고쳐줘"],
            ),
        ] {
            for text in corrections {
                assert!(corrects(text), "{language}: {text}");
            }
            for text in others {
                assert!(!corrects(text), "{language}: {text}");
            }
        }
        assert!(
            !corrects(&format!("No. {}", "word ".repeat(200))),
            "too long"
        );
    }

    #[test]
    fn a_rule_is_heard_in_the_middle_of_a_message() {
        for text in [
            "The page looks good, but never use a serif there",
            "ok. from now on write commits in English",
            "Bitte immer zuerst die Tests",
            "Lepo, ampak vedno poženi teste",
            "这个不错，但是以后不要用表情",
        ] {
            assert!(rules(text), "{text}");
        }
        for text in [
            "Add a page for the settings",
            "The menu does something else",
            "Nevertheless fine",
        ] {
            assert!(!rules(text), "{text}");
        }
    }

    #[test]
    fn sentences_end_where_people_end_them() {
        assert_eq!(
            sentences("Run tb2.sh first. Then v1.2!  Ok?\n- a list\n\n不要。用 pnpm"),
            [
                "Run tb2.sh first.",
                "Then v1.2!",
                "Ok?",
                "- a list",
                "不要。",
                "用 pnpm"
            ]
        );
        assert!(sentences(" \n ").is_empty());
    }

    #[test]
    fn the_same_rule_is_the_same_in_other_words() {
        let same = |one: &str, two: &str| Sense::of(one).same(&Sense::of(two));
        for (one, two) in [
            ("Use pnpm, never npm.", "Always use pnpm instead of npm."),
            ("Use pnpm, never npm.", "Don't use npm, use pnpm"),
            ("Never use em dashes.", "No em dashes"),
            ("Never use em dashes.", "Avoid em-dashes"),
            (
                "Run the tests before you commit.",
                "Always run tests before committing.",
            ),
            ("Vedno uporabi pnpm.", "Uporabljaj pnpm"),
            ("Benutze pnpm statt npm", "Kein npm, pnpm"),
            ("不要使用表情符号", "不要用表情符号"),
        ] {
            assert!(same(one, two), "{one} / {two}");
            assert!(same(two, one), "{two} / {one}");
        }
        for (one, two) in [
            ("Use pnpm, never npm.", "Use npm, never pnpm."),
            ("Always use tabs.", "Never use tabs."),
            (
                "Run the tests before you commit.",
                "Write the commit message in English.",
            ),
            ("Never use em dashes.", "Never use emojis."),
        ] {
            assert!(!same(one, two), "{one} / {two}");
        }
        assert!(!same("", ""), "nothing is the same as nothing");
    }

    #[test]
    fn two_that_say_the_opposite_are_found() {
        let opposite = |one: &str, two: &str| Sense::of(one).opposite(&Sense::of(two));
        for (one, two) in [
            ("Use tabs, not spaces.", "Use spaces, not tabs."),
            ("Always use tabs.", "Never use tabs."),
            (
                "Write comments in the code.",
                "Do not write comments in the code.",
            ),
            ("Commit after every step.", "Don't commit after every step."),
        ] {
            assert!(opposite(one, two), "{one} / {two}");
            assert!(opposite(two, one), "{two} / {one}");
        }
        for (one, two) in [
            ("Use pnpm, never npm.", "Always use pnpm instead of npm."),
            ("Never use em dashes.", "Always run the tests."),
            ("Never push to main.", "Never commit to main."),
        ] {
            assert!(!opposite(one, two), "{one} / {two}");
        }
    }

    #[test]
    fn a_rule_that_is_part_of_a_longer_one_is_there_already() {
        let within = |one: &str, two: &str| Sense::of(one).within(&Sense::of(two));
        assert!(within(
            "Never use em dashes.",
            "Be short. Do not use em dashes or emojis anywhere"
        ));
        assert!(!within(
            "Never use em dashes, emojis or exclamation marks.",
            "No em dashes"
        ));
        assert!(!within("Use tabs.", "Never use tabs"));
        assert!(!within("", "Never use tabs"));
    }
}
