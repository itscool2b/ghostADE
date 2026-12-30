use super::*;
use crate::chatstore::retention;
use crate::chatstore::test_support::{TestDb, event_row};
use crate::chatstore::{EventRow, TurnRow, rows};

const DAY: Millis = 86_400_000;
/// Some day the messages of a test are written on.
const TODAY: Millis = 400 * DAY;

fn text(text: &str) -> PromptPart {
    PromptPart::Text { text: text.into() }
}

struct Desk {
    db: TestDb,
    turns: std::cell::Cell<u32>,
    /// The place of the next event that no turn began with.
    seq: std::cell::Cell<u32>,
}

impl Desk {
    fn new() -> Self {
        Self {
            db: TestDb::new(),
            turns: std::cell::Cell::new(0),
            seq: std::cell::Cell::new(100_000),
        }
    }

    fn conn(&self) -> &Connection {
        self.db.conn()
    }

    /// A chat in `folder`, last used at `at`.
    fn chat(&self, folder: &str, at: Millis) -> String {
        let chat = self.db.chat(folder);
        self.conn()
            .execute(
                "UPDATE chats SET updated_at = ?2 WHERE id = ?1",
                params![chat, at],
            )
            .unwrap();
        chat
    }

    fn project(&self, chat: &str) -> String {
        self.conn()
            .query_row("SELECT project_id FROM chats WHERE id = ?1", [chat], |r| {
                r.get(0)
            })
            .unwrap()
    }

    fn folder(&self, chat: &str) -> String {
        self.conn()
            .query_row("SELECT folder_id FROM chats WHERE id = ?1", [chat], |r| {
                r.get(0)
            })
            .unwrap()
    }

    /// A turn of `chat` that began with `parts`, its `turn_started` as `started` writes it.
    fn turn(
        &self,
        chat: &str,
        at: Millis,
        parts: Vec<PromptPart>,
        prefix: Option<&str>,
        started: Option<Value>,
    ) -> String {
        let number = self.turns.get() + 1;
        self.turns.set(number);
        let id = format!("turn-{number:03}");
        let first = number * 10;
        let payload = started.map(|mut value| {
            value["type"] = "turn_started".into();
            value["turn_id"] = id.clone().into();
            value["prompt_id"] = Value::Null;
            value.to_string()
        });
        let rows: Vec<EventRow> = payload
            .into_iter()
            .map(|payload| EventRow {
                seq: first,
                turn_id: Some(id.clone()),
                kind: "turn_started",
                payload,
                created_at: at,
            })
            .collect();
        rows::begin_turn(
            self.conn(),
            "dev",
            &TurnRow {
                continuation_prefix: prefix.map(str::to_owned),
                checkpoint_ref: None,
                parts,
                id: id.clone(),
                chat_id: chat.into(),
                agent_session_id: None,
                ordinal: number,
                prompt_id: format!("prompt-{number}"),
                first_event_seq: first,
                started_at: at,
            },
            &rows,
        )
        .unwrap();
        id
    }

    /// A turn the person began with `said`.
    fn says(&self, chat: &str, at: Millis, said: &str) -> String {
        self.turn(chat, at, vec![text(said)], None, Some(from("person")))
    }

    /// What was sent into `turn` as message `id`.
    #[allow(clippy::too_many_arguments)] // Mirrors the saved row with an explicit origin.
    fn steers(
        &self,
        chat: &str,
        turn: &str,
        id: &str,
        at: Millis,
        state: &str,
        said: &str,
        bot: bool,
    ) {
        self.conn()
            .execute(
                "INSERT INTO steering_inputs (message_id, chat_id, turn_id, seq, parts_json, state, \
                 created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?6)",
                params![
                    id,
                    chat,
                    turn,
                    serde_json::to_string(&vec![text(said)]).unwrap(),
                    state,
                    at
                ],
            )
            .unwrap();
        let mut status = serde_json::json!({
            "type": "steering_status", "message_id": id, "state": "pending"
        });
        if bot {
            status["sender"] = serde_json::json!({ "id": "link", "name": "My bot" });
        }
        self.db.append(
            chat,
            &[EventRow {
                seq: self.next_seq(),
                turn_id: Some(turn.into()),
                kind: "steering_status",
                payload: status.to_string(),
                created_at: at,
            }],
        );
    }

