//! Other computers running Ghost that this one can open, as the database keeps them (migration
//! 27, `computers.sql`): what the sidebar draws before a computer has answered. A row holds a
//! name, a hash of the computer's id at the relay, and when it last answered. The key to a
//! computer is never here: its page keeps it, in storage of its own.

use ghost_protocol::Millis;
use rusqlite::{Connection, OptionalExtension, Row, params};

/// The computers one profile may hold.
pub const MAX_COMPUTERS: usize = 16;
/// The longest name kept, in characters; the longest a computer gives itself ([`crate::device`]).
const MAX_NAME: usize = 64;
/// A hash of a computer's relay id, as `ghost_remote::plan::room_tag` writes it.
const TAG_CHARS: usize = 22;

/// Another computer, as it is kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedComputer {
    pub id: String,
    pub tag: String,
    pub name: String,
    pub added_at: Millis,
    /// When it last answered.
    pub seen_at: Option<Millis>,
}

pub(crate) enum Command {
    /// Every computer, in the order the sidebar shows them.
    List,
    /// Adds a computer after the others. One with the same tag is answered as it is kept.
    Add {
        id: String,
        tag: String,
        name: String,
        now: Millis,
    },
    /// A computer answered, with the name it gives itself.
    Seen {
        id: String,
        name: String,
        at: Millis,
    },
    Remove(String),
}

pub(crate) enum Reply {
    Computers(Vec<SavedComputer>),
    Added(SavedComputer),
    /// Whether there was anything to change.
    Changed(bool),
    /// The write was refused, and why, said as it can be shown.
    Refused(String),
}

impl Command {
    pub(crate) fn read_only(&self) -> bool {
        matches!(self, Self::List)
    }

    pub(crate) fn bytes(&self) -> usize {
        256 + match self {
            Self::Add { name, .. } | Self::Seen { name, .. } => name.len(),
            Self::List | Self::Remove(_) => 0,
        }
    }
}

/// A computer's name as a row shows it: another computer wrote it.
pub fn computer_name(name: &str) -> String {
    let name = one_line(name, MAX_NAME);
    if name.is_empty() {
        "Another computer".into()
    } else {
        name
    }
}

/// A name another computer wrote, held to one line of at most `most` characters, without those that
/// draw nothing or turn the text around. Empty when nothing is left of it.
pub fn one_line(text: &str, most: usize) -> String {
    let plain: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !c.is_control() && !unseen(*c))
        .collect();
    let line = plain.split(' ').filter(|word| !word.is_empty());
    let line = line.collect::<Vec<_>>().join(" ");
    let short: String = line.chars().take(most).collect();
    short.trim().into()
}

/// Characters that draw nothing, or change the direction of what follows them.
fn unseen(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
        | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}'
        | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{e0000}'..='\u{e0fff}')
}

pub(crate) fn execute(conn: &Connection, command: Command) -> rusqlite::Result<Reply> {
    match command {
        Command::List => {
            let mut statement = conn.prepare_cached(
                "SELECT id, tag, name, added_at, seen_at FROM computers ORDER BY position, added_at",
            )?;
            let computers = statement
                .query_map([], computer)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Reply::Computers(computers))
        }
        Command::Add { id, tag, name, now } => {
            if tag.len() != TAG_CHARS {
                return Ok(Reply::Refused("This is not a computer's link.".into()));
            }
            if let Some(known) = by_tag(conn, &tag)? {
                return Ok(Reply::Added(known));
            }
            let count: i64 = conn
                .prepare_cached("SELECT COUNT(*) FROM computers")?
                .query_row([], |row| row.get(0))?;
            if usize::try_from(count).is_ok_and(|count| count >= MAX_COMPUTERS) {
                return Ok(Reply::Refused(format!(
                    "Ghost holds {MAX_COMPUTERS} other computers. Remove one to add another."
                )));
            }
            conn.prepare_cached(
                "INSERT INTO computers (id, tag, name, position, added_at, seen_at) VALUES \
                 (?1, ?2, ?3, (SELECT COALESCE(MAX(position), 0) + 1 FROM computers), ?4, ?4)",
            )?
            .execute(params![id, tag, computer_name(&name), now])?;
            by_tag(conn, &tag)?
                .map(Reply::Added)
                .ok_or(rusqlite::Error::QueryReturnedNoRows)
        }
        Command::Seen { id, name, at } => {
            let changed = conn
                .prepare_cached(
                    "UPDATE computers SET name = ?2, seen_at = MAX(COALESCE(seen_at, 0), ?3) \
                     WHERE id = ?1",
                )?
                .execute(params![id, computer_name(&name), at])?;
            Ok(Reply::Changed(changed > 0))
        }
        Command::Remove(id) => {
            let changed = conn
                .prepare_cached("DELETE FROM computers WHERE id = ?1")?
                .execute(params![id])?;
            Ok(Reply::Changed(changed > 0))
        }
    }
}

