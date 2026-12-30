//! Speaking with the running Ghost through its door.
//!
//! One connection carries one request and its answer, each a line of JSON; a request that opens a
//! conversation ([`Talk::begin`]) keeps it. First the door proves it is this run's Ghost
//! ([`crate::proof`]), so nothing is ever sent to whatever else holds its port.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::proof;

/// The file beside Ghost's settings that names the door: its port and this run's key.
pub const DOOR_FILE: &str = "door.json";
/// Standard limit. A call sending inline files gets room for 1 MiB of base64-encoded bytes.
pub const REQUEST_BYTES: usize = 256 * 1024;
pub const UPLOAD_BYTES: usize = 2 * 1024 * 1024;

/// Large frames may contain only ordinary-sized metadata plus inline file contents.
pub fn fits(bytes: usize, op: &str, tool: &str, args: &Value) -> bool {
    if bytes < REQUEST_BYTES {
        return true;
    }
    if bytes >= UPLOAD_BYTES || op != "call" || tool != "send" {
        return false;
    }
    let Some(files) = args["files"].as_array() else {
        return false;
    };
    if files.is_empty() || files.len() > 8 {
        return false;
    }
    let payload = files
        .iter()
        .filter_map(|file| file["base64"].as_str())
        .map(str::len)
        .sum::<usize>();
    bytes.saturating_sub(payload) < REQUEST_BYTES
}
/// The largest answer read, in bytes: a picture among it.
const ANSWER_BYTES: u64 = 4 * 1024 * 1024;
/// How long the door may take to be reached and to prove itself.
const GREETING: Duration = Duration::from_secs(5);

/// Why there is no answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unreached {
    /// No Ghost is there: it is closed, or not far enough into its start.
    Closed,
    /// Something other than Ghost holds the door's port. Nothing was sent to it.
    Stranger,
    /// Ghost took the request and did not answer in time, or closed.
    Silent,
    /// The request is larger than Ghost takes. Nothing was sent.
    TooLarge,
}

/// Where the running Ghost listens, and what proves it.
pub struct Door {
    port: u16,
    key: Zeroizing<[u8; proof::KEY_BYTES]>,
}

impl std::fmt::Debug for Door {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Door")
            .field("port", &self.port)
            .finish_non_exhaustive()
    }
}

impl Door {
    /// The door of the Ghost that uses this data folder, as it wrote it down. It may have closed
    /// since: a Ghost that was ended from outside leaves its file.
    pub fn of(data: &Path) -> Result<Self, Unreached> {
        let file = std::fs::read(data.join(DOOR_FILE)).map_err(|_| Unreached::Closed)?;
        let door: Value = serde_json::from_slice(&file).map_err(|_| Unreached::Closed)?;
        let port = door["port"]
            .as_u64()
            .and_then(|port| u16::try_from(port).ok())
            .ok_or(Unreached::Closed)?;
        let key = door["key"]
            .as_str()
            .and_then(proof::decode::<{ proof::KEY_BYTES }>)
            .ok_or(Unreached::Closed)?;
        Ok(Self {
            port,
            key: Zeroizing::new(key),
        })
    }

    /// Goes to the door and has it prove that it is Ghost's.
    pub fn knock(&self) -> Result<Talk, Unreached> {
        let address = SocketAddr::from(([127, 0, 0, 1], self.port));
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
            .map_err(|_| Unreached::Closed)?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(GREETING));
        let _ = stream.set_write_timeout(Some(GREETING));
        let reader = stream.try_clone().map_err(|_| Unreached::Closed)?;
        let mut reader = BufReader::new(reader);
        let challenge = proof::random::<{ proof::CHALLENGE_BYTES }>().ok_or(Unreached::Closed)?;
        let hello = json!({ "op": "hello", "challenge": proof::encode(&challenge) });
        stream
            .write_all(format!("{hello}\n").as_bytes())
            .map_err(|_| Unreached::Closed)?;
        let mut line = String::new();
        (&mut reader)
            .take(1024)
            .read_line(&mut line)
            .map_err(|_| Unreached::Closed)?;
        let answer: Value = serde_json::from_str(&line).map_err(|_| Unreached::Stranger)?;
        let proven = answer["proof"]
            .as_str()
            .is_some_and(|given| proof::door_proven(&self.key[..], &challenge, given));
        if !proven {
            return Err(Unreached::Stranger);
        }
        // What the door wants to see from a caller that brings no link. A Ghost from before it
        // asked for one says nothing here.
        let asked = answer["challenge"]
            .as_str()
            .and_then(proof::decode::<{ proof::CHALLENGE_BYTES }>)
            .map(|challenge| proof::asker_proof(&self.key[..], &challenge));
        Ok(Talk {
            stream,
            reader,
            proof: asked,
        })
    }

    /// One request and its answer, on a connection of its own.
    pub fn ask(&self, request: &Value, within: Duration) -> Result<Value, Unreached> {
        self.knock()?.ask(request, within)
    }
}

