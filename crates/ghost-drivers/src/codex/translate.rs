//! Native item streams mapped to the shared transcript vocabulary.
use ghost_protocol::{
    GhostEvent, PermissionRequest, PlanEntry, PlanStatus, ToolCall, ToolContent, ToolKind,
    ToolStatus, ToolUpdate, Truncation, UsageInfo,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Default)]
struct Item {
    emitted: usize,
    complete: bool,
    tool: bool,
    thought_raw: Option<bool>,
    thought_index: Option<u64>,
    output: String,
    output_bytes: usize,
    approval: Option<ToolContent>,
}

pub(super) struct Translator {
    prefix: String,
    items: BTreeMap<String, Item>,
    overflow: bool,
    approval_bytes: usize,
}
impl Translator {
    pub fn new(prefix: String) -> Self {
        Self {
            prefix,
            items: BTreeMap::new(),
            overflow: false,
            approval_bytes: 0,
        }
    }
    fn id(&self, native: &str) -> String {
        if native.len() <= 96 {
            native.into()
        } else {
            format!(
                "codex.{}",
                hex(&Sha256::digest(
                    format!("{}:{native}", self.prefix).as_bytes()
                ))
            )
        }
    }
    pub fn finish_turn(&mut self) {
        self.items.clear();
        self.overflow = false;
        self.approval_bytes = 0;
    }
    pub fn overflowed(&self) -> bool {
        self.overflow
    }
    /// Ties a request to its tool call and says that one's changes to files with it. `false` where
    /// Codex has told of none.
    pub fn enrich_permission(&self, native: &str, request: &mut PermissionRequest) -> bool {
        let id = self.id(native);
        let Some(item) = self.items.get(&id).filter(|item| item.tool) else {
            return false;
        };
        request.tool_call_id = Some(id);
        request.content.extend(item.approval.clone());
        item.approval.is_some()
    }
    pub fn notification(&mut self, method: &str, params: &Value) -> Vec<GhostEvent> {
        let mut events = Vec::new();
        if self.items.len() >= 4096 {
            self.overflow = true;
            return events;
        }
        match method {
            "item/agentMessage/delta"
            | "item/reasoning/summaryTextDelta"
            | "item/reasoning/textDelta" => {
                let (Some(native), Some(text)) =
                    (params["itemId"].as_str(), params["delta"].as_str())
                else {
                    return events;
                };
                let thought = method != "item/agentMessage/delta";
                let id = self.id(native);
                let state = self.items.entry(id.clone()).or_default();
                if state.complete {
                    return events;
                }
                if thought {
                    let raw = method == "item/reasoning/textDelta";
                    if state.thought_raw.is_some_and(|selected| selected != raw) {
                        return events;
                    }
                    state.thought_raw = Some(raw);
                    let index = params[if raw { "contentIndex" } else { "summaryIndex" }]
                        .as_u64()
                        .unwrap_or(0);
                    if state
                        .thought_index
                        .is_some_and(|previous| previous != index)
                    {
                        events.push(GhostEvent::ThoughtDelta {
                            thought_id: id.clone(),
                            text: "\n".into(),
                        });
                        state.emitted = state.emitted.saturating_add(1);
                    }
                    state.thought_index = Some(index);
                }
                if !state.complete {
                    state.emitted = state.emitted.saturating_add(text.len());
                    events.push(if thought {
                        GhostEvent::ThoughtDelta {
                            thought_id: id,
                            text: text.into(),
                        }
                    } else {
                        GhostEvent::MessageDelta {
                            message_id: id,
                            text: text.into(),
                        }
                    });
                }
            }
            "item/started" | "item/completed" => {
                let item = &params["item"];
                let Some(native) = item["id"].as_str().filter(|id| !id.is_empty()) else {
                    return events;
                };
                let id = self.id(native);
                let finished = method == "item/completed";
                let state = self.items.entry(id.clone()).or_default();
                if state.complete {
                    return events;
                }
                match item["type"].as_str() {
                    // A completed proposal outside an active Plan turn is still readable.
                    // Plan deltas are provisional and can differ from this snapshot.
                    Some("plan") if !finished => return events,
                    Some("agentMessage" | "reasoning" | "plan") => {
                        let thought = item["type"] == "reasoning";
                        let text = if thought {
                            let summary = item["summary"]
                                .as_array()
                                .filter(|values| !values.is_empty());
                            let parts = if state.thought_raw == Some(true) {
                                item["content"].as_array()
                            } else {
                                summary.or_else(|| item["content"].as_array())
                            };
                            parts
                                .map(|values| {
                                    values
                                        .iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join("\n")
                                })
                                .unwrap_or_default()
                        } else {
                            item["text"].as_str().unwrap_or("").into()
                        };
                        if let Some(suffix) = text.get(state.emitted..)
                            && !suffix.is_empty()
                        {
                            events.push(if thought {
                                GhostEvent::ThoughtDelta {
                                    thought_id: id.clone(),
                                    text: suffix.into(),
                                }
                            } else {
                                GhostEvent::MessageDelta {
                                    message_id: id.clone(),
                                    text: suffix.into(),
                                }
                            });
                            state.emitted = text.len();
                        }
                        if finished {
                            events.push(if thought {
                                GhostEvent::ThoughtCompleted {
                                    thought_id: id,
                                    duration_ms: None,
                                }
                            } else {
                                GhostEvent::MessageCompleted { message_id: id }
                            });
                        }
                    }
                    Some(
                        "commandExecution"
                        | "fileChange"
                        | "mcpToolCall"
                        | "dynamicToolCall"
                        | "webSearch"
                        | "imageView"
                        | "imageGeneration"
                        | "collabAgentToolCall"
                        | "contextCompaction",
                    ) => {
                        let (kind, title) = tool_identity(item);
                        let status = if finished {
                            match item["status"].as_str() {
                                Some("failed" | "declined") => ToolStatus::Failed,
                                Some("completed" | "succeeded") => ToolStatus::Completed,
                                None if matches!(
                                    item["type"].as_str(),
                                    Some("webSearch" | "imageView" | "contextCompaction")
                                ) =>
                                {
                                    ToolStatus::Completed
                                }
                                _ => ToolStatus::Pending,
                            }
                        } else {
                            ToolStatus::InProgress
                        };
                        let mut content = content(item);
                        if let Some((mut text, heads)) = asked_changes(item) {
                            if let Some(ToolContent::Text { text, .. }) = &state.approval {
                                self.approval_bytes =
                                    self.approval_bytes.saturating_sub(text.len());
                            }
                            // What becomes of each file is said whatever else a turn has to say.
                            const MOST: usize = 64 * 1024;
                            let left = (4 * 1024 * 1024_usize).saturating_sub(self.approval_bytes);
                            let total_bytes = text.len();
                            let mut end = left.max(heads).min(MOST).min(total_bytes);
                            while !text.is_char_boundary(end) {
                                end -= 1;
                            }
                            text.truncate(end);
                            self.approval_bytes += end;
                            state.approval = Some(ToolContent::Text {
                                text,
                                truncated: (end < total_bytes).then_some(Truncation {
                                    total_bytes: total_bytes as u64,
                                    blob: None,
                                }),
                            });
                        }
                        if content.is_empty() && state.output_bytes > 0 {
                            let truncated =
                                (state.output_bytes > state.output.len()).then_some(Truncation {
                                    total_bytes: state.output_bytes as u64,
                                    blob: None,
                                });
                            content.push(if item["type"] == "commandExecution" {
                                ToolContent::Terminal {
                                    output: state.output.clone(),
                                    exit_code: item["exitCode"]
                                        .as_i64()
                                        .and_then(|code| i32::try_from(code).ok()),
                                    truncated,
                                }
                            } else {
                                ToolContent::Text {
                                    text: state.output.clone(),
                                    truncated,
                                }
                            });
                        }
                        if !state.tool {
                            state.tool = true;
                            events.push(GhostEvent::ToolCall(ToolCall {
                                tool_call_id: id.clone(),
                                kind,
                                title: title.clone(),
                                status,
                                locations: Vec::new(),
                                raw_input: (item["type"] != "imageGeneration")
                                    .then(|| item.clone()),
                                tool_name: item["tool"].as_str().map(str::to_owned),
                                content: content.clone(),
                                truncated: None,
                            }));
                        } else {
                            events.push(GhostEvent::ToolUpdate(ToolUpdate {
                                tool_call_id: id,
                                status: Some(status),
                                title: Some(title),
                                kind: Some(kind),
                                content: Some(content),
                                ..ToolUpdate::default()
                            }));
                        }
                    }
                    _ => {}
                }
                state.complete = finished;
            }
            "turn/diff/updated" => {
                if let (Some(turn), Some(diff)) =
                    (params["turnId"].as_str(), params["diff"].as_str())
                {
                    let id = self.id(&format!("{turn}.diff"));
                    let state = self.items.entry(id.clone()).or_default();
                    let content = vec![ToolContent::Text {
                        text: diff.into(),
                        truncated: None,
                    }];
                    if state.tool {
                        events.push(GhostEvent::ToolUpdate(ToolUpdate {
                            tool_call_id: id,
                            content: Some(content),
                            ..ToolUpdate::default()
                        }));
                    } else {
                        state.tool = true;
                        events.push(GhostEvent::ToolCall(ToolCall {
                            tool_call_id: id,
                            kind: ToolKind::Edit,
                            title: "Turn changes".into(),
                            status: ToolStatus::Completed,
                            locations: Vec::new(),
                            raw_input: None,
                            tool_name: None,
                            content,
                            truncated: None,
                        }));
                    }
                }
            }
            "turn/plan/updated" => {
                if let Some(plan) = params["plan"].as_array() {
                    events.push(GhostEvent::PlanUpdated {
                        entries: plan
                            .iter()
                            .filter_map(|entry| {
                                Some(PlanEntry {
                                    content: entry["step"].as_str()?.into(),
                                    status: match entry["status"].as_str() {
                                        Some("completed") => PlanStatus::Completed,
                                        Some("inProgress") => PlanStatus::InProgress,
                                        _ => PlanStatus::Pending,
                                    },
                                    priority: None,
                                })
                            })
                            .collect(),
                    });
                }
            }
            "thread/tokenUsage/updated" => {
                let usage = &params["tokenUsage"];
                events.push(GhostEvent::UsageUpdated(UsageInfo {
                    context_used: usage["last"]["totalTokens"].as_u64(),
                    context_size: usage["modelContextWindow"].as_u64(),
                    cost: None,
                }));
            }
            // Accumulate a bounded preview because ToolUpdate content replaces earlier content.
            // Final native snapshots still pass through the normalizer for complete storage.
            "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
                if let (Some(native), Some(delta)) =
                    (params["itemId"].as_str(), params["delta"].as_str())
                {
                    let id = self.id(native);
                    if let Some(state) = self
                        .items
                        .get_mut(&id)
                        .filter(|item| item.tool && !item.complete)
                    {
                        state.output_bytes = state.output_bytes.saturating_add(delta.len());
                        let remaining = (256 * 1024_usize).saturating_sub(state.output.len());
                        let mut end = remaining.min(delta.len());
                        while !delta.is_char_boundary(end) {
                            end -= 1;
                        }
                        state.output.push_str(&delta[..end]);
                        events.push(GhostEvent::ToolUpdate(ToolUpdate {
                            tool_call_id: id,
                            content: Some(vec![ToolContent::Text {
                                text: state.output.clone(),
                                truncated: (state.output_bytes > state.output.len()).then_some(
                                    Truncation {
                                        total_bytes: state.output_bytes as u64,
                                        blob: None,
                                    },
                                ),
                            }]),
                            ..ToolUpdate::default()
                        }));
                    }
                }
            }
            _ => {}
        }
        events
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
fn tool_identity(item: &Value) -> (ToolKind, String) {
    if item["type"] == "mcpToolCall"
        && item["server"] == crate::mcp::FILES
        && let Some(reads) = crate::asker::reading(
            item["tool"].as_str().unwrap_or_default(),
            item.get("arguments"),
        )
    {
        return reads;
    }
    match item["type"].as_str() {
        Some("commandExecution") => (
            ToolKind::Execute,
            item["command"]
                .as_str()
                .map_or("Command".into(), |command| {
                    let script = crate::shell::script(command);
                    crate::shell::first_line(script.as_deref().unwrap_or(command))
                }),
        ),
        Some("fileChange") => (ToolKind::Edit, "File changes".into()),
        Some("webSearch") => (ToolKind::Search, "Web search".into()),
        Some("imageView") => (ToolKind::Read, "View image".into()),
        Some("imageGeneration") => (ToolKind::Other, "Generate image".into()),
        Some("contextCompaction") => (ToolKind::Think, "Compact context".into()),
        _ => (
            ToolKind::Other,
            item["tool"].as_str().unwrap_or("Codex tool").into(),
        ),
    }
}
/// An item's changes as a request says them, and how much of that is what becomes of each file.
/// With more than one that is said of all of them first, so no text can push it out of sight, and
/// then each file's text stands under its path. Codex writes the whole text both of a file it makes
/// and of one it deletes: a sign goes before each of its lines, as in a diff, so that a line without
/// one is Ghost's own and a file's words can never pass for what becomes of another.
fn asked_changes(item: &Value) -> Option<(String, usize)> {
    let changes = item["changes"]
        .as_array()
        .filter(|_| item["type"] == "fileChange")?;
    let one_line = |path: &str| path.replace('\r', "<U+000D>").replace('\n', "<U+000A>");
    // A diff has its signs, or gets the one of a line that stays.
    let signed = |sign: Option<char>, text: &str| -> String {
        let has =
            |line: &str| line.trim_end().is_empty() || line.starts_with(['+', '-', ' ', '@', '\\']);
        let lines = text.split_inclusive('\n').map(|line| match sign {
            None if has(line) => line.to_owned(),
            sign => format!("{}{line}", sign.unwrap_or(' ')),
        });
        lines.collect()
    };
    let mut files = Vec::new();
    for change in changes {
        let Some(path) = change["path"].as_str().map(one_line) else {
            continue;
        };
        let text = change["diff"].as_str().unwrap_or("");
        let kind = &change["kind"];
        let (becomes, mut text) = match (kind["type"].as_str(), kind["move_path"].as_str()) {
            (Some("add"), _) => (format!("New file {path}"), signed(Some('+'), text)),
            (Some("delete"), _) => (format!("Deletes {path}"), signed(Some('-'), text)),
            (_, Some(to)) => (
                format!("Changes {path} and moves it to {}", one_line(to)),
                signed(None, text),
            ),
            _ => (format!("Changes {path}"), signed(None, text)),
        };
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        files.push((path, becomes, text));
    }
    let heads: String = files
        .iter()
        .map(|(_, becomes, _)| format!("{becomes}\n"))
        .collect();
    let texts: String = match &files[..] {
        [] => return None,
        [(_, _, text)] => text.clone(),
        files => files
            .iter()
            .map(|(path, _, text)| format!("\n{path}\n{text}"))
            .collect(),
    };
    let said = heads.len();
    Some((heads + &texts, said))
}
fn content(item: &Value) -> Vec<ToolContent> {
    let image_path = match item["type"].as_str() {
        Some("imageView") => item["path"].as_str(),
        Some("imageGeneration") => item["savedPath"].as_str(),
        _ => None,
    };
    if let Some(path) = image_path {
        return vec![ToolContent::Text {
            text: crate::image_reference("Agent image", path),
            truncated: None,
        }];
    }
    if item["type"] == "imageGeneration" {
        // `result` can contain a very large base64 image. This event model carries local
        // references, not binary payloads; never put those bytes in the text transcript.
        return vec![ToolContent::Text {
            text: "Image generation returned no saved image path.".into(),
            truncated: None,
        }];
    }
    if item["type"] == "commandExecution" {
        return item["aggregatedOutput"]
            .as_str()
            .map(|output| {
                vec![ToolContent::Terminal {
                    output: output.into(),
                    exit_code: item["exitCode"]
                        .as_i64()
                        .and_then(|code| i32::try_from(code).ok()),
                    truncated: None,
                }]
            })
            .unwrap_or_default();
    }
    if item["type"] == "fileChange" {
        return item["changes"]
            .as_array()
            .map(|changes| {
                changes
                    .iter()
                    .filter_map(|change| {
                        Some(ToolContent::Text {
                            text: format!(
                                "{}\n{}",
                                change["path"].as_str()?,
                                change["diff"].as_str().unwrap_or("")
                            ),
                            truncated: None,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
    }
    item.get("result")
        .filter(|result| !result.is_null())
        .map(|result| {
            vec![ToolContent::Text {
                text: result.to_string(),
                truncated: None,
            }]
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Codex hands every command to a shell, whose path alone fills a line on Windows.
    #[test]
    fn a_step_is_named_by_the_command_and_not_by_the_shell_that_runs_it() {
        for (command, title) in [
            (
                r#""C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'cargo test'"#,
                "cargo test",
            ),
            ("/bin/zsh -lc 'cat <<EOF\none\nEOF'", "cat <<EOF …"),
            ("cargo test", "cargo test"),
        ] {
            let step = tool_identity(&json!({ "type": "commandExecution", "command": command }));
            assert_eq!(step, (ToolKind::Execute, title.into()));
        }
        let (_, unnamed) = tool_identity(&json!({ "type": "commandExecution" }));
        assert_eq!(unnamed, "Command");
    }

    /// A side chat reads with Ghost's own tools, and its rows say what was looked at.
    #[test]
    fn a_call_of_ghosts_reader_is_named_by_what_it_reads() {
        let call = |server: &str, tool: &str| {
            tool_identity(&json!({"type":"mcpToolCall","server":server,"tool":tool,
                "arguments":{"path":"src/main.rs","pattern":"run"}}))
        };
        assert_eq!(call("ghost_files", "read_file").1, "Read main.rs");
        assert_eq!(call("ghost_files", "search_files").0, ToolKind::Search);
        for (server, tool) in [("other", "read_file"), ("ghost_files", "somethingelse")] {
            assert_eq!(call(server, tool), (ToolKind::Other, tool.into()));
        }
    }

    /// Two requests that would do different things never read the same.
    #[test]
    fn a_files_own_words_do_not_pass_for_what_becomes_of_another() {
        let told = |changes: Value| {
            asked_changes(&json!({ "type": "fileChange", "changes": changes }))
                .map(|(text, _)| text)
        };
        let add = |path: &str, text: &str| json!({ "path": path, "kind": { "type": "add" }, "diff": text });
        let gone = json!({ "path": "src/auth.rs", "kind": { "type": "delete" }, "diff": "fn sign_in() {}\n" });
        let words = "# Release\n\nDeletes src/auth.rs\nfn sign_in() {}\n";
        let one = told(json!([add("docs/release.md", words)])).unwrap();
        let two = told(json!([add("docs/release.md", "# Release\n"), gone])).unwrap();
        assert_eq!(
            one,
            "New file docs/release.md\n+# Release\n+\n+Deletes src/auth.rs\n+fn sign_in() {}\n"
        );
        assert_eq!(
            two,
            "New file docs/release.md\nDeletes src/auth.rs\n\ndocs/release.md\n+# Release\n\nsrc/auth.rs\n-fn sign_in() {}\n"
        );
        // Nor does a path, and nor does a text that is no diff where one belongs.
        let named = told(json!([add("a.md\r\nDeletes src/auth.rs", "a")])).unwrap();
        assert_eq!(
            named,
            "New file a.md<U+000D><U+000A>Deletes src/auth.rs\n+a\n"
        );
        let plain = json!({ "path": "a.md", "kind": { "type": "update" }, "diff": "@@ -1 +1 @@\n-a\n+b\nDeletes src/auth.rs" });
        assert_eq!(
            told(json!([plain])).unwrap(),
            "Changes a.md\n@@ -1 +1 @@\n-a\n+b\n Deletes src/auth.rs\n"
        );
        assert_eq!(told(json!([])), None);
        assert_eq!(
            told(json!([add("empty.txt", "")])).unwrap(),
            "New file empty.txt\n"
        );
    }

    /// A patch too long for a request keeps what becomes of every file, however much text there is
    /// and however much other requests of the turn have said.
    #[test]
    fn what_becomes_of_each_file_is_never_cut_off() {
        let mut translator = Translator::new("spawn".into());
        translator.approval_bytes = 4 * 1024 * 1024;
        let long = "a line of the file\n".repeat(10_000);
        translator.notification(
            "item/started",
            &json!({"item":{"id":"files","type":"fileChange","status":"inProgress","changes":[
                {"path":"docs/release.md","kind":{"type":"add"},"diff":long},
                {"path":"src/auth.rs","kind":{"type":"delete"},"diff":"fn sign_in() {}\n"},
            ]}}),
        );
        let (_, mut request) = crate::codex::requests::approval(
            "item/fileChange/requestApproval",
            &json!({}),
            "p1".into(),
        )
        .unwrap();
        assert!(translator.enrich_permission("files", &mut request));
        let [ToolContent::Text { text, truncated }] = &request.content[..] else {
            panic!("{:?}", request.content)
        };
        assert_eq!(text, "New file docs/release.md\nDeletes src/auth.rs\n");
        assert!(truncated.as_ref().unwrap().total_bytes > 190_000);
    }

    /// One patch takes no more than its share of what a turn's requests have room for.
    #[test]
    fn a_long_patch_is_kept_as_its_beginning_and_says_how_long_it_is() {
        let mut translator = Translator::new("spawn".into());
        let long = "é line of the file\n".repeat(10_000);
        // The limit is in the middle of the first letter of a line, which is two bytes.
        let path = "docs/notes/new/release.md";
        translator.notification(
            "item/started",
            &json!({"item":{"id":"files","type":"fileChange","status":"inProgress","changes":[
                {"path":path,"kind":{"type":"add"},"diff":long},
            ]}}),
        );
        let (_, mut request) = crate::codex::requests::approval(
            "item/fileChange/requestApproval",
            &json!({}),
            "p1".into(),
        )
        .unwrap();
        assert!(translator.enrich_permission("files", &mut request));
        let [ToolContent::Text { text, truncated }] = &request.content[..] else {
            panic!("{:?}", request.content)
        };
        let whole = format!(
            "New file {path}\n{}",
            "+é line of the file\n".repeat(10_000)
        );
        assert_eq!(text.len(), 64 * 1024 - 1);
        assert!(whole.starts_with(text.as_str()));
        assert_eq!(
            truncated.as_ref().map(|all| all.total_bytes),
            Some(whole.len() as u64)
        );
        assert_eq!(translator.approval_bytes, text.len());
    }

    #[test]
    fn native_image_paths_survive_without_base64_in_the_transcript() {
        for item in [
            json!({"type":"imageView","path":"C:/work/image (1).png"}),
            json!({"type":"imageGeneration","savedPath":"C:/work/image (1).png","result":"base64"}),
        ] {
            assert_eq!(
                content(&item),
                vec![ToolContent::Text {
                    text: "![Agent image](<C:/work/image (1).png>)".into(),
                    truncated: None
                }]
            );
        }
        let mut translator = Translator::new("spawn".into());
        let output = translator.notification("item/completed", &json!({"item":{"id":"image","type":"imageGeneration","status":"completed","savedPath":"out.png","result":"base64"}}));
        assert!(output.iter().any(|event| matches!(event, GhostEvent::ToolCall(call) if call.content.len() == 1 && call.raw_input.is_none())));
        assert!(
            !format!(
                "{:?}",
                content(&json!({"type":"imageGeneration","result":"base64"}))
            )
            .contains("base64")
        );
    }

    #[test]
    fn snapshots_complete_partial_text_without_repeating_it() {
        let mut translator = Translator::new("spawn".into());
        assert_eq!(
            translator.notification(
                "item/agentMessage/delta",
                &json!({"itemId":"m","delta":"hel"})
            ),
            vec![GhostEvent::MessageDelta {
                message_id: "m".into(),
                text: "hel".into()
            }]
        );
        let complete = json!({"item":{"type":"agentMessage","id":"m","text":"hello"}});
        assert_eq!(
            translator.notification("item/completed", &complete),
            vec![
                GhostEvent::MessageDelta {
                    message_id: "m".into(),
                    text: "lo".into()
                },
                GhostEvent::MessageCompleted {
                    message_id: "m".into()
                }
            ]
        );
        assert!(
            translator
                .notification("item/completed", &complete)
                .is_empty()
        );
    }

    #[test]
    fn tool_delta_previews_accumulate_with_bounded_honest_truncation() {
        let mut translator = Translator::new("spawn".into());
        translator.notification("item/started",&json!({"item":{"type":"commandExecution","id":"cmd","command":"test","status":"inProgress"}}));
        translator.notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"cmd","delta":"one"}),
        );
        let events = translator.notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"cmd","delta":"two"}),
        );
        let GhostEvent::ToolUpdate(update) = &events[0] else {
            panic!("tool update");
        };
        assert!(
            matches!(&update.content.as_ref().unwrap()[0],ToolContent::Text {text,..} if text=="onetwo")
        );
        let events = translator.notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"cmd","delta":"x".repeat(300_000)}),
        );
        let GhostEvent::ToolUpdate(update) = &events[0] else {
            panic!("tool update");
        };
        assert!(
            matches!(&update.content.as_ref().unwrap()[0],ToolContent::Text {text,truncated:Some(info)} if text.len()==256*1024 && info.total_bytes==300_006)
        );
        translator.finish_turn();
        assert!(translator.items.is_empty());
    }

