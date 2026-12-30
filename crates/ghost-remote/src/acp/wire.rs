//! JSON-RPC to the program: what is said goes out in the order it was said, saying it never waits,
//! and every request the program made gets exactly one answer.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use ghost_drivers::jsonrpc::{RpcError, codes};
use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, watch};

use crate::backend::BackendError;

/// The longest line a program may send, in bytes: a message with a picture in it. The command,
/// which carries the lines, takes no longer ones either.
pub(super) const MAX_LINE: usize = 8 * 1024 * 1024;
/// The most that may wait for a program that does not read, in bytes. Beyond it the connection
/// ends: the chats go on in Ghost, and the program opens them again when it is back.
const MAX_WAITING: usize = 32 * 1024 * 1024;

/// Codes of Ghost's own, outside the ranges JSON-RPC and the protocol keep for theirs.
const REFUSED: i64 = 403;
const UNAVAILABLE: i64 = 503;

pub(super) fn error(code: i64, message: impl Into<String>) -> RpcError {
    RpcError {
        code,
        message: message.into(),
        data: None,
    }
}

pub(super) fn invalid(message: impl Into<String>) -> RpcError {
    error(codes::INVALID_PARAMS, message)
}

/// A session Ghost does not have, or this link does not see: the same to a program.
pub(super) fn unknown(session: &str) -> RpcError {
    RpcError {
        code: codes::RESOURCE_NOT_FOUND,
        message: "Ghost has no chat with that id, or this link does not see it.".into(),
        data: Some(json!({ "sessionId": session })),
    }
}

/// The link may not do that.
pub(super) fn refused(message: impl Into<String>) -> RpcError {
    error(REFUSED, message)
}

/// Not now: it can be asked again.
pub(super) fn unavailable(message: impl Into<String>) -> RpcError {
    error(UNAVAILABLE, message)
}

/// The session ended here; its chat goes on.
pub(super) fn gone() -> RpcError {
    unavailable("Ghost let go of this session. Open it again.")
}

/// Why the app did not do it, as an answer to a request about `session`.
pub(super) fn failed(error: BackendError, session: Option<&str>) -> RpcError {
    match (error.code, session) {
        ("not_found", Some(session)) => unknown(session),
        ("invalid" | "option_invalid" | "empty" | "too_large", _) => invalid(error.message),
        ("refused" | "paused" | "removed" | "day_limit", _) => refused(error.message),
        ("unavailable" | "agent_unavailable" | "busy" | "queue_full", _) => {
            unavailable(error.message)
        }
        _ => self::error(codes::INTERNAL_ERROR, error.message),
    }
}

/// The way to the program.
#[derive(Clone)]
pub(super) struct Out(Arc<Way>);

struct Way {
    lines: mpsc::UnboundedSender<String>,
    /// Bytes said and not written yet.
    waiting: AtomicUsize,
    /// Nobody takes what is said any more.
    over: watch::Sender<bool>,
}

impl Out {
    /// Writes to `write` until the last one who speaks is gone.
    pub(super) fn new(
        mut write: impl AsyncWrite + Unpin + Send + 'static,
    ) -> (Self, tokio::task::JoinHandle<()>) {
        let (lines, mut said) = mpsc::unbounded_channel::<String>();
        let way = Arc::new(Way {
            lines,
            waiting: AtomicUsize::new(0),
            over: watch::Sender::new(false),
        });
        let ear = Arc::downgrade(&way);
        let writing = tokio::spawn(async move {
            while let Some(line) = said.recv().await {
                let sent = async {
                    write.write_all(line.as_bytes()).await?;
                    write.flush().await
                };
                let sent = sent.await;
                let Some(way) = ear.upgrade() else { continue };
                way.waiting.fetch_sub(line.len(), Ordering::AcqRel);
                if sent.is_err() {
                    way.over.send_replace(true);
                    return;
                }
            }
            let _ = write.shutdown().await;
        });
        (Self(way), writing)
    }

    fn say(&self, message: &Value) {
        let mut line = message.to_string();
        line.push('\n');
        let length = line.len();
        let waiting = self.0.waiting.fetch_add(length, Ordering::AcqRel) + length;
        if self.0.lines.send(line).is_err() || waiting > MAX_WAITING {
            self.0.over.send_replace(true);
        }
    }

    pub(super) fn answer(&self, id: &Value, result: Result<Value, RpcError>) {
        let mut answer = json!({ "jsonrpc": "2.0", "id": id });
        match result {
            Ok(result) => answer["result"] = result,
            Err(error) => {
                answer["error"] = json!({ "code": error.code, "message": error.message });
                if let Some(data) = error.data {
                    answer["error"]["data"] = data;
                }
            }
        }
        self.say(&answer);
    }