/// An open connection to a door that proved itself.
#[derive(Debug)]
pub struct Talk {
    stream: TcpStream,
    reader: BufReader<TcpStream>,
    /// This caller's own proof, for a request that brings no link.
    proof: Option<String>,
}

impl Talk {
    /// Sends `request` and reads its answer.
    pub fn ask(self, request: &Value, within: Duration) -> Result<Value, Unreached> {
        self.begin(request, within).map(|(answer, _)| answer)
    }

    /// Sends `request` as one that brings no link: with the proof that this program read the
    /// door's key instead.
    pub fn ask_plainly(self, mut request: Value, within: Duration) -> Result<Value, Unreached> {
        if let (Some(proof), Some(request)) = (&self.proof, request.as_object_mut()) {
            request.insert("proof".into(), Value::String(proof.clone()));
        }
        self.ask(&request, within)
    }

    /// Sends `request`, reads its answer, and keeps the connection for what follows it.
    pub fn begin(
        mut self,
        request: &Value,
        within: Duration,
    ) -> Result<(Value, Conversation), Unreached> {
        let mut bytes = serde_json::to_vec(request).map_err(|_| Unreached::TooLarge)?;
        if !fits(
            bytes.len(),
            request["op"].as_str().unwrap_or_default(),
            request["tool"].as_str().unwrap_or_default(),
            &request["args"],
        ) {
            return Err(Unreached::TooLarge);
        }
        bytes.push(b'\n');
        // Windows can keep the greeting deadline on the duplicated socket.
        // Set and clear the deadline on the handle that reads the answer.
        self.reader
            .get_ref()
            .set_read_timeout(Some(within))
            .map_err(|_| Unreached::Silent)?;
        self.stream
            .write_all(&bytes)
            .map_err(|_| Unreached::Silent)?;
        let mut line = String::new();
        (&mut self.reader)
            .take(ANSWER_BYTES)
            .read_line(&mut line)
            .map_err(|_| Unreached::Silent)?;
        let answer = serde_json::from_str(&line).map_err(|_| Unreached::Silent)?;
        let _ = self.reader.get_ref().set_read_timeout(None);
        let _ = self.stream.set_write_timeout(None);
        Ok((
            answer,
            Conversation {
                write: self.stream,
                read: self.reader,
            },
        ))
    }
}