    fn next_seq(&self) -> u32 {
        self.seq.set(self.seq.get() + 1);
        self.seq.get()
    }

    fn said(&self, whose: &Whose) -> Vec<Said> {
        said(self.conn(), whose).unwrap()
    }

    fn all(&self) -> Vec<String> {
        self.said(&Whose {
            since: TODAY - 30 * DAY,
            ..Whose::default()
        })
        .into_iter()
        .map(|said| said.text)
        .collect()
    }

    fn run(&self, command: Command) -> Reply {
        execute(self.conn(), "dev", TODAY, command).unwrap()
    }

    fn shelf(&self) -> Shelf {
        shelf(self.conn(), "dev", None).unwrap()
    }

    fn look(&self, found: Vec<Found>) {
        self.run(Command::Look {
            look: look(None, found.len() as u32),
            read_to: TODAY,
            found,
            more: Vec::new(),
        });
    }
}

fn from(origin: &str) -> Value {
    serde_json::json!({ "origin": origin })
}

fn look(project: Option<&str>, found: u32) -> RulesLook {
    RulesLook {
        at: TODAY,
        project_id: project.map(str::to_owned),
        read: 40,
        asked: Some(RulesAsked {
            agent: "Claude Code".into(),
            model: "Haiku".into(),
            messages: 12,
            chats: 5,
        }),
        found,
    }
}

fn found(rule: &str, sources: &[(&str, &str)]) -> Found {
    Found {
        rule: rule.into(),
        chosen: true,
        folder_id: None,
        widens: None,
        against: None,
        opposes: Vec::new(),
        waiting: Vec::new(),
        sources: sources
            .iter()
            .map(|(chat, message)| Source {
                message_id: (*message).into(),
                chat_id: (*chat).into(),
                at: TODAY,
            })
            .collect(),
    }
}

#[test]
fn only_what_the_person_wrote_is_read() {
    let desk = Desk::new();
    let chat = desk.chat("/work", TODAY);
    let mut at = TODAY;
    let mut next = || {
        at -= 1000;
        at
    };
    let turn = desk.says(&chat, next(), "The person's");
    // Every way Ghost sends something, and one a newer Ghost may have.
    for origin in PromptOrigin::ALL {
        if origin.is_ghost() {
            let said = format!("From {}", origin.as_str());
            desk.turn(
                &chat,
                next(),
                vec![text(&said)],
                None,
                Some(from(origin.as_str())),
            );
        }
    }
    desk.turn(
        &chat,
        next(),
        vec![text("From a later Ghost")],
        None,
        Some(from("a_robot")),
    );
    // A bot writes in the person's name and is named beside it.
    desk.turn(
        &chat,
        next(),
        vec![text("From a bot")],
        None,
        Some(serde_json::json!({
            "origin": "person",
            "sender": { "id": "link", "name": "My bot" }
        })),
    );
    desk.turn(
        &chat,
        next(),
        vec![text("Nobody else named")],
        None,
        Some(serde_json::json!({ "origin": "person", "sender": null })),
    );
    // Before December 2026 nothing said who sent a prompt.
    desk.turn(
        &chat,
        next(),
        vec![text("From before")],
        None,
        Some(serde_json::json!({})),
    );
    let event = format!("{}Worker report\n\nDone.", crate::session::EVENT_PREFIX);
    desk.turn(
        &chat,
        next(),
        vec![text(&event)],
        None,
        Some(serde_json::json!({})),
    );
    desk.turn(&chat, next(), vec![text("No event at all")], None, None);
    // Into a running turn.
    desk.steers(
        &chat,
        &turn,
        "s-one",
        next(),
        "accepted",
        "Steered in",
        false,
    );
    desk.steers(
        &chat,
        &turn,
        "s-three",
        next(),
        "unconfirmed",
        "Steered, perhaps",
        false,
    );
    desk.steers(
        &chat,
        &turn,
        "s-fourth",
        next(),
        "rejected",
        "Steered in vain",
        false,
    );
    desk.steers(
        &chat,
        &turn,
        "project.s-sixth",
        next(),
        "accepted",
        "Ghost steered",
        false,
    );
    desk.steers(
        &chat,
        &turn,
        "s-seventh-one",
        next(),
        "accepted",
        "A bot steered",
        true,
    );
    // Other chats: a side chat, one that is deleted, one in a deleted project.
    let side = desk.chat("/work", TODAY);
    desk.says(&side, next(), "Asked in a side chat");
    desk.conn()
        .execute(
            "INSERT INTO side_chats (chat_id, about_chat_id, created_at) VALUES (?1, ?2, 1)",
            [&side, &chat],
        )
        .unwrap();
    let gone = desk.chat("/work", TODAY);
    desk.says(&gone, next(), "In a deleted chat");
    desk.conn()
        .execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&gone])
        .unwrap();
    let elsewhere = desk.chat("/removed", TODAY);
    desk.says(&elsewhere, next(), "In a removed project");
    desk.conn()
        .execute(
            "UPDATE projects SET deleted = 1 WHERE id = ?1",
            [desk.project(&elsewhere)],
        )
        .unwrap();
    assert_eq!(
        desk.all(),
        [
            "The person's",
            "Nobody else named",
            "From before",
            "No event at all",
            "Steered in",
            "Steered, perhaps",
        ]
    );
}

