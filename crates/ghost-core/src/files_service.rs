//! Ghost's reading server: the project's files for a side chat whose agent has no reading tool
//! that is not a shell (docs/side-chat.md). `ghost --ghost-files-helper --mcp <folder>...` speaks
//! MCP over stdio to the agent that started it.
//!
//! Its three tools read, and there is no fourth. A path names something inside one of the folders
//! or nothing (`place`): it is judged by its letters before the disk is asked, then checked from
//! the folder down, a link counts only when it leads to a place inside the same folder, and
//! everything else is told to the agent as out of reach. The path that was judged is the one that
//! is opened. The server takes nothing from the app: no socket, no token, no database. Every
//! answer, and every walk through the folder, has an end.
use crate::session::file_open::Folder;
use base64::Engine as _;
use ghost_protocol::mcp::{McpCredentials, McpDefinition, McpTransport, ResolvedMcpServer};
use regex::bytes::RegexBuilder;
use serde_json::{Value, json};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

mod place;

const FLAG: &str = "--ghost-files-helper";
/// One request, at most, and one answer. An agent reads on with another call.
const REQUEST_BYTES: usize = 96 * 1024;
const ANSWER_BYTES: usize = 96 * 1024;
/// Lines of one answer, and characters of one line.
const LINES: u64 = 2_000;
const LINE_CHARS: usize = 2_000;
const MATCHES: usize = 200;
const MATCH_CHARS: usize = 300;
const ENTRIES: usize = 500;
/// A picture is shown whole, so a large one is not.
const PICTURE_BYTES: u64 = 3 * 1024 * 1024;
/// A larger file is left out of a search. It can still be read.
const SEARCHED_BYTES: u64 = 4 * 1024 * 1024;
const WALK_ENTRIES: usize = 200_000;
const WALK_DEPTH: usize = 32;
/// How long a walk may take, and one that only looks where a file of some name is.
const WALK_TIME: Duration = patience(10);
const NAME_TIME: Duration = patience(2);
/// What tools put into a project's folder. A search enters it only when `path` names it.
const LEFT_OUT: [&str; 14] = [
    ".git",
    ".gradle",
    ".hg",
    ".next",
    ".nuxt",
    ".svn",
    ".turbo",
    ".venv",
    "DerivedData",
    "Pods",
    "__pycache__",
    "node_modules",
    "target",
    "venv",
];

const OUTSIDE: &str =
    "This is not in the chat's folder, or not there at all. Only that folder can be read.";
const GONE: &str = "The chat's folder is not there any more.";
const CLIMBS: &str = "A glob names files below the folder, like *.rs or src/**/*.ts: no full path and no `..`. Name another folder as path.";

/// A test waits as long as a busy computer needs.
const fn patience(seconds: u64) -> Duration {
    Duration::from_secs(if cfg!(test) { 600 } else { seconds })
}

/// The server as an agent's settings name it, for the folders a side chat may read. `None` when
/// this program does not know where it is itself.
pub(crate) fn server(folders: &[String]) -> Option<ResolvedMcpServer> {
    let program = crate::paths::helper_program()?;
    let mut args = vec![FLAG.to_owned(), "--mcp".to_owned()];
    args.extend(folders.iter().cloned());
    Some(ResolvedMcpServer {
        definition: McpDefinition {
            id: "ghost-files".into(),
            name: ghost_drivers::mcp::FILES.into(),
            enabled: true,
            transport: McpTransport::Stdio {
                command: program.to_string_lossy().into_owned(),
                args,
            },
            env_keys: Vec::new(),
            header_keys: Vec::new(),
        },
        revision: 1,
        credentials: McpCredentials::default(),
    })
}

pub fn run_helper() {
    let folders: Vec<PathBuf> = std::env::args_os()
        .skip(1)
        .filter(|arg| arg != FLAG && arg != "--mcp")
        .map(PathBuf::from)
        .collect();
    let files = Files::new(&folders);
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.len() > REQUEST_BYTES {
            break;
        }
        let Some(reply) = files.answer(&line) else {
            continue;
        };
        let mut out = io::stdout().lock();
        if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
            break;
        }
    }
}

/// The names of its tools, for the tests of who may have them.
pub fn tool_names() -> Vec<String> {
    tools()
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|tool| Some(tool["name"].as_str()?.to_owned()))
        .collect()
}