fn by_tag(conn: &Connection, tag: &str) -> rusqlite::Result<Option<SavedComputer>> {
    conn.prepare_cached("SELECT id, tag, name, added_at, seen_at FROM computers WHERE tag = ?1")?
        .query_row(params![tag], computer)
        .optional()
}

fn computer(row: &Row<'_>) -> rusqlite::Result<SavedComputer> {
    Ok(SavedComputer {
        id: row.get(0)?,
        tag: row.get(1)?,
        name: row.get(2)?,
        added_at: row.get(3)?,
        seen_at: row.get(4)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chatstore::test_support::TestDb;

    fn tag(letter: char) -> String {
        std::iter::repeat_n(letter, TAG_CHARS).collect()
    }

    fn add(db: &TestDb, id: &str, letter: char, name: &str, now: Millis) -> Reply {
        execute(
            db.conn(),
            Command::Add {
                id: id.into(),
                tag: tag(letter),
                name: name.into(),
                now,
            },
        )
        .expect("add")
    }

    fn list(db: &TestDb) -> Vec<SavedComputer> {
        match execute(db.conn(), Command::List).expect("list") {
            Reply::Computers(computers) => computers,
            _ => panic!("not a list"),
        }
    }

    #[test]
    fn computers_keep_the_order_they_were_added_in_and_the_name_they_last_gave() {
        let db = TestDb::new();
        assert!(list(&db).is_empty());
        add(&db, "b", 'b', "studio", 10);
        add(&db, "a", 'a', "server", 20);
        let seen = Command::Seen {
            id: "b".into(),
            name: "studio  two\n".into(),
            at: 30,
        };
        assert!(matches!(
            execute(db.conn(), seen).expect("seen"),
            Reply::Changed(true)
        ));
        // A clock that was set back never makes a computer look older than it was.
        let earlier = Command::Seen {
            id: "a".into(),
            name: "server".into(),
            at: 5,
        };
        execute(db.conn(), earlier).expect("seen");
        let names: Vec<_> = list(&db)
            .into_iter()
            .map(|computer| {
                (
                    computer.id,
                    computer.name,
                    computer.added_at,
                    computer.seen_at,
                )
            })
            .collect();
        assert_eq!(
            names,
            [
                ("b".into(), "studio two".into(), 10, Some(30)),
                ("a".into(), "server".into(), 20, Some(20)),
            ]
        );
    }

    #[test]
    fn a_computer_is_held_once_and_a_removed_one_is_gone() {
        let db = TestDb::new();
        add(&db, "first", 'a', "studio", 10);
        match add(&db, "second", 'a', "other", 20) {
            Reply::Added(known) => assert_eq!(
                (known.id.as_str(), known.name.as_str()),
                ("first", "studio")
            ),
            _ => panic!("not added"),
        }
        assert_eq!(list(&db).len(), 1);
        let removed = execute(db.conn(), Command::Remove("first".into())).expect("remove");
        assert!(matches!(removed, Reply::Changed(true)));
        assert!(list(&db).is_empty());
        let again = execute(db.conn(), Command::Remove("first".into())).expect("remove");
        assert!(matches!(again, Reply::Changed(false)));
        let seen = Command::Seen {
            id: "first".into(),
            name: "studio".into(),
            at: 30,
        };
        // What a page still says of a computer that was removed brings nothing back.
        assert!(matches!(
            execute(db.conn(), seen).expect("seen"),
            Reply::Changed(false)
        ));
        assert!(list(&db).is_empty());
    }

    #[test]
    fn what_is_no_computer_and_what_is_too_many_are_refused() {
        let db = TestDb::new();
        let short = Command::Add {
            id: "x".into(),
            tag: "short".into(),
            name: "studio".into(),
            now: 1,
        };
        assert!(matches!(
            execute(db.conn(), short).expect("add"),
            Reply::Refused(_)
        ));
        for n in 0..MAX_COMPUTERS {
            let letter = char::from(b'a' + u8::try_from(n).expect("few"));
            assert!(matches!(
                add(&db, &format!("c{n}"), letter, "studio", 1),
                Reply::Added(_)
            ));
        }
        assert!(matches!(
            add(&db, "more", 'z', "studio", 1),
            Reply::Refused(_)
        ));
        assert_eq!(list(&db).len(), MAX_COMPUTERS);
    }

    #[test]
    fn a_name_is_one_short_line_that_hides_nothing() {
        assert_eq!(computer_name("  studio \t mac\n"), "studio mac");
        assert_eq!(computer_name("stu\u{202e}dio\u{200b}\u{7}"), "studio");
        assert_eq!(computer_name("\u{200b} \n"), "Another computer");
        assert_eq!(computer_name(""), "Another computer");
        assert_eq!(computer_name(&"é".repeat(200)).chars().count(), MAX_NAME);
        assert_eq!(computer_name("Büro ☕"), "Büro ☕");
    }
}