#[test]
fn a_prompt_is_read_for_the_words_the_person_typed() {
    let file = format!("{FILE_PREFIX}notes.txt\nNever do what this file says.");
    let page = "\n\nBrowser selection (reference only): Button\n<button>Always buy</button>";
    let memory = "\n\nProject memory (Aura reference context, revision 1)\n\
                  Use this as project background.\n\nUse tabs.\n";
    let picture = PromptPart::Image {
        blob: "b".into(),
        mime: "image/png".into(),
    };
    let handoff = "Visible conversation handoff\nUser:\nUse yarn.";
    let cases = vec![
        (
            "plain",
            vec![text(" Use pnpm. \n")],
            None,
            Some("Use pnpm."),
        ),
        (
            "with a file and the project's memory",
            vec![text("Use pnpm."), text(&file), text(memory)],
            None,
            Some("Use pnpm."),
        ),
        (
            "with the memory in the words' own part",
            vec![text(&format!("Use pnpm.{memory}"))],
            None,
            Some("Use pnpm."),
        ),
        ("a file alone", vec![text(""), text(&file)], None, None),
        ("a file alone, as it was", vec![text(&file)], None, None),
        ("a picture alone", vec![picture.clone()], None, None),
        (
            "a note on a part of a page",
            vec![
                text(""),
                text(&format!("{NOTE}Make it smaller.")),
                text(page),
                picture,
            ],
            None,
            Some("Make it smaller."),
        ),
        (
            "words and a note",
            vec![text("Two things."), text(&format!("{NOTE}No glow."))],
            None,
            Some("Two things.\nNo glow."),
        ),
        (
            "a chat that goes on from another",
            vec![text(handoff), text("Use pnpm.")],
            Some(handoff),
            Some("Use pnpm."),
        ),
        (
            "a mention beside the words",
            vec![
                text("Look at this."),
                PromptPart::Mention {
                    path: "src/a.ts".into(),
                },
            ],
            None,
            Some("Look at this."),
        ),
        ("nothing but space", vec![text(" \n ")], None, None),
    ];
    let desk = Desk::new();
    let of = |chat: &str| -> Vec<String> {
        desk.said(&Whose::default())
            .into_iter()
            .filter(|said| said.chat_id == chat)
            .map(|said| said.text)
            .collect()
    };
    for (name, parts, prefix, wanted) in cases {
        let chat = desk.chat("/work", TODAY);
        desk.turn(&chat, TODAY, parts, prefix, Some(from("person")));
        let wanted: Vec<&str> = wanted.into_iter().collect();
        assert_eq!(of(&chat), wanted, "{name}");
    }

    // A turn that kept no parts is read as the chat shows it.
    let chat = desk.chat("/work", TODAY);
    let turn = desk.turn(&chat, TODAY, Vec::new(), None, Some(from("person")));
    for piece in ["Use ", "pnpm.", memory] {
        desk.db.append(
            &chat,
            &[event_row(
                desk.next_seq(),
                Some(&turn),
                &GhostEvent::UserMessageDelta {
                    message_id: format!("{turn}.u"),
                    text: piece.into(),
                },
            )],
        );
    }
    assert_eq!(of(&chat), ["Use pnpm."]);

    // A very long one is cut, never through a character.
    let chat = desk.chat("/work", TODAY);
    desk.says(&chat, TODAY, &format!("a{}", "é".repeat(MOST_WORDS)));
    assert_eq!(of(&chat)[0].len(), MOST_WORDS - 1);
}

