//! Files whose address the build does not know: an agent from the public list names its own host
//! and its own checksum, and no size.
//!
//! What stays fixed is the way there. Every address, and every redirect on the way, is HTTPS on
//! the default port to a public host by name, with no credentials. A file counts as fetched only
//! when it matches the checksum it was asked for with, and never grows past the caller's limit.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use reqwest::Url;

use crate::download::{Checked, Digest, DownloadError, Pin};

/// A file by its address and its checksum. `limit` is the most Ghost takes before it gives up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sum<'a> {
    pub url: &'a str,
    pub digest: Digest<'a>,
    pub limit: u64,
}

/// Names that never leave a computer or its own network.
const PRIVATE_ENDINGS: &[&str] = &[
    "localhost",
    "local",
    "localdomain",
    "internal",
    "intranet",
    "lan",
    "home",
    "corp",
    "private",
    "test",
    "invalid",
    "example",
    "arpa",
    "onion",
];

/// Whether `url` is HTTPS on the default port, without credentials, to a public host by name: no
/// bare address, no name of the person's own network.
pub fn is_public(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.domain().is_some_and(public_name)
}

fn public_name(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    let mut parts = host.rsplit('.');
    let Some(last) = parts.next() else {
        return false;
    };
    host.len() <= 253
        && parts.next().is_some_and(|part| !part.is_empty())
        && !PRIVATE_ENDINGS
            .iter()
            .any(|private| last.eq_ignore_ascii_case(private))
        && last.bytes().any(|byte| byte.is_ascii_alphabetic())
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_'))
}

/// A client for addresses the build does not know, and the rule every one of them passes.
#[derive(Debug, Clone)]
pub struct Web {
    /// Follows at most five redirects, each to an allowed address only.
    following: reqwest::Client,
    /// Follows none: for a document whose place is known.
    still: reqwest::Client,
    allowed: fn(&Url) -> bool,
}

impl Web {
    /// The real one: public HTTPS and nothing else.
    pub fn public() -> Result<Web, DownloadError> {
        Web::with(is_public, true)
    }

    /// Tests: this computer's own ports, without encryption.
    #[cfg(any(test, feature = "testing"))]
    pub fn loopback() -> Result<Web, DownloadError> {
        Web::with(
            |url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"),
            false,
        )
    }