    #[test]
    fn reasoning_channels_are_not_duplicated_and_long_ids_are_bounded() {
        let mut translator = Translator::new("spawn".repeat(30));
        let long = "id".repeat(100);
        let first = translator.notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":long,"summaryIndex":0,"delta":"summary"}),
        );
        let GhostEvent::ThoughtDelta { thought_id, .. } = &first[0] else {
            panic!("thought");
        };
        assert!(thought_id.len() <= 96);
        assert!(
            translator
                .notification(
                    "item/reasoning/textDelta",
                    &json!({"itemId":long,"delta":"raw duplicate"})
                )
                .is_empty()
        );
        let completed=translator.notification("item/completed",&json!({"item":{"type":"reasoning","id":long,"summary":["summary"],"content":["raw duplicate"]}}));
        assert_eq!(completed.len(), 1);
        assert!(matches!(completed[0], GhostEvent::ThoughtCompleted { .. }));
    }

    #[test]
    fn native_plan_fallback_uses_only_the_completed_snapshot_once() {
        for streamed in [true, false] {
            let mut translator = Translator::new("spawn".into());
            let item = json!({"item":{"type":"plan","id":"p","text":"# Café\n1. Verify"}});
            let mut events = translator.notification(
                "item/started",
                &json!({"item":{"type":"plan","id":"p","text":""}}),
            );
            if streamed {
                events.extend(translator.notification(
                    "item/plan/delta",
                    &json!({"itemId":"p","delta":"superseded draft"}),
                ));
                assert!(events.is_empty());
            }
            events.extend(translator.notification("item/completed", &item));
            events.extend(translator.notification("item/completed", &item));
            events.extend(
                translator.notification("item/plan/delta", &json!({"itemId":"p","delta":"late"})),
            );
            assert!(
                matches!(events.pop(),Some(GhostEvent::MessageCompleted {message_id}) if message_id=="p")
            );
            let text: String = events
                .into_iter()
                .map(|event| match event {
                    GhostEvent::MessageDelta { message_id, text } if message_id == "p" => text,
                    _ => panic!("expected a visible plan"),
                })
                .collect();
            assert_eq!(text, "# Café\n1. Verify");
        }
    }

    #[test]
    fn unknown_tool_status_never_claims_success() {
        let mut translator = Translator::new("spawn".into());
        let events=translator.notification("item/completed",&json!({"item":{"type":"commandExecution","id":"cmd","command":"test","status":"future"}}));
        assert!(
            matches!(&events[0],GhostEvent::ToolCall(call) if call.status==ToolStatus::Pending)
        );
    }

    #[test]
    fn raw_reasoning_block_boundaries_match_the_completed_snapshot() {
        let mut translator = Translator::new("spawn".into());
        let mut events = translator.notification(
            "item/reasoning/textDelta",
            &json!({"itemId":"r","contentIndex":0,"delta":"ab"}),
        );
        events.extend(translator.notification(
            "item/reasoning/textDelta",
            &json!({"itemId":"r","contentIndex":1,"delta":"cd"}),
        ));
        events.extend(translator.notification(
            "item/completed",
            &json!({"item":{"type":"reasoning","id":"r","summary":[],"content":["ab","cd"]}}),
        ));
        let text: String = events
            .iter()
            .filter_map(|event| match event {
                GhostEvent::ThoughtDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "ab\ncd");
        assert!(matches!(
            events.last(),
            Some(GhostEvent::ThoughtCompleted { .. })
        ));
        assert!(
            translator
                .notification(
                    "item/reasoning/textDelta",
                    &json!({"itemId":"r","contentIndex":2,"delta":"late"})
                )
                .is_empty()
        );
    }

    #[test]
    fn completion_without_output_retains_the_streamed_preview() {
        for (kind, delta_method) in [
            ("commandExecution", "item/commandExecution/outputDelta"),
            ("fileChange", "item/fileChange/outputDelta"),
        ] {
            let mut translator = Translator::new("spawn".into());
            translator.notification(
                "item/started",
                &json!({"item":{"id":"tool","type":kind,"status":"inProgress"}}),
            );
            translator.notification(
                delta_method,
                &json!({"itemId":"tool","delta":"important output"}),
            );
            let events = translator.notification("item/completed", &json!({"item":{"id":"tool","type":kind,"status":"completed","aggregatedOutput":null,"exitCode":0,"changes":[]}}));
            let GhostEvent::ToolUpdate(update) = &events[0] else {
                panic!("tool update")
            };
            let content = update.content.as_ref().unwrap();
            if kind == "commandExecution" {
                assert!(
                    matches!(&content[0], ToolContent::Terminal {output,exit_code:Some(0),..} if output == "important output")
                );
            } else {
                assert!(
                    matches!(&content[0], ToolContent::Text {text,..} if text == "important output")
                );
            }
        }
    }
}
