//! Native control option identities shared by the adapters and session actor.
use ghost_protocol::session::{ConfigCategory, ConfigChoice, ConfigKind, ConfigOption};
use ghost_protocol::{Autonomy, DriverKind};
pub const ACCESS: &str = "aura.access";
pub const WORKFLOW: &str = "aura.workflow";
/// Whether a native access value is an agent's widest level, the one that never asks: Claude
/// Code's `bypassPermissions` (its ACP adapter's too) and Codex's ACP full access, under either
/// of the two ids its adapter has used.
pub fn full_access(value: &str) -> bool {
    matches!(
        value,
        "bypassPermissions" | "full-access" | "agent-full-access"
    )
}
/// The access levels an agent takes through `connection`, for a chat that shows them before the
/// agent ever ran here. What it says once it starts decides.
pub fn access_levels(kind: DriverKind, connection: &str) -> Vec<Autonomy> {
    match kind {
        DriverKind::Acp => crate::acp::dialect::dialect_for(connection).autonomy_levels(),
        DriverKind::Headless => vec![Autonomy::FullAuto],
        DriverKind::Claude | DriverKind::Codex | DriverKind::Pi | DriverKind::Mock => {
            vec![Autonomy::FullAuto, Autonomy::AutoEdit, Autonomy::Ask]
        }
    }
}
pub fn select(id: &str, name: &str, current: &str, choices: Vec<ConfigChoice>) -> ConfigOption {
    ConfigOption {
        id: id.into(),
        name: name.into(),
        description: None,
        category: ConfigCategory::Other,
        kind: ConfigKind::Select {
            current: current.into(),
            choices,
        },
        pending: None,
        note: None,
        unavailable: None,
    }
}
pub fn choice(value: &str, name: &str) -> ConfigChoice {
    ConfigChoice {
        value: value.into(),
        name: name.into(),
        description: None,
        group: None,
    }
}
pub fn workflow(current: &str) -> ConfigOption {
    let mut execute = choice("execute", "Execute");
    execute.description = Some("Starts right away, with the access you chose.".into());
    let mut plan = choice("plan", "Plan");
    plan.description = Some("Plans first and waits for your OK.".into());
    select(WORKFLOW, "Workflow", current, vec![execute, plan])
}

/// Ghost's plan approval card for a completed native proposal.
pub(crate) fn plan_review(id: &str, plan: &str) -> ghost_protocol::PermissionRequest {
    use ghost_protocol::{
        PermissionOption, PermissionOptionKind, PermissionRequest, ToolContent, ToolKind,
    };
    PermissionRequest {
        request_id: id.into(),
        tool_call_id: None,
        title: "Carry out this plan?".into(),
        kind: Some(ToolKind::SwitchMode),
        raw_input: Some(serde_json::json!({ "plan": plan })),
        content: vec![ToolContent::Text {
            text: plan.into(),
            truncated: None,
        }],
        locations: vec![],
        options: vec![
            PermissionOption {
                option_id: "allow".into(),
                kind: PermissionOptionKind::AllowOnce,
                label: "Approve plan".into(),
            },
            PermissionOption {
                option_id: "deny".into(),
                kind: PermissionOptionKind::RejectOnce,
                label: "Keep planning".into(),
            },
        ],
        truncated: None,
    }
}
