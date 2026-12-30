//! A person's home with sessions of every agent in it. Each is written by hand in the agent's own
//! format, with the kinds of lines that stand between the words: nothing in it was ever said.
use std::path::{Path, PathBuf};

use ghost_process::{EnvKey, EnvSource, ResolvedEnv};
use ghost_protocol::Millis;
use serde_json::{Value, json};

use crate::journal::stamp;

/// A morning in May 2026.
pub(in crate::session) const MORNING: Millis = 1_778_140_800_000;
pub(in crate::session) const MINUTE: Millis = 60_000;
pub(in crate::session) const DAY: Millis = 24 * 60 * MINUTE;

/// A session: what the person and the agent said in turn, a minute between two messages.
pub(in crate::session) struct Talk<'a> {
    pub id: &'a str,
    pub cwd: &'a Path,
    pub at: Millis,
    pub said: &'a [&'a str],
}

impl Talk<'_> {
    fn cwd(&self) -> String {
        self.cwd.to_string_lossy().into_owned()
    }

    /// Every message with whether the person said it, and when.
    fn messages(&self) -> impl Iterator<Item = (bool, &str, Millis)> {
        self.said
            .iter()
            .zip((0..).map(|index| self.at + index * MINUTE))
            .enumerate()
            .map(|(index, (text, at))| (index % 2 == 0, *text, at))
    }
}

pub(in crate::session) struct Home(tempfile::TempDir);

pub(in crate::session) fn lines(values: &[Value]) -> String {
    values.iter().map(|value| format!("{value}\n")).collect()
}

fn write(path: PathBuf, text: impl AsRef<[u8]>) -> PathBuf {
    std::fs::create_dir_all(path.parent().expect("a folder")).expect("folder");
    std::fs::write(&path, text).expect("file");
    path
}