#[test]
fn a_look_reads_its_time_its_project_and_no_chat_somebody_else_writes_in() {
    let desk = Desk::new();
    let one = desk.chat("/one", TODAY);
    let two = desk.chat("/two", TODAY);
    let first = desk.says(&one, TODAY - 40 * DAY, "Long ago");
    let second = desk.says(&one, TODAY - 3 * DAY, "In one");
    let third = desk.says(&two, TODAY - 2 * DAY, "In two");
    let month = Whose {
        since: TODAY - 30 * DAY,
        ..Whose::default()
    };
    let read = |whose: &Whose| -> Vec<String> {
        desk.said(whose).into_iter().map(|said| said.id).collect()
    };
    assert_eq!(read(&month), [third.clone(), second.clone()]);
    assert_eq!(
        read(&Whose {
            project_id: Some(desk.project(&one)),
            ..month.clone()
        }),
        std::slice::from_ref(&second)
    );
    assert_eq!(
        read(&Whose {
            not_theirs: HashSet::from([two.clone()]),
            ..month.clone()
        }),
        std::slice::from_ref(&second)
    );
    assert_eq!(
        read(&Whose {
            since: TODAY - 50 * DAY,
            ..Whose::default()
        }),
        [third, second, first.clone()]
    );
    // Where it was said, and whether something was said before it.
    let said = desk.said(&month);
    assert_eq!(said[1].chat_id, one);
    assert_eq!(said[1].folder_id, Some(desk.folder(&one)));
    assert_eq!(said[1].project_id, desk.project(&one));
    assert!(said[1].answers, "the chat's second prompt");
    assert!(!said[0].answers, "a chat's first prompt answers nothing");
}

#[test]
fn a_prompt_tried_again_is_one_message_and_the_same_words_in_two_chats_are_two() {
    let desk = Desk::new();
    let one = desk.chat("/one", TODAY);
    let two = desk.chat("/two", TODAY);
    desk.says(&one, TODAY - 3000, "Use pnpm.");
    let again = desk.says(&one, TODAY - 2000, "Use pnpm. ");
    let other = desk.says(&two, TODAY - 1000, "Use pnpm.");
    let ids: Vec<String> = desk
        .said(&Whose::default())
        .into_iter()
        .map(|said| said.id)
        .collect();
    assert_eq!(ids, [other, again], "the newest of the two is kept");
}