    fn with(allowed: fn(&Url) -> bool, https_only: bool) -> Result<Web, DownloadError> {
        let build = |policy: reqwest::redirect::Policy| {
            reqwest::Client::builder()
                .https_only(https_only)
                .redirect(policy)
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(60))
                .user_agent("ghost")
                .build()
                .map_err(|_| DownloadError::Connect)
        };
        Ok(Web {
            following: build(reqwest::redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() < 5 && allowed(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))?,
            still: build(reqwest::redirect::Policy::none())?,
            allowed,
        })
    }

    /// Whether this client would ask `url` at all.
    pub fn allows(&self, url: &str) -> bool {
        self.checked(url).is_ok()
    }

    fn checked(&self, url: &str) -> Result<Url, DownloadError> {
        let url: Url = url.parse().map_err(|_| DownloadError::Refused)?;
        if (self.allowed)(&url) {
            Ok(url)
        } else {
            Err(DownloadError::Refused)
        }
    }

    /// A small document from exactly this address: no redirect is followed, and one longer than
    /// `limit` bytes is refused.
    pub async fn read(
        &self,
        url: &str,
        limit: usize,
        within: Duration,
    ) -> Result<Vec<u8>, DownloadError> {
        let url = self.checked(url)?;
        let mut response = self
            .still
            .get(url)
            .timeout(within)
            .send()
            .await
            .map_err(plain)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(DownloadError::Status(response.status().as_u16()));
        }
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err(DownloadError::TooLarge);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(plain)? {
            if bytes.len() + chunk.len() > limit {
                return Err(DownloadError::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    /// How large the server says a file is, without fetching it. `None` when it does not say.
    pub async fn size(&self, url: &str, within: Duration) -> Option<u64> {
        let url = self.checked(url).ok()?;
        let response = self.following.head(url).timeout(within).send().await.ok()?;
        if response.status() != reqwest::StatusCode::OK {
            return None;
        }
        // `content_length()` is the body's, and an answer to HEAD has none.
        response
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)?
            .to_str()
            .ok()?
            .parse()
            .ok()
            .filter(|size| *size > 0)
    }

    /// Downloads a file to `to` and checks its digest. `to` holds the file only when this returns
    /// `Ok`. `report` hears how far it is, at most every quarter megabyte, with the length the
    /// server gave; `cancel` stops it at the next chunk.
    pub async fn download(
        &self,
        sum: Sum<'_>,
        to: &Path,
        report: &(dyn Fn(u64, Option<u64>) + Send + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), DownloadError> {
        let result = self.fetch(sum, to, report, cancel).await;
        if result.is_err() {
            let _ = tokio::fs::remove_file(to).await;
        }
        result
    }

    async fn fetch(
        &self,
        sum: Sum<'_>,
        to: &Path,
        report: &(dyn Fn(u64, Option<u64>) + Send + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), DownloadError> {
        use tokio::io::AsyncWriteExt;
        let url = self.checked(sum.url)?;
        let mut response = self.following.get(url).send().await.map_err(plain)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(DownloadError::Status(response.status().as_u16()));
        }
        let total = response.content_length().filter(|size| *size > 0);
        if total.is_some_and(|total| total > sum.limit) {
            return Err(DownloadError::TooLarge);
        }
        let mut file = tokio::fs::File::create(to).await?;
        let mut checked = Checked::new(Pin {
            url: sum.url,
            size: sum.limit,
            digest: sum.digest,
        });
        let mut reported = 0u64;
        report(0, total);
        while let Some(chunk) = response.chunk().await.map_err(plain)? {
            if cancel.load(Ordering::Acquire) {
                return Err(DownloadError::Cancelled);
            }
            checked.take(&chunk)?;
            file.write_all(&chunk).await?;
            let received = checked.received();
            if received - reported >= 256 * 1024 || Some(received) == total {
                reported = received;
                report(received, total);
            }
        }
        file.flush().await?;
        drop(file);
        checked.finish_within()
    }
}

fn plain(error: reqwest::Error) -> DownloadError {
    if error.is_timeout() {
        DownloadError::Timeout
    } else if error.is_connect() {
        DownloadError::Connect
    } else {
        DownloadError::Interrupted
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::Digest as _;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn only_https_to_a_public_name_is_public() {
        let ok = |text: &str| text.parse().is_ok_and(|url: Url| is_public(&url));
        for public in [
            "https://github.com/a/b/releases/download/v1/x.tar.gz",
            "https://downloads.cursor.com/lab/x.zip",
            "https://lookaside.example-cdn.com/a?hash=b&c=d",
        ] {
            assert!(ok(public), "{public}");
        }
        for refused in [
            "http://github.com/a",
            "ftp://github.com/a",
            "file:///etc/passwd",
            "https://github.com:8443/a",
            "https://me@github.com/a",
            "https://me:secret@github.com/a",
            "https://127.0.0.1/a",
            "https://10.0.0.4/a",
            "https://[::1]/a",
            "https://2130706433/a",
            "https://0x7f.1/a",
            "https://localhost/a",
            "https://files.localhost/a",
            "https://nas/a",
            "https://nas.local/a",
            "https://build.internal/a",
            "https://router.lan/a",
            "https://host.home.arpa/a",
        ] {
            assert!(!ok(refused), "{refused}");
        }
    }

    /// A server of this computer that answers each request with the next of `answers`, then
    /// gives the requests it saw.
    async fn serve(answers: Vec<Vec<u8>>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let mut seen = Vec::new();
            for answer in answers {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 2048];
                while !request.windows(4).any(|end| end == b"\r\n\r\n") {
                    let read = stream.read(&mut buffer).await.unwrap();
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                seen.push(String::from_utf8_lossy(&request).into_owned());
                // The other side may have hung up already: it refuses a file that is too long.
                let _ = stream.write_all(&answer).await;
                let _ = stream.shutdown().await;
            }
            seen
        });
        (address, task)
    }

    fn ok(body: &[u8]) -> Vec<u8> {
        let mut answer = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        answer.extend_from_slice(body);
        answer
    }

    /// The same without a length: the body ends where the connection does.
    fn unmeasured(body: &[u8]) -> Vec<u8> {
        let mut answer = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        answer.extend_from_slice(body);
        answer
    }

    fn redirect(to: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 302 Found\r\nLocation: {to}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
        .into_bytes()
    }

    fn sha256(bytes: &[u8]) -> String {
        sha2::Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    async fn fetch(
        address: &str,
        digest: &str,
        limit: u64,
        to: &Path,
    ) -> Result<(), DownloadError> {
        Web::loopback()
            .unwrap()
            .download(
                Sum {
                    url: address,
                    digest: Digest::Sha256(digest),
                    limit,
                },
                to,
                &|_, _| {},
                &AtomicBool::new(false),
            )
            .await
    }

    #[tokio::test]
    async fn a_file_is_kept_only_when_it_matches_its_checksum_within_the_limit() {
        let folder = tempfile::tempdir().unwrap();
        let to = folder.path().join("agent.tar.gz");
        let body = b"an agent's archive";
        let sum = sha256(body);

        let (address, _task) = serve(vec![ok(body)]).await;
        fetch(&address, &sum, 1024, &to).await.unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), body);
        std::fs::remove_file(&to).unwrap();

        // Exactly the limit is fine; one byte over is not, whether or not the server says so.
        let (address, _task) = serve(vec![ok(body)]).await;
        fetch(&address, &sum, body.len() as u64, &to).await.unwrap();
        std::fs::remove_file(&to).unwrap();
        for answer in [ok(body), unmeasured(body)] {
            let (address, _task) = serve(vec![answer]).await;
            let refused = fetch(&address, &sum, body.len() as u64 - 1, &to).await;
            assert!(
                matches!(refused, Err(DownloadError::TooLarge)),
                "{refused:?}"
            );
            assert!(!to.exists());
        }

        let (address, _task) = serve(vec![ok(b"another archive   ")]).await;
        let refused = fetch(&address, &sum, 1024, &to).await;
        assert!(
            matches!(refused, Err(DownloadError::Mismatch)),
            "{refused:?}"
        );
        assert!(!to.exists(), "what does not match is not kept");

        let (address, _task) = serve(vec![
            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
        ])
        .await;
        let refused = fetch(&address, &sum, 1024, &to).await;
        assert!(
            matches!(refused, Err(DownloadError::Status(404))),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn a_redirect_is_followed_only_to_an_allowed_address() {
        let folder = tempfile::tempdir().unwrap();
        let to = folder.path().join("file");
        let body = b"the file";
        let sum = sha256(body);
        let (there, _task) = serve(vec![ok(body)]).await;
        let (here, _task2) = serve(vec![redirect(&there)]).await;
        fetch(&here, &sum, 64, &to).await.unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), body);

        // Another scheme or host is not followed: the redirect itself is the answer.
        for elsewhere in ["http://localhost:1/x", "ftp://127.0.0.1/x"] {
            let (here, _task) = serve(vec![redirect(elsewhere)]).await;
            let refused = fetch(&here, &sum, 64, &to).await;
            assert!(
                matches!(refused, Err(DownloadError::Status(302))),
                "{elsewhere}: {refused:?}"
            );
        }
        // A document is read from exactly its own address.
        let (there, _task) = serve(vec![ok(body)]).await;
        let (here, _task2) = serve(vec![redirect(&there)]).await;
        let web = Web::loopback().unwrap();
        let refused = web.read(&here, 64, Duration::from_secs(5)).await;
        assert!(
            matches!(refused, Err(DownloadError::Status(302))),
            "{refused:?}"
        );
    }

    #[tokio::test]
    async fn a_document_has_a_limit_and_a_size_can_be_asked_for_alone() {
        let web = Web::loopback().unwrap();
        let (address, _task) = serve(vec![ok(b"{}")]).await;
        assert_eq!(
            web.read(&address, 2, Duration::from_secs(5)).await.unwrap(),
            b"{}"
        );
        for answer in [ok(b"{ }"), unmeasured(b"{ }")] {
            let (address, _task) = serve(vec![answer]).await;
            let refused = web.read(&address, 2, Duration::from_secs(5)).await;
            assert!(
                matches!(refused, Err(DownloadError::TooLarge)),
                "{refused:?}"
            );
        }
        let (address, task) = serve(vec![
            b"HTTP/1.1 200 OK\r\nContent-Length: 52428800\r\nConnection: close\r\n\r\n".to_vec(),
        ])
        .await;
        assert_eq!(
            web.size(&address, Duration::from_secs(5)).await,
            Some(52_428_800)
        );
        assert!(
            task.await.unwrap()[0].starts_with("HEAD "),
            "nothing is fetched"
        );
        let refused = Web::public().unwrap();
        assert_eq!(refused.size(&address, Duration::from_secs(5)).await, None);
        assert!(!refused.allows(&address));
        assert!(refused.allows("https://github.com/a"));
    }

    #[tokio::test]
    async fn a_stopped_download_leaves_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let to = folder.path().join("file");
        let body = vec![7u8; 4096];
        let sum = sha256(&body);
        let (address, _task) = serve(vec![ok(&body)]).await;
        let stopped = Web::loopback()
            .unwrap()
            .download(
                Sum {
                    url: &address,
                    digest: Digest::Sha256(&sum),
                    limit: 1 << 20,
                },
                &to,
                &|_, _| {},
                &AtomicBool::new(true),
            )
            .await;
        assert!(
            matches!(stopped, Err(DownloadError::Cancelled)),
            "{stopped:?}"
        );
        assert!(!to.exists());
    }
}
