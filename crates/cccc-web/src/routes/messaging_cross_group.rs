use crate::AppState;
use crate::api::{ApiError, ApiResult, body_object, call};
use crate::auth::Principal;
use axum::extract::{DefaultBodyLimit, Extension, Path, State};
use axum::routing::post;
use axum::{Json, Router};
use cccc_core::{GroupStore, HomeLayout, actors, ledger};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/groups/{group_id}/send_cross_group",
            post(send_json),
        )
        // Keep the existing local JSON limit when retiring the remote upload route.
        .layer(DefaultBodyLimit::max(11 * 1024 * 1024))
}
async fn send_json(
    State(state): State<AppState>,
    Extension(principal): Extension<Principal>,
    Path(group_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let mut args = body_object(body)?;
    let destination = required_arg(&args, "dst_group_id")?;
    super::messaging::web_authority::prepare_user_message(&mut args, &principal)?;
    ensure_send_access(&state, &principal, &group_id, &destination, &args).await?;
    args.insert("group_id".into(), Value::String(group_id));
    call(&state, "send_cross_group", args).await
}

/// The route already enforces source access. Keep full destination access
/// unchanged, including normal selector resolution and unthreaded sends.
pub(super) async fn ensure_send_access(
    state: &AppState,
    principal: &Principal,
    source: &str,
    destination: &str,
    args: &Map<String, Value>,
) -> Result<(), ApiError> {
    let denied = || ApiError::forbidden("group access denied");
    if !principal.allows(source) {
        return Err(denied());
    }
    if principal.allows(destination) {
        return Ok(());
    }
    let reply = ScopedReply::parse(args).ok_or_else(denied)?;
    let home = state.home.clone();
    let source = source.to_owned();
    let destination = destination.to_owned();
    // A cold ledger index may require disk reads. Pass only routing fields,
    // never the message body or the uploaded files, to the blocking worker.
    tokio::task::spawn_blocking(move || reply.verify(home, &source, &destination))
        .await
        .ok()
        .flatten()
        .ok_or_else(denied)
}

struct ScopedReply {
    parent: String,
    recipients: BTreeSet<String>,
    client_id: Option<String>,
}

impl ScopedReply {
    fn parse(args: &Map<String, Value>) -> Option<Self> {
        if let Some(mode) = args.get("message_mode") {
            match mode.as_str()?.trim().to_ascii_lowercase().as_str() {
                "" | "send" | "mail" => {}
                _ => return None,
            }
        }
        let parent = args.get("reply_to")?.as_str()?.trim();
        if parent.is_empty() {
            return None;
        }
        Some(Self {
            parent: parent.to_owned(),
            recipients: actor_ids(args.get("to")?)?,
            client_id: args
                .get("client_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_owned),
        })
    }

    // No distinction between an absent Group, a missing delivery, and a read
    // failure is exposed to a caller without access to the destination.
    fn verify(&self, home: HomeLayout, source: &str, destination: &str) -> Option<()> {
        let store = GroupStore::new(home).ok()?;
        let source_path = store.ledger_path(source).ok()?;
        let parent = ledger::find_event(&source_path, &self.parent).ok()??;
        if parent.kind != "chat.message"
            || parent.group_id != source
            || parent.data.contains_key("connect_message")
            || parent.data.contains_key("dst_instance_id")
            || parent.data.get("dst_group_id")?.as_str()? != destination
        {
            return None;
        }

        // Older records used to instead of dst_to. The local audit audience
        // ("user") never qualifies as a concrete destination member.
        let original = actor_ids(
            parent
                .data
                .get("dst_to")
                .or_else(|| parent.data.get("to"))?,
        )?;
        if !self.recipients.is_subset(&original) {
            return None;
        }

        // The daemon replays the accepted audience and mode, not the retry's
        // arguments. A retry must still satisfy the same restricted grant.
        if let Some(key) = &self.client_id
            && let Some(accepted) =
                ledger::find_idempotent(&source_path, "chat.message", "user", key).ok()?
            && (accepted.data.get("dst_group_id")?.as_str()? != destination
                || accepted.data.get("reply_to")?.as_str()? != self.parent
                || actor_ids(accepted.data.get("dst_to")?)? != self.recipients
                || !matches!(
                    accepted.data.get("dst_message_mode")?.as_str()?,
                    "send" | "mail"
                ))
        {
            return None;
        }

        let destination_path = store.ledger_path(destination).ok()?;
        let copy = ledger::find_relay(&destination_path, &parent.id).ok()??;
        let prefix = format!("{source}::");
        if copy.group_id != destination
            || copy.data.get("src_group_id")?.as_str()? != source
            || copy.by.strip_prefix(&prefix).unwrap_or(&copy.by) != parent.by
            || actor_ids(copy.data.get("to")?)? != original
        {
            return None;
        }

        // Do not let a departed member's ID resolve as someone else's title.
        // The daemon also checks the registration at preflight and delivery.
        let group = store.load(destination).ok()?;
        self.recipients
            .iter()
            .all(|id| actors::visible(&group).any(|a| a.id == *id))
            .then_some(())
    }
}

// Selectors describe a changing audience. Require literal member IDs on all
// three sides and reject the entire list if any entry is malformed.
fn actor_ids(value: &Value) -> Option<BTreeSet<String>> {
    let values = value.as_array()?;
    if values.is_empty() {
        return None;
    }
    values
        .iter()
        .map(|v| actors::validate_actor_id(v.as_str()?).ok())
        .collect()
}

fn required_arg(args: &Map<String, Value>, key: &str) -> Result<String, ApiError> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| ApiError::bad(format!("{key} is required")))
}
