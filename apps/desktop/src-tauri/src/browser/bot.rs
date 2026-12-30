//! A linked assistant sees and acts only on the current Run server. Navigation gets
//! a new tab. An action cannot follow a changed tab, a redirect or a different port.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use ghost_remote::bot::resources::Page;
use serde_json::{Value, json};
use std::sync::Arc;
use tauri::{AppHandle, Manager, Url};

use super::{Browser, Shot, agent, host};
use crate::sync::lock;

const WRONG: &str = "Open this chat's Run page first. A bot cannot use a different site, a sign-in page, a file or a frame.";

fn browser(app: &AppHandle) -> Result<Arc<Browser>, String> {
    let browser = app
        .try_state::<Arc<Browser>>()
        .map(|state| Arc::clone(&state))
        .ok_or_else(|| "The browser is unavailable.".to_owned())?;
    browser
        .check()
        .map_err(|_| "The browser is turned off.".to_owned())?;
    Ok(browser)
}

fn on_run(url: &Url, port: u16) -> bool {
    port >= 1024
        && url.scheme() == "http"
        && url.host_str() == Some("localhost")
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
}

fn address(port: u16, path: &str) -> Option<Url> {
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('\\')
        || path.chars().any(char::is_control)
    {
        return None;
    }
    let url = Url::parse(&format!("http://localhost:{port}/"))
        .ok()?
        .join(path)
        .ok()?;
    on_run(&url, port).then_some(url)
}

#[derive(PartialEq)]
struct Frame {
    id: String,
    href: String,
    loads: u64,
}

impl Frame {
    fn current(browser: &Browser, chat: &str, port: u16) -> Option<Self> {
        let inner = lock(&browser.inner);
        let id = inner.chats.get(chat)?.active.as_ref()?;
        let tab = inner.tabs.get(id)?;
        let href = tab.ready_url()?;
        if tab.chat_id != chat || !on_run(&Url::parse(href).ok()?, port) {
            return None;
        }
        Some(Self {
            id: id.clone(),
            href: href.to_owned(),
            loads: tab.loads,
        })
    }

    async fn verify(&self, browser: &Arc<Browser>, chat: &str, port: u16) -> Result<(), String> {
        let id = self.id.clone();
        let actual = browser
            .on_main("bot_location", move |_| host::current_url(&id))
            .await
            .ok()
            .flatten();
        if !browser.enabled()
            || actual.as_ref() != Some(&self.href)
            || Self::current(browser, chat, port).as_ref() != Some(self)
        {
            return Err(WRONG.into());
        }
        Ok(())
    }

    async fn act(
        &self,
        browser: &Arc<Browser>,
        chat: &str,
        port: u16,
        mut args: Value,
    ) -> Result<(), String> {
        self.verify(browser, chat, port).await?;
        args["href"] = json!(self.href);
        args["side"] = json!(crate::remote::PICTURE_SIDE);
        if browser
            .call(&self.id, &format!("api.linked({args})"))
            .await
            .ok()
            != Some(Value::Bool(true))
        {
            return Err(WRONG.into());
        }
        Ok(())
    }
}

pub(crate) async fn act(
    app: &AppHandle,
    chat: &str,
    port: u16,
    action: Page,
) -> Result<(), String> {
    let browser = browser(app)?;
    let args = match action {
        Page::Open(path) => {
            let target = address(port, &path).ok_or(WRONG)?;
            let reply = agent::call(
                &browser,
                chat,
                "browser_navigate",
                &json!({
                    "new_tab":true,
                    "url":target.as_str(),
                }),
            )
            .await;
            if reply.error {
                return Err(WRONG.into());
            }
            json!({"action":"check"})
        }
        Page::Click(x, y) => json!({"action":"click","x":x,"y":y}),
        Page::Type(text) => json!({"action":"type","value":text}),
        Page::Press(key) => json!({"action":"press","value":key}),
        Page::Scroll(x, y) => json!({"action":"scroll","x":x,"y":y}),
    };
    let frame = Frame::current(&browser, chat, port).ok_or(WRONG)?;
    frame.act(&browser, chat, port, args).await
}

pub(crate) async fn picture(app: &AppHandle, chat: &str, port: u16) -> Result<Vec<u8>, String> {
    let browser = browser(app)?;
    let frame = Frame::current(&browser, chat, port).ok_or(WRONG)?;
    frame
        .act(&browser, chat, port, json!({"action":"check"}))
        .await?;
    let image = host::screenshot(&browser, &frame.id, Shot::Viewport { quality: 80 })
        .await
        .ok()
        .flatten()
        .ok_or("This computer cannot capture the page.")?;
    frame
        .act(&browser, chat, port, json!({"action":"check"}))
        .await?;
    STANDARD
        .decode(image)
        .map_err(|_| "The page picture could not be read.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_worktrees_exact_loopback_origin_is_in_scope() {
        let origin = address(28881, "/page?view=full").unwrap();
        assert_eq!(origin.as_str(), "http://localhost:28881/page?view=full");
        assert!(!on_run(&origin, 28882));
        for other in [
            "https://localhost:28881/",
            "http://localhost.evil.test:28881/",
            "file:///x",
            "http://u@localhost:28881/",
            "http://localhost:28881@elsewhere.example/",
        ] {
            assert!(!on_run(&Url::parse(other).unwrap(), 28881));
        }
        for outside in [
            "https://localhost:28881/",
            "file:///tmp",
            "//example.org",
            "/\\example.org",
            "/\n/example.org",
        ] {
            assert!(address(28881, outside).is_none());
        }
        assert!(address(80, "/").is_none());
    }
}