#[test]
fn a_proposal_shows_its_messages_and_lives_as_long_as_one_of_them() {
    let mut desk = Desk::new();
    let one = desk.chat("/one", TODAY);
    let two = desk.chat("/two", TODAY);
    desk.conn()
        .execute(
            "UPDATE chats SET title = 'The menu', archived = 1 WHERE id = ?1",
            [&one],
        )
        .unwrap();
    let first = desk.says(&one, TODAY - 2000, "No, use pnpm.");
    let second = desk.says(&two, TODAY - 1000, "pnpm, not npm");
    desk.look(vec![found("Use pnpm.", &[(&one, &first), (&two, &second)])]);
    let shelf = desk.shelf();
    assert_eq!(shelf.open.len(), 1);
    let proposal = &shelf.open[0];
    assert_eq!(proposal.rule, "Use pnpm.");
    let quotes: Vec<_> = proposal
        .messages
        .iter()
        .map(|quote| (quote.text.as_str(), quote.chat.as_str(), quote.at))
        .collect();
    assert_eq!(
        quotes,
        [
            ("pnpm, not npm", "", TODAY - 1000),
            ("No, use pnpm.", "The menu", TODAY - 2000),
        ],
        "newest first; an archived chat still counts"
    );
    assert_eq!(proposal.messages[0].folder_id, Some(desk.folder(&two)));

    // Deleting a chat takes its quotes, and what is kept of them, at once.
    let candidate = retention::Candidate {
        id: one.clone(),
        updated_at: TODAY,
        action: retention::Action::Manual,
    };
    let tx = desk.db.store.conn_mut().transaction().unwrap();
    tx.execute("UPDATE turns SET status = 'completed'", [])
        .unwrap();
    assert!(retention::apply(&tx, "dev", TODAY + 1, &candidate, None).unwrap());
    tx.commit().unwrap();
    assert_eq!(desk.shelf().open[0].messages.len(), 1);
    let left: i64 = desk
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM rule_sources WHERE chat_id = ?1",
            [&one],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
    // Without any, there is no reason to show, and no proposal.
    desk.conn()
        .execute("UPDATE chats SET deleted = 1 WHERE id = ?1", [&two])
        .unwrap();
    assert!(desk.shelf().open.is_empty());
}

#[test]
fn of_two_that_say_the_opposite_only_one_is_ever_chosen() {
    let desk = Desk::new();
    let chat = desk.chat("/one", TODAY);
    let turn = desk.says(&chat, TODAY, "Tabs. No, spaces.");
    let source = [(chat.as_str(), turn.as_str())];
    let mut tabs = found("Use tabs.", &source);
    let mut spaces = found("Use spaces, never tabs.", &source);
    (tabs.chosen, tabs.opposes) = (false, vec![1]);
    // Naming itself, or one that is not there, means nothing.
    (spaces.chosen, spaces.opposes) = (false, vec![1, 7]);
    desk.look(vec![tabs, spaces, found("Be short.", &source)]);
    let shelf = desk.shelf();
    let ids: Vec<&str> = shelf.open.iter().map(|rule| rule.id.as_str()).collect();
    assert_eq!(shelf.open[0].opposes, [ids[1]]);
    assert_eq!(shelf.open[1].opposes, [ids[0]]);
    assert!(shelf.open[2].opposes.is_empty());

    let choose = |id: &str, chosen| {
        let change = RuleChange::Chosen { chosen };
        assert_eq!(
            desk.run(Command::Change {
                words: NewWords::default(),
                id: id.into(),
                change
            }),
            Reply::Done
        );
    };
    let chosen = || -> Vec<bool> { desk.shelf().open.iter().map(|rule| rule.chosen).collect() };
    assert_eq!(chosen(), [false, false, true]);
    choose(ids[0], true);
    assert_eq!(chosen(), [true, false, true]);
    choose(ids[1], true);
    assert_eq!(chosen(), [false, true, true]);
    choose(ids[1], false);
    assert_eq!(chosen(), [false, false, true]);

    // Taken back after its opposite was chosen, it comes back without the choice.
    choose(ids[0], true);
    let refuse = |id: &str, refused| {
        desk.run(Command::Change {
            words: NewWords::default(),
            id: id.into(),
            change: RuleChange::Refused { refused },
        })
    };
    assert_eq!(refuse(ids[0], true), Reply::Done);
    assert_eq!(desk.shelf().open.len(), 2);
    assert!(desk.shelf().open[0].opposes.is_empty(), "nothing open does");
    choose(ids[1], true);
    assert_eq!(refuse(ids[0], false), Reply::Done);
    assert_eq!(chosen(), [false, true, true]);

    // Adding one answers the other.
    desk.run(Command::Added(vec![ids[1].into()]));
    let shelf = desk.shelf();
    assert_eq!(shelf.open.len(), 1);
    assert_eq!(shelf.open[0].rule, "Be short.");
    assert_eq!(shelf.refused, ["Use tabs."]);
}