fn tools() -> Value {
    let reads = json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":false});
    let path = "From the chat's folder, or a full path inside it.";
    json!([
        {
            "name": "read_file",
            "description": "Read a file of the project: its lines with their numbers, or a picture as it looks. Without offset and limit it reads the first 2,000 lines.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": format!("The file. {path}")},
                    "offset": {"type": "integer", "minimum": 1, "description": "The first line to read, counted from 1."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": LINES, "description": "How many lines to read."}
                },
                "required": ["path"],
                "additionalProperties": false
            },
            "annotations": reads
        },
        {
            "name": "search_files",
            "description": "Find lines in the project's files with a regular expression. Answers with path:line: text, at most 200 of them. Installed packages, build output and .git are left out unless path names them.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "A regular expression, matched against each line."},
                    "path": {"type": "string", "description": format!("A folder or one file to search in. {path} Leave it out for the whole folder.")},
                    "glob": {"type": "string", "description": "Only files like this: *.rs, or src/**/*.{ts,tsx}."},
                    "ignore_case": {"type": "boolean", "description": "Whether upper and lower case are the same."}
                },
                "required": ["pattern"],
                "additionalProperties": false
            },
            "annotations": reads
        },
        {
            "name": "list_files",
            "description": "List what a folder of the project holds. With glob, list every file below it that is like it.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": format!("The folder. {path} Leave it out for the chat's folder.")},
                    "glob": {"type": "string", "description": "Files like this, in any folder below: *.rs, or src/**/*.{ts,tsx}."}
                },
                "additionalProperties": false
            },
            "annotations": reads
        }
    ])
}

#[derive(Debug)]
enum Content {
    Text(String),
    Picture { mime: &'static str, data: Vec<u8> },
}

/// What a tool says, or why it cannot. Both go to the agent.
type Said = Result<Content, String>;

/// The folders that may be read. The first is the chat's own: paths are counted from it.
struct Files {
    folders: Vec<Folder>,
}

/// A folder or a file that was asked for, inside one of [`Files::folders`].
struct Place {
    path: PathBuf,
    /// As an answer names it: from the chat's folder, or in full for another folder.
    shown: String,
}

impl Files {
    fn new(folders: &[PathBuf]) -> Files {
        Files {
            folders: folders
                .iter()
                .filter_map(|path| Folder::new(path))
                .collect(),
        }
    }

