//! Chet's tool for sessions of its own. The daemon decides who may use it; the Web server
//! opens and stops the sessions, so those answers wait a moment for it.
use crate::ToolCallError;
use crate::router::{daemon, tool_result};
use cccc_client::DaemonClient;
use serde_json::{Map, Value, json};
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(500);

pub(crate) async fn call(
    client: &DaemonClient,
    given: Map<String, Value>,
) -> Result<Value, ToolCallError> {
    let mut args = Map::from_iter([("by".to_owned(), json!("user"))]);
    for (key, value) in given {
        if !matches!(
            key.as_str(),
            "action" | "title" | "task" | "brief" | "session_id"
        ) {
            return Err(format!("invalid_args: {key} is not an argument of this tool").into());
        }
        args.insert(key, value);
    }
    let action = args.get("action").cloned().unwrap_or_default();
    if matches!(action.as_str(), Some("create" | "stop")) {
        // Tells the daemon a call that an earlier turn left behind from one of the running turn.
        let Some(received_at) = crate::RECEIVED_AT.try_with(|at| *at).ok().flatten() else {
            return Err("chet_session_needs_user: It is not known when this call was made, so nothing was opened or stopped. Tell the user; restarting Chet clears this.".into());
        };
        args.insert("asked_at".into(), json!(received_at.to_rfc3339()));
    }
    // Sent once. Sent again it could reach the daemon in a turn somebody else started.
    let mut answer = daemon(client, "chet_session", args).await?;
    let settled = |answer: &Map<String, Value>| {
        let session = answer.get("session").unwrap_or(&Value::Null);
        match action.as_str() {
            Some("create") => session["state"] != "requested",
            Some("stop") => session["ended_at"].is_string(),
            _ => true,
        }
    };
    let deadline = tokio::time::Instant::now() + WAIT;
    while !settled(&answer) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(POLL).await;
        let look = json!({"by":"user","action":"get",
                          "session_id":answer.get("session").map(|session| &session["session_id"])});
        // The request is kept whatever becomes of this look.
        let Ok(next) = daemon(
            client,
            "chet_session",
            look.as_object().cloned().unwrap_or_default(),
        )
        .await
        else {
            break;
        };
        answer.insert("session".into(), next["session"].clone());
    }
    if !settled(&answer) {
        answer.insert(
            "note".into(),
            json!("Accepted, but CCCC's Web server has not acted on it yet. The card in this conversation will show it."),
        );
    }
    Ok(tool_result(Value::Object(answer)))
}
