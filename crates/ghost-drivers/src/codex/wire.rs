//! The subset of the Codex 0.162.1 generated schema used by this driver.
//! Unknown fields and enum variants are retained or ignored without assuming success.

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResponse {
    pub user_agent: String,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ThreadStatus {
    Idle,
    Active,
    NotLoaded,
    SystemError,
    #[serde(other)]
    Unknown,
}
impl ThreadStatus {
    pub fn idle(&self) -> bool {
        matches!(self, Self::Idle)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub status: ThreadStatus,
    #[serde(default)]
    pub turns: Vec<Turn>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResponse {
    pub thread: Thread,
    pub model: String,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    pub approval_policy: Value,
    pub approvals_reviewer: String,
    pub sandbox: Value,
    /// The thread's speed: a tier's id, "default" or nothing for the ordinary one.
    #[serde(default)]
    pub service_tier: Option<String>,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TurnStatus {
    InProgress,
    Completed,
    Interrupted,
    Failed,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Deserialize)]
pub struct Turn {
    pub id: String,
    pub status: TurnStatus,
    #[serde(default)]
    pub error: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct TurnResponse {
    pub turn: Turn,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    #[serde(default)]
    pub is_default: bool,
    pub id: String,
    pub model: String,
    pub display_name: String,
    #[serde(default)]
    pub description: String,
    pub default_reasoning_effort: String,
    pub supported_reasoning_efforts: Vec<ReasoningEffortOption>,
    /// The speeds beyond the ordinary one.
    #[serde(default, deserialize_with = "service_tiers")]
    pub service_tiers: Vec<ServiceTier>,
    /// The speed the maker starts this model at, where it is not the ordinary one.
    #[serde(default)]
    pub default_service_tier: Option<String>,
}

/// One speed of a [`Model`], in the maker's words.
#[derive(Debug, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceTier {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
}

/// The tiers read one by one: a speed Ghost cannot read is left out, and the model stays.
fn service_tiers<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<ServiceTier>, D::Error> {
    let listed = Option::<Value>::deserialize(deserializer)?.unwrap_or_default();
    Ok(listed
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|tier| serde_json::from_value::<ServiceTier>(tier.clone()).ok())
        .filter(|tier| !tier.id.is_empty() && !tier.name.is_empty())
        .collect())
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReasoningEffortOption {
    pub reasoning_effort: String,
    pub description: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelListResponse {
    pub data: Vec<Model>,
    pub next_cursor: Option<String>,
}

impl ModelListResponse {
    /// Live sessions and standalone discovery must follow exactly the same pages and bounds.
    pub(crate) fn append(
        self,
        models: &mut Vec<Model>,
        cursors: &mut std::collections::BTreeSet<String>,
    ) -> Result<Option<String>, &'static str> {
        for model in self.data {
            if !model.id.is_empty()
                && !model.model.is_empty()
                && !models.iter().any(|m| m.model == model.model)
            {
                models.push(model);
                if models.len() > 1000 {
                    return Err("Codex returned too many model entries.");
                }
            }
        }
        if let Some(cursor) = &self.next_cursor
            && (cursors.len() >= 32 || !cursors.insert(cursor.clone()))
        {
            return Err("Codex repeated a model-list cursor.");
        }
        Ok(self.next_cursor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unknown_statuses_do_not_mean_ready_or_success() {
        let status: ThreadStatus =
            serde_json::from_value(json!({"type":"future","detail":123})).unwrap();
        assert!(!status.idle());
        assert_eq!(
            serde_json::from_value::<TurnStatus>(json!("future")).unwrap(),
            TurnStatus::Unknown
        );
    }

    #[test]
    fn open_requires_thread_identity_and_effective_settings() {
        assert!(
            serde_json::from_value::<OpenResponse>(
                json!({"thread":{"id":"t","status":{"type":"idle"}}})
            )
            .is_err()
        );
        let open: OpenResponse = serde_json::from_value(json!({
            "thread":{"id":"thread-1","sessionId":"different-session-tree","status":{"type":"idle"},"future":true},
            "model":"model-a","approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite"}
        })).unwrap();
        assert_eq!(open.thread.id, "thread-1");
        assert!(open.thread.status.idle());
    }
}