    /// The answer to one line from the agent. `None` where none is due.
    fn answer(&self, line: &str) -> Option<Value> {
        let input = ghost_drivers::json_line::read(line).ok()?;
        let id = input.get("id").filter(|id| !id.is_null())?.clone();
        let result = match input["method"].as_str() {
            Some("initialize") => json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "ghost-files", "version": "1.0.0"},
                "instructions": self.instructions(),
            }),
            Some("ping") => json!({}),
            Some("tools/list") => json!({"tools": tools()}),
            Some("tools/call") => {
                let name = input["params"]["name"].as_str().unwrap_or_default();
                self.call(name, &input["params"]["arguments"])
            }
            _ => {
                return Some(
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
                );
            }
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }

    fn instructions(&self) -> String {
        let mut names = self.folders.iter().map(|folder| folder.shown());
        let Some(own) = names.next() else {
            return GONE.to_owned();
        };
        let mut text = format!(
            "Reads the files of this chat's project, and changes nothing. Its folder is {own}: name files from there."
        );
        let more: Vec<String> = names.collect();
        if !more.is_empty() {
            text.push_str(&format!(
                " These folders can be read too, with full paths: {}.",
                more.join(", ")
            ));
        }
        text
    }

    fn call(&self, tool: &str, args: &Value) -> Value {
        let said = match tool {
            "read_file" => self.read(args),
            "search_files" => self.search(args),
            "list_files" => self.list(args),
            _ => Err("There are three tools here: read_file, search_files and list_files.".into()),
        };
        match said {
            Ok(Content::Text(text)) => {
                json!({"content":[{"type":"text","text":text}],"isError":false})
            }
            Ok(Content::Picture { mime, data }) => {
                let data = base64::engine::general_purpose::STANDARD.encode(data);
                json!({"content":[{"type":"image","mimeType":mime,"data":data}],"isError":false})
            }
            Err(why) => json!({"content":[{"type":"text","text":why}],"isError":true}),
        }
    }

    fn read(&self, args: &Value) -> Said {
        let asked = args["path"].as_str().map(str::trim).unwrap_or_default();
        if asked.is_empty() {
            return Err("Say which file to read, as path.".into());
        }
        let Some(place) = self.file(asked) else {
            return Err(match self.folder(asked) {
                Some(_) => "This is a folder. List it with list_files.".into(),
                None => OUTSIDE.into(),
            });
        };
        let unread = |error: io::Error| format!("{} could not be read: {error}", place.shown);
        let mut file = File::open(&place.path).map_err(unread)?;
        let size = file.metadata().map_err(unread)?.len();
        if let Some(mime) = picture(&place.path) {
            if size > PICTURE_BYTES {
                return Err(format!(
                    "{} is a picture of {}, too large to show.",
                    place.shown,
                    crate::files_service::size(size)
                ));
            }
            let mut data = Vec::new();
            Read::by_ref(&mut file)
                .take(PICTURE_BYTES)
                .read_to_end(&mut data)
                .map_err(unread)?;
            return Ok(Content::Picture { mime, data });
        }
        let first = args["offset"].as_u64().unwrap_or(1).max(1);
        let count = args["limit"].as_u64().unwrap_or(LINES).clamp(1, LINES);
        let mut from = BufReader::with_capacity(64 * 1024, file);
        if from.fill_buf().map_err(unread)?.contains(&0) {
            return Ok(Content::Text(format!(
                "{} is not text ({}).",
                place.shown,
                crate::files_service::size(size)
            )));
        }
        let until = Instant::now() + WALK_TIME;
        let mut text = String::new();
        let mut number = 0;
        let mut kept = Vec::new();
        while next_line(&mut from, &mut kept).map_err(unread)? {
            number += 1;
            if number < first {
                if number % 4096 == 0 && Instant::now() > until {
                    return Err(format!("{} is too long to read there.", place.shown));
                }
                continue;
            }
            if number - first >= count || text.len() >= ANSWER_BYTES {
                text.push_str(&format!(
                    "\n(Lines {first} to {} are here, and the file goes on. Read on with offset {number}.)",
                    number - 1
                ));
                return Ok(Content::Text(text));
            }
            let line = String::from_utf8_lossy(&kept);
            text.push_str(&format!("{number:>6}\t{}\n", cut(&line, LINE_CHARS)));
        }
        Ok(Content::Text(match (number, text.is_empty()) {
            (0, _) => format!("{} is empty.", place.shown),
            (_, true) => format!("{} has {number} lines.", place.shown),
            _ => text,
        }))
    }

    fn search(&self, args: &Value) -> Said {
        let Some(pattern) = args["pattern"].as_str().filter(|text| !text.is_empty()) else {
            return Err("Say what to search for, as pattern.".into());
        };
        let find = RegexBuilder::new(pattern)
            .case_insensitive(args["ignore_case"] == true)
            .size_limit(1 << 20)
            .build()
            .map_err(|error| format!("The pattern is not a regular expression: {error}"))?;
        let like = like(args)?;
        let asked = args["path"].as_str().map(str::trim).unwrap_or_default();
        let mut text = String::new();
        let mut count = 0;
        let mut look = |place: &Place| {
            let Some(bytes) = searched(&place.path) else {
                return true;
            };
            for (index, line) in bytes.split(|byte| *byte == b'\n').enumerate() {
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if !find.is_match(line) {
                    continue;
                }
                let line = String::from_utf8_lossy(line);
                let line = cut(line.trim_start(), MATCH_CHARS);
                text.push_str(&format!("{}:{}: {line}\n", place.shown, index + 1));
                count += 1;
                if count >= MATCHES || text.len() >= ANSWER_BYTES {
                    return false;
                }
            }
            true
        };
        let walked = match self.folder(asked) {
            Some(start) => walk(&start, WALK_TIME, |place, below| {
                let wanted = like
                    .as_ref()
                    .is_none_or(|like| like.is_match(below) || like.is_match(&place.shown));
                !wanted || look(place)
            }),
            None => {
                let file = self.file(asked).ok_or(OUTSIDE)?;
                look(&file);
                Walked::default()
            }
        };
        if text.is_empty() {
            text.push_str("Nothing found.");
        }
        if count >= MATCHES || text.len() >= ANSWER_BYTES {
            text.push_str(
                "\n(There may be more. Narrow the pattern, path or glob to see the rest.)",
            );
        }
        Ok(Content::Text(text + walked.note()))
    }

    fn list(&self, args: &Value) -> Said {
        let asked = args["path"].as_str().map(str::trim).unwrap_or_default();
        let Some(start) = self.folder(asked) else {
            return Err(match self.file(asked) {
                Some(_) => "This is a file. Read it with read_file.".into(),
                None if self.folders.is_empty() => GONE.into(),
                None => OUTSIDE.into(),
            });
        };
        let mut names = Vec::new();
        let mut walked = Walked::default();
        if let Some(like) = like(args)? {
            walked = walk(&start, WALK_TIME, |place, below| {
                if like.is_match(below) || like.is_match(&place.shown) {
                    names.push(place.shown.clone());
                }
                names.len() <= ENTRIES
            });
        } else {
            let entries = std::fs::read_dir(&start.path)
                .map_err(|error| format!("The folder could not be read: {error}"))?;
            for entry in entries.flatten().take(WALK_ENTRIES) {
                let name = entry.file_name().to_string_lossy().into_owned();
                let folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
                names.push(if folder { name + "/" } else { name });
            }
            names.sort_by_key(|name| (!name.ends_with('/'), name.to_lowercase()));
        }
        let more = names.len() > ENTRIES;
        names.truncate(ENTRIES);
        let mut text = names.join("\n");
        if names.is_empty() {
            text.push_str("Nothing there.");
        }
        if more {
            text.push_str(&format!(
                "\n(The first {ENTRIES}. Name a folder below to see the rest.)"
            ));
        }
        Ok(Content::Text(text + walked.note()))
    }

    /// The regular file `asked` names: by its path, or by the end of a path that only one file
    /// has.
    fn file(&self, asked: &str) -> Option<Place> {
        self.folders.iter().enumerate().find_map(|(index, folder)| {
            match place::find(folder, asked) {
                Some(found) => found.file.then(|| self.place(index, found.path)),
                None => self.only(index, &place::ending(asked)?),
            }
        })
    }

    fn only(&self, index: usize, ending: &str) -> Option<Place> {
        let start = self.place(index, self.folders[index].root().to_path_buf());
        let mut one = None;
        let mut more = false;
        let walked = walk(&start, NAME_TIME, |place, below| {
            if place::ends_with(below, ending) {
                more = one.is_some();
                one = Some(Place {
                    path: place.path.clone(),
                    shown: place.shown.clone(),
                });
            }
            !more
        });
        one.filter(|_| !more && !walked.cut)
    }

    /// The folder `asked` names. Nothing at all is the chat's own.
    fn folder(&self, asked: &str) -> Option<Place> {
        if asked.is_empty() {
            let own = self.folders.first()?;
            return Some(self.place(0, own.root().to_path_buf()));
        }
        self.folders.iter().enumerate().find_map(|(index, folder)| {
            let found = place::find(folder, asked).filter(|found| found.folder)?;
            Some(self.place(index, found.path))
        })
    }

    fn place(&self, index: usize, path: PathBuf) -> Place {
        let below = path
            .strip_prefix(self.folders[index].root())
            .map(slashes)
            .unwrap_or_default();
        Place {
            shown: self.shown(index, &below),
            path,
        }
    }

    fn shown(&self, index: usize, below: &str) -> String {
        if index == 0 {
            return below.to_owned();
        }
        let folder = self.folders[index].shown().replace('\\', "/");
        if below.is_empty() {
            folder
        } else {
            format!("{folder}/{below}")
        }
    }
}

