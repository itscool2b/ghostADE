//! The same HTTPS email-code flow and per-computer entitlement used on the desktop.
//! The local command accepts neither a token nor an entitlement from a caller.

use crate::{Host, Result, SITE};
use serde_json::{Value, json};
use std::{io::Write, path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

const NO_STORAGE: &str = "Could not read or save the server's private account storage.";
const REFUSED: &str = "Sign-in was refused. Check the email address and code.";
const OFFLINE: &str = "Could not reach the Ghost account service.";
const LIMIT: usize = 64 * 1024;

fn token(text: &str, max: usize) -> bool {
    !text.is_empty() && text.len() <= max && text.bytes().all(|b| b.is_ascii_graphic())
}

async fn request(route: &'static str, bearer: Option<&str>, body: Value) -> Result<Value> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| OFFLINE)?;
    let mut request = client
        .post(format!("{SITE}/api/account/v1/{route}"))
        .header("content-type", "application/json")
        .body(body.to_string());
    if let Some(bearer) = bearer {
        request = request.bearer_auth(bearer);
    }
    let mut response = request.send().await.map_err(|_| OFFLINE)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(REFUSED);
    }
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(REFUSED);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| REFUSED)
}

pub async fn start(email: &str) -> Result<()> {
    if !(3..=254).contains(&email.len())
        || !email.contains('@')
        || email.chars().any(char::is_control)
    {
        return Err("Enter your email address.");
    }
    request("start", None, json!({"email":email})).await?;
    Ok(())
}

async fn secret_tool(action: &str, tag: &str, input: Option<&str>) -> Result<String> {
    let mut cmd = Command::new("/usr/bin/secret-tool");
    cmd.arg(action);
    if action == "store" {
        cmd.arg("--label=Ghost server");
    }
    cmd.args(["application", "ghost-serve", "computer", tag])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut process = cmd.spawn().map_err(|_| NO_STORAGE)?;
    if let Some(input) = input {
        let mut stdin = process.stdin.take().ok_or(NO_STORAGE)?;
        stdin
            .write_all(input.as_bytes())
            .await
            .map_err(|_| NO_STORAGE)?;
    }
    let output = tokio::time::timeout(Duration::from_secs(5), process.wait_with_output())
        .await
        .map_err(|_| NO_STORAGE)?
        .map_err(|_| NO_STORAGE)?;
    if !output.status.success() {
        return Err(NO_STORAGE);
    }
    String::from_utf8(output.stdout)
        .map(|s| s.trim().to_owned())
        .map_err(|_| NO_STORAGE)
}

/// Store either a pointer into Secret Service or a private session. Never silently downgrade
/// an existing keyring entry. A different remote registry cannot adopt the session.
fn save(data: &Path, tag: &str, session: Option<&str>) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(data).map_err(|_| NO_STORAGE)?;
    let record = json!({"computer":tag,"session":session});
    temp.write_all(record.to_string().as_bytes())
        .map_err(|_| NO_STORAGE)?;
    temp.as_file().sync_all().map_err(|_| NO_STORAGE)?;
    temp.persist_noclobber(data.join("account.json"))
        .map_err(|_| NO_STORAGE)?;
    Ok(())
}

async fn load(data: &Path, tag: &str) -> Result<Option<(String, bool)>> {
    let path = data.join("account.json");
    let metadata = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(NO_STORAGE),
    };
    if !metadata.is_file() || metadata.len() > 4096 {
        return Err(NO_STORAGE);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.mode() & 0o077 != 0 || metadata.uid() != rustix::process::geteuid().as_raw() {
            return Err(NO_STORAGE);
        }
    }
    let record: Value = serde_json::from_slice(&std::fs::read(path).map_err(|_| NO_STORAGE)?)
        .map_err(|_| NO_STORAGE)?;
    if record["computer"] != tag {
        return Err(NO_STORAGE);
    }
    let (text, keyring) = match &record["session"] {
        Value::String(s) => (s.clone(), false),
        Value::Null => (secret_tool("lookup", tag, None).await?, true),
        _ => return Err(NO_STORAGE),
    };
    if !token(&text, 128) {
        return Err(NO_STORAGE);
    }
    Ok(Some((text, keyring)))
}

impl Host {
    async fn entitlement(&self, session: &str) -> Result<()> {
        let body = request(
            "entitlement",
            Some(session),
            json!({"computer":self.service.room_tag(),"name":self.service.status().host_name}),
        )
        .await?;
        let signed = body["entitlement"]
            .as_str()
            .filter(|s| token(s, 1500))
            .ok_or(REFUSED)?;
        self.service.set_entitlement(Some(signed.into()));
        Ok(())
    }

    pub async fn refresh(&self) -> Result<()> {
        if let Some((session, _)) = load(&self.data, &self.service.room_tag()).await? {
            let result = self.entitlement(&session).await;
            if result == Err(REFUSED) {
                self.service.set_entitlement(None);
            }
            result?;
        }
        Ok(())
    }

    pub async fn sign_in(&self, email: &str, code: &str) -> Result<String> {
        if email.len() > 254 || code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
            return Err(REFUSED);
        }
        let tag = self.service.room_tag();
        if load(&self.data, &tag).await?.is_some() {
            return Err("Sign out on this server first.");
        }
        let body = request("verify", None, json!({"email":email,"code":code})).await?;
        let session = body["token"]
            .as_str()
            .filter(|s| token(s, 128))
            .ok_or(REFUSED)?;
        let keyring = secret_tool("store", &tag, Some(session)).await.is_ok();
        if save(&self.data, &tag, (!keyring).then_some(session)).is_err() {
            if keyring {
                let _ = secret_tool("clear", &tag, None).await;
            }
            let _ = request("signout", Some(session), json!({})).await;
            return Err(NO_STORAGE);
        }
        let mut answer = if keyring {
            "Signed in using the system keyring."
        } else {
            "Signed in. The session is in a private file readable by your Linux user."
        }
        .to_owned();
        if self.entitlement(session).await.is_err() {
            answer.push_str(" The relay could not confirm access. Ghost will retry.");
        }
        Ok(answer)
    }

    pub async fn sign_out(&self) -> Result<String> {
        let tag = self.service.room_tag();
        let Some((session, keyring)) = load(&self.data, &tag).await? else {
            return Ok("Already signed out.".into());
        };
        self.service.sign_out().await;
        self.service.set_entitlement(None);
        let ended = request("signout", Some(&session), json!({})).await.is_ok();
        if keyring {
            secret_tool("clear", &tag, None).await?;
        }
        std::fs::remove_file(self.data.join("account.json")).map_err(|_| NO_STORAGE)?;
        Ok(if ended {
            "Signed out."
        } else {
            "Signed out here. Ghost could not confirm sign-out with the account service."
        }
        .into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn a_session_cannot_be_replaced_or_used_for_a_different_computer() {
        let home = tempfile::tempdir().unwrap();
        assert!(load(home.path(), "one").await.unwrap().is_none());
        save(home.path(), "one", Some("opaque")).unwrap();
        assert!(save(home.path(), "one", Some("other")).is_err());
        assert!(load(home.path(), "two").await.is_err());
        assert_eq!(
            load(home.path(), "one").await.unwrap(),
            Some(("opaque".into(), false))
        );
        for invalid in ["", "\n", "not a token", "too-long"] {
            assert!(!token(invalid, 6));
        }
    }
}