/// A folder's path as agents spell it in a name.
fn spelled(folder: &Path) -> String {
    let text = folder.to_string_lossy();
    text.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

impl Home {
    pub fn new() -> Home {
        Home(tempfile::tempdir().expect("tempdir"))
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    /// Where a program would find itself with this as the person's home.
    pub fn env(&self) -> ResolvedEnv {
        let home = self.path().as_os_str().to_owned();
        ResolvedEnv {
            vars: ["USERPROFILE", "HOME"]
                .into_iter()
                .map(|name| (EnvKey::from(name), home.clone()))
                .collect(),
            source: EnvSource::Fallback {
                reason: "test".into(),
            },
            warnings: Vec::new(),
            resolved_at_ms: 0,
        }
    }

    /// Claude Code: a file for each session, in a folder named after the one it ran in.
    pub fn claude(&self, talk: &Talk<'_>) -> PathBuf {
        let mut rows = vec![
            json!({"type": "file-history-snapshot", "messageId": "m0", "snapshot": {}}),
            json!({"type": "user", "isMeta": true, "cwd": talk.cwd(), "timestamp": stamp(talk.at),
                   "message": {"role": "user", "content": "<local-command-caveat>not the person's</local-command-caveat>"}}),
        ];
        for (person, text, at) in talk.messages() {
            let mut row = if person {
                json!({"type": "user", "message": {"role": "user", "content": text}})
            } else {
                json!({"type": "assistant", "message": {"role": "assistant", "content": [
                    {"type": "thinking", "thinking": "nobody reads this"},
                    {"type": "text", "text": text}]}})
            };
            let more = json!({"isSidechain": false, "userType": "external", "cwd": talk.cwd(),
                "sessionId": talk.id, "version": "2.1.40", "timestamp": stamp(at)});
            row.as_object_mut()
                .expect("an object")
                .extend(more.as_object().cloned().expect("an object"));
            rows.push(row);
        }
        self.claude_rows(talk.id, talk.cwd, &rows)
    }

    pub fn claude_rows(&self, id: &str, cwd: &Path, rows: &[Value]) -> PathBuf {
        let folder = self.path().join(".claude/projects").join(spelled(cwd));
        write(folder.join(format!("{id}.jsonl")), lines(rows))
    }

    /// Codex: a file for each thread, in a folder for each day.
    pub fn codex(&self, talk: &Talk<'_>) -> PathBuf {
        self.codex_rows(talk, &json!({"originator": "codex-tui", "source": "cli"}))
    }

    /// The same with what its first line says of who began it.
    pub fn codex_rows(&self, talk: &Talk<'_>, by: &Value) -> PathBuf {
        let mut meta = json!({"id": talk.id, "timestamp": stamp(talk.at), "cwd": talk.cwd(),
            "cli_version": "0.144.0", "base_instructions": {"text": "nobody reads this"}});
        meta.as_object_mut()
            .expect("an object")
            .extend(by.as_object().cloned().expect("an object"));
        let mut rows = vec![
            json!({"timestamp": stamp(talk.at), "type": "session_meta", "payload": meta}),
            json!({"timestamp": stamp(talk.at), "type": "response_item", "payload": {"type": "message",
                "role": "user", "content": [{"type": "input_text", "text": "<environment_context>not the person's</environment_context>"}]}}),
        ];
        for (person, text, at) in talk.messages() {
            rows.push(codex_said(person, text, at));
            rows.push(json!({"timestamp": stamp(at), "type": "event_msg", "payload": {"type": "token_count"}}));
        }
        let began = stamp(talk.at);
        let (day, time) = began.split_once('T').expect("a time");
        let folder = self
            .path()
            .join(".codex/sessions")
            .join(day.replace('-', "/"));
        let name = format!(
            "rollout-{day}T{}-{}.jsonl",
            time[..8].replace(':', "-"),
            talk.id
        );
        write(folder.join(name), lines(&rows))
    }

    /// Codex keeps the names of its threads apart from them.
    pub fn codex_name(&self, id: &str, name: &str) {
        let path = self.path().join(".codex/session_index.jsonl");
        let mut names = std::fs::read_to_string(&path).unwrap_or_default();
        names.push_str(&lines(&[json!({"id": id, "thread_name": name})]));
        write(path, names);
    }

    /// Grok Build: a folder for each session, with what was said, a summary and its turns' times.
    pub fn grok(&self, talk: &Talk<'_>, title: &str) -> PathBuf {
        let folder = self
            .path()
            .join(".grok/sessions")
            .join(spelled(talk.cwd))
            .join(talk.id);
        let mut said = vec![
            json!({"type": "system", "content": "nobody reads this"}),
            json!({"type": "user", "content": [{"type": "text", "text": "<user_info>not the person's</user_info>"}]}),
        ];
        let mut events = Vec::new();
        for (index, (person, text, at)) in talk.messages().enumerate() {
            let turn = index / 2;
            if person {
                said.push(
                    json!({"type": "user", "prompt_index": turn, "content": [{"type": "text",
                    "text": format!("<user_query>\n{text}\n</user_query>")}]}),
                );
                events.push(json!({"type": "turn_started", "ts": stamp(at), "turn_number": turn}));
            } else {
                said.push(json!({"type": "assistant", "content": text}));
                events.push(json!({"type": "turn_ended", "ts": stamp(at), "outcome": "completed"}));
            }
        }
        let end = talk.messages().last().map_or(talk.at, |(_, _, at)| at);
        write(
            folder.join("summary.json"),
            json!({"info": {"id": talk.id, "cwd": talk.cwd()}, "generated_title": title,
                "created_at": stamp(talk.at), "updated_at": stamp(end)})
            .to_string(),
        );
        write(folder.join("events.jsonl"), lines(&events));
        write(folder.join("chat_history.jsonl"), lines(&said))
    }

    /// Pi and Oh My Pi (`agent`: `.pi` or `.omp`): a file for each session in its folder's.
    pub fn pi(&self, agent: &str, talk: &Talk<'_>) -> PathBuf {
        let mut rows = vec![
            json!({"type": "session", "version": 3, "id": talk.id, "timestamp": stamp(talk.at), "cwd": talk.cwd()}),
            json!({"type": "model_change", "timestamp": stamp(talk.at), "modelId": "none"}),
        ];
        for (person, text, at) in talk.messages() {
            let role = if person { "user" } else { "assistant" };
            rows.push(json!({"type": "message", "timestamp": stamp(at), "message":
                {"role": role, "content": [{"type": "text", "text": text}]}}));
        }
        let folder = self.path().join(agent).join("agent/sessions");
        let began = stamp(talk.at).replace([':', '.'], "-");
        let file = format!("{began}_{}.jsonl", talk.id);
        write(folder.join(spelled(talk.cwd)).join(file), lines(&rows))
    }

    /// Cursor: what was said without a time, and beside it a small record with the name and times.
    pub fn cursor(&self, talk: &Talk<'_>, name: &str) -> PathBuf {
        let rows: Vec<Value> = talk
            .messages()
            .map(|(person, text, _)| {
                let (role, text) = if person {
                    (
                        "user",
                        format!("<timestamp>then</timestamp>\n<user_query>\n{text}\n</user_query>"),
                    )
                } else {
                    ("assistant", text.to_owned())
                };
                json!({"role": role, "message": {"content": [{"type": "text", "text": text}]}})
            })
            .collect();
        let cursor = self.path().join(".cursor");
        let end = talk.messages().last().map_or(talk.at, |(_, _, at)| at);
        write(
            cursor.join("chats/w1").join(talk.id).join("meta.json"),
            json!({"cwd": talk.cwd(), "name": name, "createdAtMs": talk.at, "updatedAtMs": end})
                .to_string(),
        );
        let transcripts = cursor.join("projects").join(spelled(talk.cwd));
        let folder = transcripts.join("agent-transcripts").join(talk.id);
        write(folder.join(format!("{}.jsonl", talk.id)), lines(&rows))
    }
}

/// A message as Codex writes it down.
pub(in crate::session) fn codex_said(person: bool, text: &str, at: Millis) -> Value {
    let (role, kind) = if person {
        ("user", "input_text")
    } else {
        ("assistant", "output_text")
    };
    json!({"timestamp": stamp(at), "type": "response_item", "payload":
        {"type": "message", "role": role, "content": [{"type": kind, "text": text}]}})
}

/// Packs a file as Codex packs its older threads, and takes the plain one away.
pub(in crate::session) fn pack(path: &Path) -> PathBuf {
    let bytes = std::fs::read(path).expect("read");
    let packed = zstd::encode_all(bytes.as_slice(), 3).expect("pack");
    let to = path.with_extension("jsonl.zst");
    std::fs::write(&to, packed).expect("write");
    std::fs::remove_file(path).expect("remove");
    to
}

/// A command that answers by its first word: with the text of `<word>.txt` beside it, and fails
/// when there is none. Each call is written down.
pub(in crate::session) fn answering(dir: &Path, answers: &[(&str, &str)]) -> PathBuf {
    for (word, text) in answers {
        std::fs::write(dir.join(format!("{word}.txt")), text).expect("answer");
    }
    script(
        dir,
        "@echo off\r\necho %~1 %~2>>\"%~dp0calls\"\r\nif not exist \"%~dp0%~1.txt\" exit /b 1\r\ntype \"%~dp0%~1.txt\"\r\n",
        "#!/bin/sh\nhere=$(dirname \"$0\")\necho \"$1 $2\" >> \"$here/calls\"\ncat \"$here/$1.txt\"\n",
    )
}

pub(in crate::session) fn script(dir: &Path, windows: &str, unix: &str) -> PathBuf {
    let program = dir.join(if cfg!(windows) { "agent.cmd" } else { "agent" });
    std::fs::write(&program, if cfg!(windows) { windows } else { unix }).expect("script");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).expect("mode");
    }
    program
}