/// How a walk went.
#[derive(Default)]
struct Walked {
    entries: usize,
    cut: bool,
}

impl Walked {
    fn note(&self) -> &'static str {
        if self.cut {
            "\n(The folder is large and not all of it was looked at. Name a folder below as path.)"
        } else {
            ""
        }
    }
}

/// Every file below `start`, in order, with its path from there, until `visit` has enough or `time`
/// is over. No link is followed.
fn walk(start: &Place, time: Duration, mut visit: impl FnMut(&Place, &str) -> bool) -> Walked {
    let until = Instant::now() + time;
    let mut walked = Walked::default();
    let mut open = vec![(start.path.clone(), String::new(), 0)];
    while let Some((path, below, depth)) = open.pop() {
        let Ok(entries) = std::fs::read_dir(&path) else {
            continue;
        };
        let mut entries: Vec<_> = entries
            .flatten()
            .take(WALK_ENTRIES)
            .filter_map(|entry| Some((entry.file_name(), entry.file_type().ok()?)))
            .collect();
        entries.sort_by(|one, two| one.0.cmp(&two.0));
        let mut folders = Vec::new();
        for (name, kind) in entries {
            walked.entries += 1;
            if walked.entries > WALK_ENTRIES || Instant::now() > until {
                walked.cut = true;
                return walked;
            }
            let text = name.to_string_lossy();
            let below = if below.is_empty() {
                text.clone().into_owned()
            } else {
                format!("{below}/{text}")
            };
            let path = path.join(&name);
            if kind.is_dir() {
                if depth < WALK_DEPTH && !LEFT_OUT.contains(&text.as_ref()) {
                    folders.push((path, below, depth + 1));
                }
            } else if kind.is_file() {
                let shown = if start.shown.is_empty() {
                    below.clone()
                } else {
                    format!("{}/{below}", start.shown)
                };
                if !visit(&Place { path, shown }, &below) {
                    return walked;
                }
            }
        }
        open.extend(folders.into_iter().rev());
    }
    walked
}