/// The two halves of a connection that stays open after its first answer.
#[derive(Debug)]
pub struct Conversation {
    pub write: TcpStream,
    pub read: BufReader<TcpStream>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// Something that listens at a port and answers a challenge with `key`'s proof, then `reply`
    /// to whatever comes. Returns what it was sent after the greeting.
    fn listener(
        key: [u8; 32],
        challenge: Option<[u8; 16]>,
        reply: &'static str,
    ) -> (u16, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bound");
        let port = listener.local_addr().expect("address").port();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("a caller");
            let mut reader = BufReader::new(stream.try_clone().expect("cloned"));
            let mut hello = String::new();
            reader.read_line(&mut hello).expect("a greeting");
            let hello: Value = serde_json::from_str(&hello).expect("json");
            assert_eq!(hello["op"], "hello");
            let sent = hello["challenge"]
                .as_str()
                .and_then(proof::decode::<16>)
                .expect("a challenge");
            let mut answer = json!({ "proof": proof::door_proof(&key, &sent) });
            if let Some(challenge) = challenge {
                answer["challenge"] = json!(proof::encode(&challenge));
            }
            writeln!(stream, "{answer}").expect("answered");
            let mut request = String::new();
            let _ = reader.read_line(&mut request);
            if !request.is_empty() {
                let _ = writeln!(stream, "{reply}");
            }
            request
        });
        (port, thread)
    }

    fn written(port: u16, key: &[u8; 32]) -> tempfile::TempDir {
        let data = tempfile::tempdir().expect("a folder");
        std::fs::write(
            data.path().join(DOOR_FILE),
            json!({ "port": port, "key": proof::encode(key) }).to_string(),
        )
        .expect("written");
        data
    }

    #[test]
    fn a_request_goes_to_the_ghost_that_proves_itself() {
        let key = [5u8; 32];
        let challenge = [9u8; 16];
        let (port, thread) = listener(key, Some(challenge), r#"{"ok":true,"text":"Hello."}"#);
        let data = written(port, &key);
        let door = Door::of(data.path()).expect("a door");
        assert!(!format!("{door:?}").contains(&proof::encode(&key)));
        let answer = door
            .knock()
            .expect("Ghost's")
            .ask_plainly(json!({ "op": "open" }), Duration::from_secs(5))
            .expect("answered");
        assert_eq!(answer["text"], "Hello.");
        let sent: Value = serde_json::from_str(&thread.join().expect("joined")).expect("json");
        assert!(proof::asker_proven(
            &key,
            &challenge,
            sent["proof"].as_str().expect("a proof")
        ));
    }

    #[test]
    fn whatever_else_holds_the_port_is_sent_nothing() {
        let (port, thread) = listener([1u8; 32], None, "{}");
        let data = written(port, &[2u8; 32]);
        let door = Door::of(data.path()).expect("a door");
        assert_eq!(
            door.ask(&json!({ "link": "secret" }), Duration::from_secs(5)),
            Err(Unreached::Stranger)
        );
        assert_eq!(thread.join().expect("joined"), "", "not a word");
    }

    #[test]
    fn a_closed_ghost_and_a_file_that_says_nothing_are_the_same() {
        let data = tempfile::tempdir().expect("a folder");
        assert!(matches!(Door::of(data.path()), Err(Unreached::Closed)));
        for text in [
            "",
            "{}",
            r#"{"port":70000,"key":"x"}"#,
            r#"{"port":1,"key":"x"}"#,
        ] {
            std::fs::write(data.path().join(DOOR_FILE), text).expect("written");
            assert!(
                matches!(Door::of(data.path()), Err(Unreached::Closed)),
                "{text}"
            );
        }
        // A door nobody stands at any more: the port is free again.
        let free = TcpListener::bind(("127.0.0.1", 0)).expect("bound");
        let port = free.local_addr().expect("address").port();
        drop(free);
        let data = written(port, &[3u8; 32]);
        let door = Door::of(data.path()).expect("a door");
        assert_eq!(
            door.ask(&json!({}), Duration::from_secs(1)),
            Err(Unreached::Closed)
        );
    }

    #[test]
    fn only_file_bytes_on_a_send_qualify_for_larger_frames() {
        let n = 1024usize * 1024;
        let payload = n.div_ceil(3) * 4;
        let args = json!({"files":[{"base64":"A".repeat(payload)}]});
        assert!(fits(payload + 100, "call", "send", &args));
        assert!(!fits(payload + 100, "hello", "send", &args));
        assert!(!fits(payload + 100, "call", "wait", &args));
        assert!(!fits(payload + REQUEST_BYTES, "call", "send", &args));
        assert!(!fits(UPLOAD_BYTES, "call", "send", &args));
    }

    #[test]
    fn a_request_larger_than_ghost_takes_is_not_sent() {
        let key = [6u8; 32];
        let (port, thread) = listener(key, None, "{}");
        let data = written(port, &key);
        let door = Door::of(data.path()).expect("a door");
        assert_eq!(
            door.ask(
                &json!({ "text": "x".repeat(REQUEST_BYTES) }),
                Duration::from_secs(5)
            ),
            Err(Unreached::TooLarge)
        );
        assert_eq!(thread.join().expect("joined"), "");
    }
}
