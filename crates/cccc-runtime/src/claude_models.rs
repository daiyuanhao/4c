//! Read-only Claude Code model listing via its `stream-json` `initialize` control request.
//! Zero tokens are consumed; `--no-session-persistence` avoids leaving ephemeral sessions behind.
use crate::{
    CodexModel, CodexModelListing, CodexReasoningEffort, OwnedProcessTree,
    command_output::OwnedChild,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const REQUEST_ID: &str = "cccc-model-list-1";
const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;
const LISTING_TIMEOUT: Duration = Duration::from_secs(20);
const FALLBACK_CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "max"];

/// Run `program --print --verbose --no-session-persistence --input-format stream-json --output-format stream-json`
/// in `cwd`, send a single `initialize` control request, and parse the account's available models.
pub async fn list_claude_models(program: &Path, cwd: &Path) -> io::Result<CodexModelListing> {
    tokio::time::timeout(LISTING_TIMEOUT, async {
        let mut command = crate::background_command(program);
        command
            .args([
                "--print",
                "--verbose",
                "--no-session-persistence",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
            ])
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let (child, tree) = OwnedProcessTree::spawn(&mut command)?;
        // Dropping `_owned` reaps the short-lived CLI process on completion, error, or timeout.
        let mut owned = OwnedChild { child, tree };
        let mut input = tokio::process::ChildStdin::from_std(
            owned
                .child
                .stdin
                .take()
                .ok_or_else(|| io::Error::other("Missing Claude CLI input"))?,
        )?;
        let output = tokio::process::ChildStdout::from_std(
            owned
                .child
                .stdout
                .take()
                .ok_or_else(|| io::Error::other("Missing Claude CLI output"))?,
        )?;
        let mut reader = BufReader::new(output);
        let mut line = serde_json::to_vec(&json!({
            "type": "control_request",
            "request_id": REQUEST_ID,
            "request": { "subtype": "initialize" }
        }))?;
        line.push(b'\n');
        input.write_all(&line).await?;
        input.flush().await?;

        let mut buf = Vec::new();
        loop {
            buf.clear();
            let read = (&mut reader)
                .take(MAX_LINE_BYTES as u64 + 1)
                .read_until(b'\n', &mut buf)
                .await?;
            if read == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Claude CLI closed before replying",
                ));
            }
            if buf.len() > MAX_LINE_BYTES {
                return Err(invalid_response());
            }
            let Ok(message) = serde_json::from_slice::<Value>(&buf) else {
                continue;
            };
            if message.get("type").and_then(Value::as_str) != Some("control_response") {
                continue;
            }
            let Some(response) = message.get("response") else {
                continue;
            };
            if response.get("request_id").and_then(Value::as_str) != Some(REQUEST_ID) {
                continue;
            }
            if response.get("subtype").and_then(Value::as_str) != Some("success") {
                // Provider error text can quote account details; do not forward it.
                return Err(io::Error::other(
                    "Claude CLI rejected the initialize request",
                ));
            }
            let payload = response.get("response").ok_or_else(invalid_response)?;
            let listing = read_models(payload);
            drop(owned);
            return Ok(listing);
        }
    })
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Claude model listing timed out"))?
}

fn invalid_response() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid Claude CLI response")
}

fn text(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned()
}

fn read_efforts(row: &Value) -> Vec<CodexReasoningEffort> {
    if row.get("supportsEffort").and_then(Value::as_bool) == Some(false) {
        return Vec::new();
    }
    if let Some(levels) = row.get("supportedEffortLevels").and_then(Value::as_array) {
        let mut seen = HashSet::new();
        let efforts: Vec<CodexReasoningEffort> = levels
            .iter()
            .filter_map(|item| {
                let value = text(Some(item)).to_ascii_lowercase();
                (!value.is_empty() && seen.insert(value.clone())).then(|| CodexReasoningEffort {
                    value,
                    description: String::new(),
                })
            })
            .collect();
        if !efforts.is_empty() {
            return efforts;
        }
    }
    if row.get("supportsEffort").and_then(Value::as_bool) == Some(true) {
        return FALLBACK_CLAUDE_EFFORTS
            .iter()
            .map(|value| CodexReasoningEffort {
                value: (*value).to_owned(),
                description: String::new(),
            })
            .collect();
    }
    Vec::new()
}