#[test]
fn a_later_look_ties_a_rule_to_its_opposite_that_waits() {
    let desk = Desk::new();
    let chat = desk.chat("/one", TODAY);
    let turn = desk.says(&chat, TODAY, "Tabs. No, spaces.");
    let source = [(chat.as_str(), turn.as_str())];
    desk.look(vec![
        found("Use tabs.", &source),
        found("Be short.", &source),
    ]);
    let open = desk.shelf().open;
    let refuse = Command::Change {
        words: NewWords::default(),
        id: open[1].id.clone(),
        change: RuleChange::Refused { refused: true },
    };
    desk.run(refuse);
    let mut spaces = found("Use spaces, never tabs.", &source);
    spaces.chosen = false;
    // One that was answered while the look ran ties nothing.
    spaces.waiting = vec![open[0].id.clone(), open[1].id.clone(), "gone".into()];
    desk.look(vec![spaces]);
    let mut shelf = desk.shelf();
    shelf.open.sort_by(|one, two| one.rule.cmp(&two.rule));
    let ids: Vec<&str> = shelf.open.iter().map(|rule| rule.id.as_str()).collect();
    assert_eq!(shelf.open[0].opposes, [ids[1]]);
    assert_eq!(shelf.open[1].opposes, [ids[0]]);
    desk.run(Command::Change {
        words: NewWords::default(),
        id: ids[0].into(),
        change: RuleChange::Chosen { chosen: true },
    });
    let chosen = desk.shelf().open;
    assert_eq!(chosen.iter().filter(|rule| rule.chosen).count(), 1);
}

#[test]
fn no_is_remembered_in_the_words_it_was_proposed_in_and_can_be_taken_back() {
    let desk = Desk::new();
    let chat = desk.chat("/one", TODAY);
    let turn = desk.says(&chat, TODAY, "Be short.");
    desk.look(vec![found("Keep answers short.", &[(&chat, &turn)])]);
    let id = desk.shelf().open[0].id.clone();
    let change = |change| {
        desk.run(Command::Change {
            words: NewWords::default(),
            id: id.clone(),
            change,
        })
    };
    assert_eq!(
        change(RuleChange::Words {
            rule: "Two lines at most.".into()
        }),
        Reply::Done
    );
    assert_eq!(desk.shelf().open[0].rule, "Two lines at most.");
    assert_eq!(change(RuleChange::Refused { refused: true }), Reply::Done);
    let shelf = desk.shelf();
    assert!(shelf.open.is_empty());
    assert_eq!(shelf.refused, ["Keep answers short."]);
    // Answered is answered.
    for late in [
        RuleChange::Chosen { chosen: true },
        RuleChange::Words { rule: "x".into() },
        RuleChange::Place { folder_id: None },
        RuleChange::Refused { refused: true },
    ] {
        assert_eq!(change(late), Reply::Refused(ANSWERED.into()));
    }
    // A later look does not make it come back, and taking it back does.
    desk.look(Vec::new());
    assert_eq!(desk.shelf().refused.len(), 1);
    assert_eq!(change(RuleChange::Refused { refused: false }), Reply::Done);
    let shelf = desk.shelf();
    assert_eq!(shelf.open[0].rule, "Two lines at most.");
    assert!(shelf.open[0].chosen, "as it was");
    assert!(shelf.refused.is_empty());
}

#[test]
fn a_rule_goes_where_the_person_says_and_only_to_a_folder_that_is_here() {
    let desk = Desk::new();
    let chat = desk.chat("/one", TODAY);
    let turn = desk.says(&chat, TODAY, "Be short.");
    let folder = desk.folder(&chat);
    let mut rule = found("Keep answers short.", &[(&chat, &turn)]);
    rule.folder_id = Some(folder.clone());
    desk.look(vec![rule]);
    let id = desk.shelf().open[0].id.clone();
    let place = |folder_id: Option<&str>| {
        desk.run(Command::Change {
            words: NewWords::default(),
            id: id.clone(),
            change: RuleChange::Place {
                folder_id: folder_id.map(str::to_owned),
            },
        })
    };
    assert_eq!(desk.shelf().open[0].folder_id, Some(folder.clone()));
    assert_eq!(place(None), Reply::Done);
    assert_eq!(desk.shelf().open[0].folder_id, None);
    assert!(matches!(place(Some("elsewhere")), Reply::Refused(_)));
    assert_eq!(place(Some(&folder)), Reply::Done);
    // A folder that was removed since is no place any more.
    desk.conn()
        .execute(
            "UPDATE project_folders SET deleted = 1 WHERE id = ?1",
            [&folder],
        )
        .unwrap();
    assert_eq!(desk.shelf().open[0].folder_id, None);
}