/// A file's bytes for a search. `None` for one that is large, not text, or gone by now.
fn searched(path: &Path) -> Option<Vec<u8>> {
    if picture(path).is_some() {
        return None;
    }
    let mut bytes = Vec::new();
    let file = File::open(path).ok()?;
    if file.metadata().ok()?.len() > SEARCHED_BYTES {
        return None;
    }
    file.take(SEARCHED_BYTES).read_to_end(&mut bytes).ok()?;
    let head = &bytes[..bytes.len().min(8 * 1024)];
    (!head.contains(&0)).then_some(bytes)
}

/// Reads one line and keeps the beginning of it. `false` at the end of the file.
fn next_line(from: &mut impl BufRead, kept: &mut Vec<u8>) -> io::Result<bool> {
    kept.clear();
    let mut any = false;
    loop {
        let bytes = from.fill_buf()?;
        if bytes.is_empty() {
            return Ok(any);
        }
        any = true;
        let end = bytes.iter().position(|byte| *byte == b'\n');
        let line = &bytes[..end.unwrap_or(bytes.len())];
        let room = (LINE_CHARS * 4 + 4).saturating_sub(kept.len());
        kept.extend_from_slice(&line[..line.len().min(room)]);
        let read = end.map_or(bytes.len(), |end| end + 1);
        from.consume(read);
        if end.is_some() {
            if kept.last() == Some(&b'\r') {
                kept.pop();
            }
            return Ok(true);
        }
    }
}

/// The `glob` of a request, as a pattern over a path with `/` between its parts. Without a `/` it
/// names files in any folder. It only picks from what a walk found and is never opened, and one
/// that means to climb out of the folder is told so.
fn like(args: &Value) -> Result<Option<regex::Regex>, String> {
    let glob = args["glob"].as_str().map(str::trim).unwrap_or_default();
    let glob = if cfg!(windows) {
        glob.replace('\\', "/")
    } else {
        glob.to_owned()
    };
    let glob = glob.trim_start_matches("./");
    if glob.is_empty() {
        return Ok(None);
    }
    let elsewhere = glob.starts_with('/') || (cfg!(windows) && glob.contains(':'));
    if elsewhere || glob.split('/').any(|part| part == "..") {
        return Err(CLIMBS.into());
    }
    let mut pattern = String::from(if glob.contains('/') { "^" } else { "(?:^|/)" });
    let mut chars = glob.chars().peekable();
    let mut groups = 0;
    while let Some(next) = chars.next() {
        match next {
            '*' if chars.next_if_eq(&'*').is_some() => {
                pattern.push_str(if chars.next_if_eq(&'/').is_some() {
                    "(?:.*/)?"
                } else {
                    ".*"
                });
            }
            '*' => pattern.push_str("[^/]*"),
            '?' => pattern.push_str("[^/]"),
            '{' => {
                groups += 1;
                pattern.push_str("(?:");
            }
            '}' if groups > 0 => {
                groups -= 1;
                pattern.push(')');
            }
            ',' if groups > 0 => pattern.push('|'),
            other => pattern.push_str(&regex::escape(other.encode_utf8(&mut [0; 4]))),
        }
    }
    pattern.push('$');
    regex::RegexBuilder::new(&pattern)
        .case_insensitive(cfg!(windows))
        .size_limit(1 << 20)
        .build()
        .map(Some)
        .map_err(|_| "The glob cannot be read. Use one like *.rs or src/**/*.{ts,tsx}.".into())
}

fn picture(path: &Path) -> Option<&'static str> {
    let kind = path.extension()?.to_str()?.to_ascii_lowercase();
    match kind.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn slashes(path: &Path) -> String {
    path.components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} bytes")
    } else {
        format!("{} KB", bytes / 1024)
    }
}

fn cut(line: &str, chars: usize) -> std::borrow::Cow<'_, str> {
    match line.char_indices().nth(chars) {
        Some((end, _)) => format!("{} [cut]", &line[..end]).into(),
        None => line.into(),
    }
}

#[cfg(test)]
mod tests;
