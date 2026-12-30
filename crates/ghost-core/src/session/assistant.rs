//! Only a chat's session grant can reach its assistant. The agent chooses a
//! question, never a destination, a profile or another chat.

use super::{SessionManager, Shared, lock};
use crate::{project_env::Masker, terminal_service::TerminalToolReply};
use std::{future::Future, pin::Pin, sync::Arc};

pub trait Assistant: Send + Sync {
    fn available(&self, chat: &str) -> bool;
    fn ask<'a>(
        &'a self,
        chat: &'a str,
        question: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>>;
}

impl Shared {
    pub(crate) fn assistant_available(&self, chat: &str) -> bool {
        lock(&self.assistant)
            .as_ref()
            .is_some_and(|bridge| bridge.available(chat))
    }
}

impl SessionManager {
    pub fn set_assistant(&self, bridge: Arc<dyn Assistant>) {
        *lock(&self.shared().assistant) = Some(bridge);
    }

    pub(crate) async fn ask_assistant(
        &self,
        chat: &str,
        arguments: serde_json::Value,
    ) -> TerminalToolReply {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Ask {
            question: String,
        }
        let Ok(Ask { question }) = serde_json::from_value(arguments) else {
            return TerminalToolReply::failed("Provide one question.");
        };
        let Some(assistant) = lock(&self.shared().assistant)
            .clone()
            .filter(|bridge| bridge.available(chat))
        else {
            return TerminalToolReply::failed("This chat has no assistant.");
        };
        let Ok(env) = self.chat_command_env(chat).await else {
            return TerminalToolReply::failed(
                "Ghost could not check the question for project secrets.",
            );
        };
        let mask = Masker::new(&env);
        let question = mask.mask(&question).unwrap_or(question);
        match assistant.ask(chat, &question).await {
            Ok(answer) => TerminalToolReply::ok(mask.mask(&answer).unwrap_or(answer)),
            Err(error) => TerminalToolReply::failed(error),
        }
    }
}