    pub(super) fn notify(&self, method: &str, params: Value) {
        self.say(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    pub(super) fn request(&self, id: &str, method: &str, params: Value) {
        self.say(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
    }

    /// Resolves when nobody takes what is said any more.
    pub(super) async fn over(&self) {
        let mut over = self.0.over.subscribe();
        let _ = over.wait_for(|over| *over).await;
    }
}

/// A request of the program's, answered once. When whatever was to answer it ended without a word,
/// it is answered with that.
pub(super) struct Reply {
    id: Value,
    answered: bool,
    out: Out,
    open: watch::Sender<usize>,
}

impl Reply {
    pub(super) fn new(id: Value, out: Out, open: &watch::Sender<usize>) -> Self {
        open.send_modify(|open| *open += 1);
        Self {
            id,
            answered: false,
            out,
            open: open.clone(),
        }
    }

    /// Whether this is the answer to the request with that id.
    pub(super) fn is(&self, id: &Value) -> bool {
        self.id == *id
    }

    pub(super) fn send(mut self, result: Result<Value, RpcError>) {
        self.answered = true;
        self.out.answer(&self.id, result);
    }
}

impl Drop for Reply {
    fn drop(&mut self) {
        if !self.answered {
            self.out.answer(&self.id, Err(gone()));
        }
        self.open.send_modify(|open| *open = open.saturating_sub(1));
    }
}

/// What came of reading a line.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Heard {
    Line(String),
    /// It was longer than [`MAX_LINE`] and is not kept.
    TooLong,
    /// The program has nothing more to say.
    End,
}

/// The program's lines. What was read of one is kept when nobody waits for the rest just now.
pub(super) struct Lines<R> {
    read: R,
    line: Vec<u8>,
    long: bool,
}

impl<R: AsyncBufRead + Unpin> Lines<R> {
    pub(super) fn new(read: R) -> Self {
        Self {
            read,
            line: Vec::new(),
            long: false,
        }
    }

    pub(super) async fn next(&mut self) -> Heard {
        loop {
            let Ok(bytes) = self.read.fill_buf().await else {
                return Heard::End;
            };
            if bytes.is_empty() {
                // A last line without an end is one a program was cut off in.
                return Heard::End;
            }
            let end = bytes.iter().position(|byte| *byte == b'\n');
            let part = &bytes[..end.unwrap_or(bytes.len())];
            if self.long || self.line.len() + part.len() > MAX_LINE {
                self.long = true;
                self.line = Vec::new();
            } else {
                self.line.extend_from_slice(part);
            }
            let used = end.map_or(bytes.len(), |end| end + 1);
            self.read.consume(used);
            if end.is_some() {
                let line = std::mem::take(&mut self.line);
                if std::mem::take(&mut self.long) {
                    return Heard::TooLong;
                }
                return Heard::Line(String::from_utf8_lossy(&line).into_owned());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_line_is_whole_however_it_comes() {
        let long = "x".repeat(MAX_LINE + 1);
        let text = format!("one\n\n{long}\nlast\ncut off");
        // A few bytes at a time, as a slow program writes.
        let mut lines = Lines::new(tokio::io::BufReader::with_capacity(4096, text.as_bytes()));
        assert_eq!(lines.next().await, Heard::Line("one".into()));
        assert_eq!(lines.next().await, Heard::Line(String::new()));
        assert_eq!(lines.next().await, Heard::TooLong);
        assert_eq!(lines.next().await, Heard::Line("last".into()));
        assert_eq!(lines.next().await, Heard::End);
    }

    #[tokio::test]
    async fn every_request_gets_one_answer() {
        let (mine, theirs) = tokio::io::duplex(4096);
        let (out, writing) = Out::new(mine);
        let open = watch::Sender::new(0);
        let (first, second) = (
            Reply::new(json!(1), out.clone(), &open),
            Reply::new(json!("two"), out.clone(), &open),
        );
        assert_eq!(*open.borrow(), 2);
        assert!(first.is(&json!(1)) && !first.is(&json!("1")));
        first.send(Ok(json!({})));
        // Whoever was to answer the second one fell over.
        drop(second);
        assert_eq!(*open.borrow(), 0);
        drop(out);
        writing.await.expect("written");
        let mut lines = Lines::new(tokio::io::BufReader::new(theirs));
        let mut read = Vec::new();
        while let Heard::Line(line) = lines.next().await {
            read.push(serde_json::from_str::<Value>(&line).expect("JSON"));
        }
        assert_eq!(read.len(), 2, "{read:?}");
        assert_eq!(read[0], json!({ "jsonrpc": "2.0", "id": 1, "result": {} }));
        assert_eq!(read[1]["id"], "two");
        assert_eq!(read[1]["error"]["code"], UNAVAILABLE);
    }

    #[tokio::test]
    async fn a_program_that_does_not_read_is_let_go() {
        let (mine, _theirs) = tokio::io::duplex(64);
        let (out, _writing) = Out::new(mine);
        let text = "x".repeat(1024 * 1024);
        for _ in 0..31 {
            out.notify("session/update", json!(text));
        }
        assert!(!*out.0.over.borrow());
        for _ in 0..2 {
            out.notify("session/update", json!(text));
        }
        out.over().await;
    }
}
