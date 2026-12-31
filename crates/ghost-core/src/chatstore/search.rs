//! Literal, bounded search of metadata and the profile's completed-message index.
use std::collections::HashMap;
use std::time::Instant;

use ghost_protocol::search::{ChatSearchHit, ProjectSearchHit, SearchResults};
use rusqlite::{Connection, OptionalExtension, params};

use crate::project_env::Masker;
use crate::session::shown_around;

/// The words of a search as the index knows them: its first eight, each the beginning of one.
fn terms(query: &str) -> Vec<String> {
    query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(8)
        .map(|word| word.chars().take(64).collect())
        .collect()
}

/// Quoting individual alphanumeric tokens makes FTS operators ordinary input. Prefix matching
/// keeps incremental search useful without passing caller syntax to the FTS parser.
fn expression(terms: &[String]) -> String {
    terms
        .iter()
        .map(|word| format!("\"{word}\"*"))
        .collect::<Vec<_>>()
        .join(" AND ")
}

pub(crate) fn execute(
    conn: &Connection,
    query: &str,
    include_archived: bool,
) -> rusqlite::Result<SearchResults> {
    let literal = query.trim();
    let terms = expression(&terms(literal));
    let mut projects = conn.prepare_cached(
        "SELECT id,substr(name,1,160) FROM projects WHERE deleted=0 AND loose=0
         AND (?1='' OR instr(lower(name),lower(?1))>0) ORDER BY updated_at DESC,id LIMIT 20",
    )?;
    let projects = projects
        .query_map([literal], |row| {
            Ok(ProjectSearchHit {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut statement = conn.prepare_cached(
        "SELECT c.id,substr(COALESCE(c.title,'New chat'),1,180),substr(p.name,1,160),c.archived
         FROM chats c JOIN projects p ON p.id=c.project_id
         WHERE c.deleted=0 AND p.deleted=0 AND (?2 OR c.archived=0)
         AND (?1='' OR instr(lower(COALESCE(c.title,'')),lower(?1))>0
              OR instr(lower(p.name),lower(?1))>0 OR instr(lower(COALESCE(c.active_agent,'')),lower(?1))>0)
         ORDER BY c.updated_at DESC,c.id LIMIT 40",
    )?;
    let mut chats = statement
        .query_map(params![literal, include_archived], |row| {
            Ok(ChatSearchHit {
                id: row.get(0)?,
                title: row.get(1)?,
                project: row.get(2)?,
                archived: row.get(3)?,
                snippet: None,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !terms.is_empty() {
        let mut statement = conn.prepare_cached(
            "SELECT c.id,substr(COALESCE(c.title,'New chat'),1,180),substr(p.name,1,160),c.archived,
             snippet(message_fts,2,'','','…',24)
             FROM message_fts JOIN chats c ON c.id=message_fts.chat_id
             JOIN projects p ON p.id=c.project_id WHERE message_fts MATCH ?1
             AND c.deleted=0 AND p.deleted=0 AND (?2 OR c.archived=0)
             ORDER BY rank LIMIT 80",
        )?;
        let rows = statement.query_map(params![terms, include_archived], |row| {
            Ok(ChatSearchHit {
                id: row.get(0)?,
                title: row.get(1)?,
                project: row.get(2)?,
                archived: row.get(3)?,
                snippet: Some(row.get::<_, String>(4)?.chars().take(240).collect()),
            })
        })?;
        for row in rows {
            let hit = row?;
            if let Some(existing) = chats.iter_mut().find(|chat| chat.id == hit.id) {
                if existing.snippet.is_none() {
                    existing.snippet = hit.snippet;
                }
            } else if chats.len() < 40 {
                chats.push(hit);
            }
        }
    }
    Ok(SearchResults { chats, projects })
}

/// What a search for who asks from outside found ([`execute_outside`]).
#[derive(Debug, Default)]
pub(crate) struct FoundOutside {
    pub(crate) chats: Vec<ChatSearchHit>,
    /// More chats have the words than were asked for.
    pub(crate) more: bool,
    /// Everything was looked through, and not only what there was time for.
    pub(crate) whole: bool,
}

/// How many bytes short of its limit a message in the index counts as cut.
const NEARLY: usize = 4;
/// The longest message the index may show a part of itself: it takes minutes over a long one that
/// has a word often.
const INDEX_SHOWS: usize = 16 * 1024;

/// The chats of `maskers`' projects that have every word of `query` in their title or in one
/// message, at most `most`, until `until`. The words are looked for in the text with the project's
/// secrets cut out of it, so a message that has them only with a secret's help is not found, not
/// shown and not counted: a search is a question that can be asked a thousand times.
pub(crate) fn execute_outside(
    conn: &Connection,
    query: &str,
    maskers: &HashMap<String, Masker>,
    most: usize,
    until: Instant,
) -> rusqlite::Result<FoundOutside> {
    let terms: Vec<String> = terms(query)
        .iter()
        .map(|term| term.to_lowercase())
        .collect();
    let mut found = FoundOutside {
        whole: true,
        ..FoundOutside::default()
    };
    if terms.is_empty() {
        return Ok(found);
    }
    let projects = serde_json::json!(maskers.keys().collect::<Vec<_>>()).to_string();
    let hidden =
        |project: &str, text: &str| maskers.get(project).and_then(|known| known.cut_out(text));
    let titled = |project: &str, title: String| {
        let title = maskers
            .get(project)
            .and_then(|known| known.mask(&title))
            .unwrap_or(title);
        title.chars().take(180).collect::<String>()
    };
    let mut titles = conn.prepare_cached(
        "SELECT c.id,COALESCE(c.title,'New chat'),substr(p.name,1,160),c.archived,c.project_id
         FROM chats c JOIN projects p ON p.id=c.project_id
         WHERE c.deleted=0 AND p.deleted=0 AND c.project_id IN (SELECT value FROM json_each(?1))
         ORDER BY c.archived,c.updated_at DESC,c.id",
    )?;
    let mut rows = titles.query([&projects])?;
    while let Some(row) = rows.next()? {
        let (title, name, project): (String, String, String) =
            (row.get(1)?, row.get(2)?, row.get(4)?);
        let line = hidden(&project, &title).unwrap_or_else(|| title.clone());
        if first_of(&format!("{line} {name}"), &terms).is_none() {
            continue;
        }
        if found.chats.len() == most {
            found.more = true;
            break;
        }
        found.chats.push(ChatSearchHit {
            id: row.get(0)?,
            title: titled(&project, title),
            project: name,
            archived: row.get(3)?,
            snippet: None,
        });
    }
    // The best first, and each read only when its turn comes: a message can be long, and there
    // can be thousands.
    let expression = expression(&terms);
    let ranked = conn
        .prepare_cached("SELECT rowid FROM message_fts WHERE message_fts MATCH ?1 ORDER BY rank")?
        .query_map([&expression], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;
    let mut whose = conn.prepare_cached(
        "SELECT c.id,COALESCE(c.title,'New chat'),substr(p.name,1,160),c.archived,c.project_id
         FROM message_fts f JOIN chats c ON c.id=f.chat_id JOIN projects p ON p.id=c.project_id
         WHERE f.rowid=?1 AND c.deleted=0 AND p.deleted=0",
    )?;
    let mut said = conn.prepare_cached("SELECT text FROM message_fts WHERE rowid=?1")?;
    let mut shown = conn.prepare_cached(
        "SELECT snippet(message_fts,2,'','','…',24) FROM message_fts
         WHERE message_fts MATCH ?1 AND rowid=?2",
    )?;
    for message in ranked {
        if Instant::now() > until {
            found.whole = false;
            break;
        }
        let chat = whose
            .query_row([message], |row| {
                let project: String = row.get(4)?;
                let title = titled(&project, row.get(1)?);
                Ok((
                    ChatSearchHit {
                        id: row.get(0)?,
                        title,
                        project: row.get(2)?,
                        archived: row.get(3)?,
                        snippet: None,
                    },
                    project,
                ))
            })
            .optional()?;
        let Some((mut chat, project)) = chat else {
            continue;
        };
        let known = found.chats.iter().position(|listed| listed.id == chat.id);
        if !maskers.contains_key(&project)
            || known.is_some_and(|known| found.chats[known].snippet.is_some())
            || (known.is_none() && found.more)
        {
            continue;
        }
        let text: String = said.query_row([message], |row| row.get(0))?;
        let snippet = match around_words(&text, &terms, |text| hidden(&project, text)) {
            Around::Words(snippet) => snippet,
            Around::Hidden => continue,
            // The index reads some words more kindly, "crème" as "creme".
            Around::Elsewhere if text.len() <= INDEX_SHOWS => one_line(
                &shown.query_row(params![expression, message], |row| row.get::<_, String>(0))?,
            ),
            Around::Elsewhere => one_line(&shown_around(&text, 0)),
        };
        match known {
            Some(known) => found.chats[known].snippet = Some(snippet),
            None if found.chats.len() == most => found.more = true,
            None => {
                chat.snippet = Some(snippet);
                found.chats.push(chat);
            }
        }
    }
    Ok(found)
}

/// Where in `text` a word begins that begins with one of `terms`, the first there is, when every one
/// of them begins a word outside of what was cut out of it.
fn first_of(text: &str, terms: &[String]) -> Option<usize> {
    let mut missing: Vec<&str> = terms.iter().map(String::as_str).collect();
    let (mut first, mut at) = (None, 0);
    for (index, piece) in text.split('\0').enumerate() {
        if index % 2 == 0 {
            let mut begins = at;
            for word in piece.split(|c: char| !c.is_alphanumeric()) {
                let folded = word.to_lowercase();
                if terms.iter().any(|term| folded.starts_with(term.as_str())) {
                    first = first.or(Some(begins));
                    missing.retain(|term| !folded.starts_with(term));
                    if missing.is_empty() {
                        return first;
                    }
                }
                // What parts two words here is one letter, of however many bytes.
                begins += word.len();
                begins += text[begins..].chars().next().map_or(0, char::len_utf8);
            }
        }
        at += piece.len() + 1;
    }
    None
}

/// What of a message is shown around the words it was found by.
enum Around {
    Words(String),
    /// It has them only in what is hidden: it was not found.
    Hidden,
    /// Nothing is hidden, and the words are written in a way only the index knows.
    Elsewhere,
}

fn around_words(text: &str, terms: &[String], hidden: impl Fn(&str) -> Option<String>) -> Around {
    // The index keeps the beginning of a very long message: a secret it was cut in is not known
    // as one, so its last line does not count.
    let limit = super::compact::CompactLimits::STANDARD.fts_bytes;
    let cut = text.len() + NEARLY > limit;
    let text = if cut {
        text.rsplit_once('\n').map_or("", |(whole, _)| whole)
    } else {
        text
    };
    let hidden = hidden(text);
    let Some(first) = first_of(hidden.as_deref().unwrap_or(text), terms) else {
        return if hidden.is_none() && !cut {
            Around::Elsewhere
        } else {
            Around::Hidden
        };
    };
    Around::Words(one_line(&shown_around(
        hidden.as_deref().unwrap_or(text),
        first,
    )))
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    #[test]
    fn literal_fts_search_folds_accents_and_hides_deleted_and_archived_chats() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        db.conn().execute("INSERT INTO message_fts(chat_id,message_id,text) VALUES(?1,'m','Crème brûlée render pipeline')",[&chat]).expect("message");
        let result = execute(db.conn(), "creme", false).expect("search");
        assert_eq!(result.chats[0].id, chat);
        assert!(
            result.chats[0]
                .snippet
                .as_ref()
                .expect("snippet")
                .contains("Crème")
        );
        assert!(
            execute(db.conn(), "\" OR * : (", false)
                .expect("literal")
                .chats
                .is_empty()
        );
        db.conn()
            .execute("UPDATE chats SET archived=1 WHERE id=?1", [&chat])
            .expect("archive");
        assert!(
            execute(db.conn(), "render", false)
                .expect("hidden")
                .chats
                .is_empty()
        );
        assert_eq!(
            execute(db.conn(), "render", true)
                .expect("archive search")
                .chats
                .len(),
            1
        );
        db.conn()
            .execute("UPDATE chats SET deleted=1 WHERE id=?1", [&chat])
            .expect("delete");
        assert!(
            execute(db.conn(), "render", true)
                .expect("deleted")
                .chats
                .is_empty()
        );
    }

    fn index(db: &TestDb, chat: &str, message: &str, text: &str) {
        db.conn()
            .execute(
                "INSERT INTO message_fts(chat_id,message_id,text) VALUES(?1,?2,?3)",
                params![chat, message, text],
            )
            .expect("index");
    }

    fn project_of(db: &TestDb, chat: &str) -> String {
        db.conn()
            .query_row("SELECT project_id FROM chats WHERE id=?1", [chat], |row| {
                row.get(0)
            })
            .expect("project")
    }

    #[test]
    fn metadata_matches_title_project_and_agent_in_any_case() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        db.conn()
            .execute(
                "UPDATE chats SET title='Fix the Sidebar', active_agent='claude' WHERE id=?1",
                [&chat],
            )
            .expect("title");
        db.conn()
            .execute(
                "UPDATE projects SET name='Aurora App' WHERE id=?1",
                [project_of(&db, &chat)],
            )
            .expect("project name");
        for query in ["sidebar", "AURORA", "Claude"] {
            let result = execute(db.conn(), query, false).expect("search");
            assert_eq!(result.chats.len(), 1, "{query}");
            assert_eq!(result.chats[0].id, chat, "{query}");
            assert!(result.chats[0].snippet.is_none(), "{query}");
        }
        let projects = execute(db.conn(), "aurora", false)
            .expect("projects")
            .projects;
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].name, "Aurora App");
    }

    #[test]
    fn an_empty_query_lists_recent_chats_newest_first() {
        let db = TestDb::new();
        let older = db.chat("/older");
        let newer = db.chat("/newer");
        for (chat, at) in [(&older, 10), (&newer, 20)] {
            db.conn()
                .execute(
                    "UPDATE chats SET updated_at=?2 WHERE id=?1",
                    params![chat, at],
                )
                .expect("updated");
        }
        let result = execute(db.conn(), "   ", false).expect("empty");
        let ids: Vec<&str> = result.chats.iter().map(|chat| chat.id.as_str()).collect();
        assert_eq!(ids, [newer.as_str(), older.as_str()]);
        assert!(!result.projects.is_empty());
    }

    #[test]
    fn message_search_matches_prefixes_and_requires_every_word() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        index(&db, &chat, "m1", "The render pipeline stalls on resize");
        for query in ["rend", "render resize", "PIPE stall"] {
            let result = execute(db.conn(), query, false).expect("search");
            assert_eq!(result.chats.len(), 1, "{query}");
            assert!(result.chats[0].snippet.is_some(), "{query}");
        }
        assert!(
            execute(db.conn(), "render banana", false)
                .expect("no match")
                .chats
                .is_empty()
        );
    }

    #[test]
    fn a_chat_matching_both_ways_appears_once_with_its_snippet() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        db.conn()
            .execute("UPDATE chats SET title='Render fixes' WHERE id=?1", [&chat])
            .expect("title");
        index(&db, &chat, "m1", "the render pipeline");
        index(&db, &chat, "m2", "render again");
        let result = execute(db.conn(), "render", false).expect("search");
        assert_eq!(result.chats.len(), 1);
        assert!(
            result.chats[0]
                .snippet
                .as_deref()
                .is_some_and(|snippet| snippet.contains("render"))
        );
    }

    #[test]
    fn chats_of_a_deleted_project_are_hidden_everywhere() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        db.conn()
            .execute("UPDATE chats SET title='Render fixes' WHERE id=?1", [&chat])
            .expect("title");
        index(&db, &chat, "m1", "render pipeline");
        db.conn()
            .execute(
                "UPDATE projects SET deleted=1 WHERE id=?1",
                [project_of(&db, &chat)],
            )
            .expect("delete project");
        let result = execute(db.conn(), "render", true).expect("search");
        assert!(result.chats.is_empty());
        assert!(
            execute(db.conn(), "", true)
                .expect("all")
                .projects
                .is_empty()
        );
    }

    /// A secret's value, built at run time so no scanner takes it for a real credential.
    fn secret() -> String {
        ["quiet", "harbor", "lantern", "tide"].join("")
    }

    fn hiding(value: &str) -> Masker {
        Masker::new(&crate::project_env::ChatEnv::new(
            None,
            vec![crate::project_env::OpenVar {
                name: "HARBOR_KEY".into(),
                secret: true,
                value: Some(value.to_owned().into()),
                updated_at: 0,
            }],
        ))
    }

    fn outside(db: &TestDb, query: &str, maskers: &HashMap<String, Masker>) -> FoundOutside {
        let until = Instant::now() + std::time::Duration::from_secs(60);
        execute_outside(db.conn(), query, maskers, 2, until).expect("a search")
    }

    #[test]
    fn a_search_from_outside_finds_what_is_said_and_only_in_its_projects() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let titled = db.chat("/work");
        let other = db.chat("/other");
        index(&db, &chat, "m1", "The render pipeline\nstalls on resize");
        index(&db, &chat, "m2", "Crème brûlée");
        index(&db, &other, "m1", "The render pipeline of another project");
        db.conn()
            .execute(
                "UPDATE chats SET title='Render fixes', archived=1 WHERE id=?1",
                [&titled],
            )
            .expect("title");
        let mine = HashMap::from([
            (project_of(&db, &chat), Masker::default()),
            (project_of(&db, &titled), Masker::default()),
        ]);
        let found = outside(&db, "render", &mine);
        let ids: Vec<&str> = found.chats.iter().map(|chat| chat.id.as_str()).collect();
        assert_eq!(ids, [titled.as_str(), chat.as_str()]);
        assert!(found.chats[0].archived);
        assert_eq!(
            found.chats[1].snippet.as_deref(),
            Some("The render pipeline stalls on resize"),
            "on one line"
        );
        assert!(found.whole && !found.more);
        assert_eq!(outside(&db, "creme brulee", &mine).chats.len(), 1);
        assert!(outside(&db, "another", &mine).chats.is_empty());
        assert!(outside(&db, "render", &HashMap::new()).chats.is_empty());
        assert!(outside(&db, " .?! ", &mine).chats.is_empty());
        // Only so many, and that there are more.
        for text in ["one resize", "two resize"] {
            let chat = db.chat("/work");
            index(&db, &chat, "m1", text);
        }
        let every: HashMap<String, Masker> = {
            let mut ids = db.conn().prepare("SELECT id FROM projects").expect("ids");
            ids.query_map([], |row| Ok((row.get(0)?, Masker::default())))
                .expect("ids")
                .collect::<rusqlite::Result<_>>()
                .expect("ids")
        };
        let many = outside(&db, "resize", &every);
        assert_eq!(many.chats.len(), 2);
        assert!(many.more);
        // Out of time, it says that it did not look at everything.
        let late = execute_outside(db.conn(), "resize", &every, 2, Instant::now()).expect("late");
        assert!(!late.whole);
    }

    #[test]
    fn a_search_from_outside_never_tells_a_secret_letter_by_letter() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let value = secret();
        let project = HashMap::from([(project_of(&db, &chat), hiding(&value))]);
        for message in 0..5 {
            index(
                &db,
                &chat,
                &format!("m{message}"),
                &format!("Here is the token\nit is {value} and nothing else"),
            );
        }
        db.conn()
            .execute(
                "UPDATE chats SET title=?2 WHERE id=?1",
                params![chat, format!("Rotate {value} now")],
            )
            .expect("title");
        for length in 1..=value.len() {
            for query in [
                value[..length].to_owned(),
                format!("token {}", &value[..length]),
            ] {
                let found = outside(&db, &query, &project);
                // What is found by a letter that begins another word shows no part of the secret.
                for hit in &found.chats {
                    let shown = format!("{} {:?}", hit.title, hit.snippet);
                    assert!(length < 3 && !shown.contains("quiet"), "{query}: {shown}");
                }
                assert!(!found.more, "{query}");
            }
        }
        for query in ["harbor", "HARBOR_KEY", "rotate quiet"] {
            assert!(outside(&db, query, &project).chats.is_empty(), "{query}");
        }
        let found = outside(&db, "nothing else", &project);
        assert_eq!(found.chats[0].title, "Rotate [secret HARBOR_KEY] now");
        assert_eq!(
            found.chats[0].snippet.as_deref(),
            Some("Here is the token it is [secret HARBOR_KEY] and nothing else")
        );
        assert_eq!(outside(&db, "rotate", &project).chats.len(), 1);
    }

    #[test]
    fn a_secret_the_index_cut_in_two_is_not_found_by_its_first_half() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        let value = secret();
        let project = HashMap::from([(project_of(&db, &chat), hiding(&value))]);
        let limit = crate::chatstore::compact::CompactLimits::STANDARD.fts_bytes;
        let half = &value[..12];
        let mut text = "word ".repeat(limit / 5);
        text.truncate(limit - half.len() - 1);
        text.push('\n');
        text.push_str(half);
        assert_eq!(text.len(), limit);
        index(&db, &chat, "m1", &text);
        assert!(outside(&db, half, &project).chats.is_empty());
        assert_eq!(outside(&db, "word", &project).chats.len(), 1);
    }

    #[test]
    fn huge_and_operator_heavy_queries_stay_literal_and_bounded() {
        let db = TestDb::new();
        let chat = db.chat("/work");
        index(&db, &chat, "m1", "render pipeline");
        let long = "r".repeat(10_000);
        assert!(
            execute(db.conn(), &long, false)
                .expect("long")
                .chats
                .is_empty()
        );
        let many = (0..50)
            .map(|i| format!("w{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            execute(db.conn(), &many, false)
                .expect("many")
                .chats
                .is_empty()
        );
        // FTS keywords and column filters are matched as words, never as syntax.
        for query in ["NEAR(render pipeline)", "text:render", "render OR banana"] {
            let result = execute(db.conn(), query, false).expect(query);
            assert!(result.chats.is_empty(), "{query}");
        }
    }
}
