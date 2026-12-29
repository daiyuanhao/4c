//! The model and thinking level a session reports it is using. Never derived from
//! the launch command; whatever a provider does not report stays unknown.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

/// What a request to change a running session's model did.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum LiveSwitch {
    /// The provider reported the new model back.
    Applied { settings: LiveSettings },
    /// The session was not confirmed to use it; a restart applies it.
    NeedsRestart { reason: String },
    /// The provider refused this model, and keeps the one it had.
    Rejected { message: String },
}

impl LiveSwitch {
    pub(crate) fn restart(reason: &str) -> Self {
        Self::NeedsRestart {
            reason: reason.into(),
        }
    }
}

pub(super) type SharedLiveSettings = Arc<Mutex<LiveSettings>>;

pub(super) fn read(shared: &SharedLiveSettings) -> LiveSettings {
    shared
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

pub(super) fn write(shared: &SharedLiveSettings, settings: LiveSettings) {
    *shared
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = settings;
}

pub(super) fn text(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

impl LiveSettings {
    /// Codex names them in `thread/start`, `thread/resume` and its settings notice.
    pub(super) fn from_codex(value: &Value, effort: &str) -> Self {
        Self {
            model: text(&value["model"]),
            effort: text(&value[effort]),
        }
    }

    /// The model an ACP reply or `config_option_update` names; `None` when it names none.
    pub(super) fn from_acp(value: &Value) -> Option<Self> {
        let current = |matches: &dyn Fn(&Value) -> bool| {
            value["configOptions"]
                .as_array()?
                .iter()
                .find(|option| matches(option))
                .and_then(|option| text(&option["currentValue"]))
        };
        if let Some(model) = current(&|option| option["id"] == "model") {
            return Some(Self {
                model: Some(model),
                effort: current(&|option| {
                    option["category"] == "thought_level"
                        || matches!(
                            option["id"].as_str(),
                            Some("thought_level" | "reasoning_effort" | "effortLevel")
                        )
                }),
            });
        }
        text(&value["models"]["currentModelId"]).map(|model| Self {
            model: Some(model),
            effort: None,
        })
    }

    /// agy takes `gemini-x-high` and reports model `gemini-x` with level `high`.
    pub(super) fn selects(&self, requested: &str) -> bool {
        let Some(model) = self.model.as_deref() else {
            return false;
        };
        model == requested
            || self.effort.as_deref().is_some_and(|effort| {
                requested
                    .strip_prefix(model)
                    .and_then(|rest| rest.strip_prefix('-'))
                    == Some(effort)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_requested_id_with_a_level_matches_only_the_reported_model_and_level() {
        let reported = LiveSettings::from_acp(&json!({
        "models":{"currentModelId":"gemini-x-high"},
        "configOptions":[
            {"id":"model","category":"model","currentValue":"gemini-x"},
            {"id":"thought_level","category":"thought_level","currentValue":"high"},
        ]}))
        .expect("reported");
        assert!(reported.selects("gemini-x-high") && reported.selects("gemini-x"));
        for other in ["gemini-x-low", "gemini-xhigh", "gemini", "gemini-x-high-2"] {
            assert!(!reported.selects(other), "{other}");
        }
        let fallback = LiveSettings::from_acp(&json!({"models":{"currentModelId":"m-high"}}))
            .expect("fallback");
        assert_eq!(
            (fallback.model.as_deref(), fallback.effort),
            (Some("m-high"), None)
        );
        assert_eq!(
            LiveSettings::from_acp(&json!({"configOptions":[{"id":"mode","currentValue":"x"}]})),
            None
        );
    }
}