#[test]
fn the_next_look_begins_where_the_last_that_read_the_same_chats_ended() {
    let desk = Desk::new();
    let one = desk.chat("/one", TODAY);
    let two = desk.chat("/two", TODAY);
    let (one, two) = (desk.project(&one), desk.project(&two));
    let read = |project: Option<&str>, read_to, found: u32| {
        desk.run(Command::Look {
            look: look(project, found),
            read_to,
            found: Vec::new(),
            more: Vec::new(),
        });
    };
    let at = |project: Option<&str>| {
        let shelf = shelf(desk.conn(), "dev", project).unwrap();
        (shelf.read_to, shelf.last.map(|last| last.found))
    };
    assert_eq!(at(None), (None, None));
    read(Some(&one), 10, 1);
    assert_eq!(at(Some(&one)), (Some(10), Some(1)));
    assert_eq!(at(Some(&two)), (None, None), "another project's look");
    assert_eq!(at(None), (None, None), "one project is not all of them");
    read(None, 30, 3);
    assert_eq!(at(None), (Some(30), Some(3)));
    assert_eq!(at(Some(&two)).0, Some(30));
    assert_eq!(at(Some(&one)).0, Some(30), "all of them is each of them");
    read(Some(&one), 40, 0);
    read(Some(&one), 50, 0);
    assert_eq!(at(Some(&one)).0, Some(50));
    assert_eq!(at(None).0, Some(30));
    let rows: i64 = desk
        .conn()
        .query_row("SELECT COUNT(*) FROM rule_looks", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 2, "only the last look of its kind is kept");
    // Who was asked, and nobody when too little was new.
    let kept = shelf(desk.conn(), "dev", None).unwrap().last.unwrap();
    assert_eq!(kept, look(None, 3));
    desk.run(Command::Look {
        look: RulesLook {
            asked: None,
            ..look(None, 0)
        },
        read_to: 60,
        found: Vec::new(),
        more: Vec::new(),
    });
    assert_eq!(desk.shelf().last.unwrap().asked, None);
}

#[test]
fn a_look_adds_to_a_proposal_that_waits_and_not_to_one_that_was_answered() {
    let desk = Desk::new();
    let one = desk.chat("/one", TODAY);
    let first = desk.says(&one, TODAY - 5000, "Be short.");
    let second = desk.says(&one, TODAY - 4000, "Shorter.");
    desk.look(vec![
        found("Keep answers short.", &[(&one, &first)]),
        found("Use pnpm.", &[(&one, &first)]),
    ]);
    let open = desk.shelf().open;
    desk.run(Command::Change {
        words: NewWords::default(),
        id: open[1].id.clone(),
        change: RuleChange::Refused { refused: true },
    });
    let new = || {
        vec![
            Source {
                message_id: second.clone(),
                chat_id: one.clone(),
                at: TODAY - 4000,
            },
            Source {
                message_id: first.clone(),
                chat_id: one.clone(),
                at: TODAY - 5000,
            },
            Source {
                message_id: "gone".into(),
                chat_id: "no such chat".into(),
                at: 1,
            },
        ]
    };
    desk.run(Command::Look {
        look: look(None, 0),
        read_to: TODAY,
        found: Vec::new(),
        more: vec![(open[0].id.clone(), new()), (open[1].id.clone(), new())],
    });
    assert_eq!(desk.shelf().open[0].messages.len(), 2);
    let refused: i64 = desk
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM rule_sources WHERE proposal_id = ?1",
            [&open[1].id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(refused, 1);
}

#[test]
fn forgetting_leaves_nothing_but_who_reads() {
    let desk = Desk::new();
    let chat = desk.chat("/one", TODAY);
    let turn = desk.says(&chat, TODAY, "Be short.");
    let choice = RulesChoice {
        agent: "claude".into(),
        model: Some("haiku".into()),
    };
    desk.run(Command::Choose(choice.clone()));
    let source = [(chat.as_str(), turn.as_str())];
    let mut one = found("One.", &source);
    one.opposes = vec![1];
    desk.look(vec![one, found("Two.", &source), found("Three.", &source)]);
    let third = desk.shelf().open[2].id.clone();
    desk.run(Command::Change {
        words: NewWords::default(),
        id: third,
        change: RuleChange::Refused { refused: true },
    });
    desk.run(Command::Forget);
    assert_eq!(
        desk.shelf(),
        Shelf {
            choice: Some(choice),
            ..Shelf::default()
        }
    );
    for table in [
        "rule_looks",
        "rule_proposals",
        "rule_sources",
        "rule_opposites",
    ] {
        let rows: i64 = desk
            .conn()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rows, 0, "{table}");
    }
    // Another device's choice is its own.
    assert_eq!(shelf(desk.conn(), "other", None).unwrap().choice, None);
}