struct DefaultHint {
    resolved_model: String,
    label: String,
    description: String,
    efforts: Vec<CodexReasoningEffort>,
}

fn read_models(payload: &Value) -> CodexModelListing {
    let Some(rows) = payload.get("models").and_then(Value::as_array) else {
        return CodexModelListing {
            models: Vec::new(),
            complete: false,
        };
    };
    let mut complete = true;
    let mut default_hint: Option<DefaultHint> = None;
    let mut models: Vec<CodexModel> = Vec::new();
    let mut seen = HashSet::new();

    for row in rows {
        let id = text(row.get("value"));
        if id.is_empty() || id.chars().any(char::is_whitespace) {
            complete = false;
            continue;
        }
        let resolved_model = text(row.get("resolvedModel"));
        let display_name = text(row.get("displayName"));
        let description = text(row.get("description"));
        let efforts = read_efforts(row);

        // Claude reports a synthetic `"default"` row alongside concrete aliases/versions.
        // The UI already renders a dedicated "Claude Code default" option that omits `--model`,
        // so map its `resolvedModel` onto the matching concrete model's `is_default` flag instead
        // of duplicating a second default row.
        if id.eq_ignore_ascii_case("default") {
            let clean_label = description
                .split_once("·")
                .map(|(head, _)| head.trim().to_owned())
                .filter(|head| !head.is_empty())
                .or_else(|| (!resolved_model.is_empty()).then(|| resolved_model.clone()))
                .unwrap_or_else(|| display_name.clone());
            default_hint = Some(DefaultHint {
                resolved_model,
                label: clean_label,
                description,
                efforts,
            });
            continue;
        }

        if !seen.insert(id.to_ascii_lowercase()) {
            continue;
        }
        let label = if display_name.is_empty() {
            id.clone()
        } else {
            display_name
        };
        models.push(CodexModel {
            id,
            label,
            resolved_model,
            description,
            is_default: false,
            default_effort: String::new(),
            efforts,
        });
    }

    if let Some(hint) = default_hint {
        let target = hint.resolved_model.trim();
        let matched = if !target.is_empty() {
            models.iter_mut().find(|model| {
                model.resolved_model.eq_ignore_ascii_case(target)
                    || model.id.eq_ignore_ascii_case(target)
            })
        } else {
            None
        };
        if let Some(model) = matched {
            model.is_default = true;
        } else if !target.is_empty()
            && !target.chars().any(char::is_whitespace)
            && seen.insert(target.to_ascii_lowercase())
        {
            models.insert(
                0,
                CodexModel {
                    id: target.to_owned(),
                    label: if hint.label.is_empty() {
                        target.to_owned()
                    } else {
                        hint.label
                    },
                    resolved_model: target.to_owned(),
                    description: hint.description,
                    is_default: true,
                    default_effort: String::new(),
                    efforts: hint.efforts,
                },
            );
        }
    }

    CodexModelListing { models, complete }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_initialize_models_maps_default_and_preserves_exact_efforts() {
        let payload = json!({
            "models": [
                {
                    "value": "default",
                    "resolvedModel": "claude-opus-5-5",
                    "displayName": "Default (recommended)",
                    "description": "Opus 5.5 · Best for everyday, complex tasks",
                    "supportsEffort": true,
                    "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]
                },
                {
                    "value": "opus",
                    "resolvedModel": "claude-opus-5-5",
                    "displayName": "Opus 5.5",
                    "description": "For complex work",
                    "supportsEffort": true,
                    "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]
                },
                {
                    "value": "haiku",
                    "resolvedModel": "claude-haiku-4-5-20251001",
                    "displayName": "Haiku 4.5",
                    "description": "Fastest"
                },
                {
                    "value": "claude-opus-4-6",
                    "resolvedModel": "claude-opus-4-6",
                    "displayName": "Opus 4.6",
                    "supportsEffort": true,
                    "supportedEffortLevels": ["low", "medium", "high", "max"]
                },
                {
                    "value": "OPUS",
                    "resolvedModel": "claude-opus-5-5",
                    "displayName": "Duplicate"
                }
            ]
        });

        let listing = read_models(&payload);
        assert!(listing.complete);
        assert_eq!(listing.models.len(), 3);

        assert_eq!(listing.models[0].id, "opus");
        assert_eq!(listing.models[0].label, "Opus 5.5");
        assert_eq!(listing.models[0].resolved_model, "claude-opus-5-5");
        assert!(listing.models[0].is_default);
        assert_eq!(
            listing.models[0]
                .efforts
                .iter()
                .map(|effort| effort.value.as_str())
                .collect::<Vec<_>>(),
            ["low", "medium", "high", "xhigh", "max"]
        );

        assert_eq!(listing.models[1].id, "haiku");
        assert_eq!(listing.models[1].label, "Haiku 4.5");
        assert!(!listing.models[1].is_default);
        assert!(listing.models[1].efforts.is_empty());

        assert_eq!(listing.models[2].id, "claude-opus-4-6");
        assert_eq!(
            listing.models[2]
                .efforts
                .iter()
                .map(|effort| effort.value.as_str())
                .collect::<Vec<_>>(),
            ["low", "medium", "high", "max"]
        );
    }

    #[test]
    fn synthesizes_default_model_when_only_custom_default_row_exists() {
        let payload = json!({
            "models": [
                {
                    "value": "default",
                    "resolvedModel": "claude-enterprise-custom",
                    "displayName": "Default",
                    "description": "Enterprise Model · Managed",
                    "supportsEffort": true
                }
            ]
        });

        let listing = read_models(&payload);
        assert!(listing.complete);
        assert_eq!(listing.models.len(), 1);
        assert_eq!(listing.models[0].id, "claude-enterprise-custom");
        assert_eq!(listing.models[0].label, "Enterprise Model");
        assert!(listing.models[0].is_default);
        assert_eq!(
            listing.models[0]
                .efforts
                .iter()
                .map(|effort| effort.value.as_str())
                .collect::<Vec<_>>(),
            FALLBACK_CLAUDE_EFFORTS
        );
    }

    #[test]
    fn marks_malformed_or_missing_models_incomplete() {
        assert!(!read_models(&json!({})).complete);
        let listing = read_models(&json!({
            "models": [
                {"value": "has space", "displayName": "Bad"},
                {"value": "sonnet", "displayName": "Sonnet 5.5"}
            ]
        }));
        assert!(!listing.complete);
        assert_eq!(listing.models.len(), 1);
        assert_eq!(listing.models[0].id, "sonnet");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn queries_initialize_control_response_and_ignores_hook_events() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("fake-claude");
        std::fs::write(
            &script,
            r#"#!/bin/sh
echo '{"type":"system","subtype":"hook_started"}'
read -r line
echo '{"type":"control_response","response":{"subtype":"success","request_id":"cccc-model-list-1","response":{"models":[{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default","description":"Opus 5.5 · Best"},{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5","supportsEffort":true,"supportedEffortLevels":["low","high","xhigh"]}]}}}'
"#,
        )
        .expect("write fake claude");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("chmod fake claude");

        let listing = list_claude_models(&script, dir.path())
            .await
            .expect("list models");
        assert!(listing.complete);
        assert_eq!(listing.models.len(), 1);
        assert_eq!(listing.models[0].id, "opus");
        assert_eq!(listing.models[0].label, "Opus 5.5");
        assert!(listing.models[0].is_default);
        assert_eq!(
            listing.models[0]
                .efforts
                .iter()
                .map(|e| e.value.as_str())
                .collect::<Vec<_>>(),
            ["low", "high", "xhigh"]
        );
    }
}

#[cfg(test)]
mod installed_claude {
    /// Run with `--ignored` on a machine with a signed-in Claude Code CLI.
    #[tokio::test]
    #[ignore = "starts the installed Claude Code CLI"]
    async fn lists_models_from_the_installed_claude() {
        let program = crate::resolve_executable_in_path("claude", None).expect("claude on PATH");
        let listing = super::list_claude_models(&program, &std::env::temp_dir())
            .await
            .expect("listing");
        assert!(listing.complete);
        assert!(!listing.models.is_empty());
        assert!(listing.models.iter().any(|model| model.is_default));
        eprintln!("{listing:?}");
    }
}