/// The first two words of each call [`answering`] had.
pub(in crate::session) fn calls(dir: &Path) -> Vec<String> {
    std::fs::read_to_string(dir.join("calls"))
        .unwrap_or_default()
        .lines()
        .map(|line| line.trim().to_owned())
        .collect()
}

/// What `opencode export` printed for a session of two messages.
pub(in crate::session) const EXPORT: &str = r#"{
  "info": {
    "id": "ses_4b1c00001ffeAbCdEfGhIjKlMn",
    "slug": "quiet-harbor",
    "projectID": "global",
    "directory": "/work/app",
    "path": "work/app",
    "title": "Mend the parser",
    "version": "1.19.4",
    "time": { "created": 1766000000000, "updated": 1766000005000 }
  },
  "messages": [
    {
      "info": {
        "role": "user",
        "time": { "created": 1766000000000 },
        "agent": "build",
        "model": { "providerID": "none", "modelID": "none" },
        "id": "msg_b4e300001001AbCdEfGhIjKlMn",
        "sessionID": "ses_4b1c00001ffeAbCdEfGhIjKlMn"
      },
      "parts": [
        { "type": "text", "text": "why does an empty line fail", "id": "prt_1", "messageID": "msg_b4e300001001AbCdEfGhIjKlMn" }
      ]
    },
    {
      "info": {
        "role": "assistant",
        "time": { "created": 1766000001000, "completed": 1766000004000 },
        "parentID": "msg_b4e300001001AbCdEfGhIjKlMn",
        "modelID": "none",
        "providerID": "none",
        "finish": "stop",
        "id": "msg_b4e300001002AbCdEfGhIjKlMn"
      },
      "parts": [
        { "type": "text", "text": "Because the loop stops at it.", "id": "prt_2", "messageID": "msg_b4e300001002AbCdEfGhIjKlMn" }
      ]
    }
  ]
}
"#;

/// A session as `hermes sessions export` prints it, but for `change`.
pub(in crate::session) fn hermes(id: &str, change: &Value) -> Value {
    let mut session = json!({
        "id": id, "source": "cli", "title": "Mend the parser", "cwd": "/work/app", "chat_id": null,
        "hidden": 0, "started_at": 1_766_000_000.25, "last_activity_at": 1_766_000_009.5,
        "messages": [
            {"role": "user", "content": "why does an empty line fail", "timestamp": 1_766_000_000.5, "active": 1, "compacted": 0},
            {"role": "assistant", "content": "The loop stops at it.", "timestamp": 1_766_000_004.0, "active": 1, "compacted": 0},
        ],
    });
    for (key, value) in change.as_object().into_iter().flatten() {
        session[key] = value.clone();
    }
    session
}