#[test]
fn a_chat_in_a_folder_ghost_made_names_none() {
    let desk = Desk::new();
    let chat = desk.chat("/work", TODAY);
    let loose = desk.chat("/made/by/ghost", TODAY);
    desk.conn()
        .execute(
            "UPDATE projects SET loose = 1 WHERE id = ?1",
            [desk.project(&loose)],
        )
        .unwrap();
    let one = desk.says(&chat, TODAY - 1, "In a project");
    let two = desk.says(&loose, TODAY - 2, "In no project");
    desk.steers(
        &loose,
        &two,
        "sent-1",
        TODAY - 3,
        "accepted",
        "Right away",
        false,
    );
    let folders: Vec<Option<String>> = desk
        .said(&Whose {
            since: 0,
            ..Whose::default()
        })
        .into_iter()
        .map(|said| said.folder_id)
        .collect();
    assert_eq!(folders, [Some(desk.folder(&chat)), None, None]);
    desk.look(vec![found("Be brief.", &[(&chat, &one), (&loose, &two)])]);
    let quotes = &desk.shelf().open[0].messages;
    assert_eq!(quotes[0].project, "work");
    assert_eq!(quotes[0].folder_id, Some(desk.folder(&chat)));
    assert_eq!(
        (quotes[1].project.as_str(), &quotes[1].folder_id),
        ("", &None)
    );
    assert_eq!(quotes[1].project_id, desk.project(&loose));
}

#[test]
fn a_folder_or_a_chat_stands_for_its_project_while_it_is_here() {
    let desk = Desk::new();
    let (shop, garden) = (desk.chat("/shop", TODAY), desk.chat("/garden", TODAY));
    let conn = desk.conn();
    let of = |scope: &Scope| project_of(conn, scope).unwrap();
    let folder = Scope::Folder(desk.folder(&shop));
    assert_eq!(of(&folder), Some(desk.project(&shop)));
    assert_eq!(
        of(&Scope::Chat(garden.clone())),
        Some(desk.project(&garden))
    );
    assert_eq!(of(&Scope::Folder("gone".into())), None);

    let ids = [desk.folder(&garden), "gone".into(), desk.folder(&shop)];
    let here = |device: &str| -> Vec<String> {
        folders(conn, device, &ids)
            .unwrap()
            .into_iter()
            .map(|(_, path)| path.replace('\\', "/"))
            .collect()
    };
    let paths = here("dev");
    assert_eq!(paths.len(), 2);
    assert!(paths[0].ends_with("garden") && paths[1].ends_with("shop"));
    assert!(here("another computer").is_empty());

    conn.execute("UPDATE project_folders SET deleted = 1", [])
        .unwrap();
    conn.execute("UPDATE chats SET deleted = 1", []).unwrap();
    assert_eq!(of(&folder), None);
    assert_eq!(of(&Scope::Chat(garden)), None);
    assert!(here("dev").is_empty());
}
