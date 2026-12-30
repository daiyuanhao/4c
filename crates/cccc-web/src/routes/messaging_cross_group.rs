use crate::AppState;
use crate::api::{ApiError, ApiResult, body_object, call};
use crate::auth::Principal;
use axum::extract::{DefaultBodyLimit, Extension, Path, State};
use axum::routing::post;
use axum::{Json, Router};
use cccc_core::{GroupStore, ledger};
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
    ensure_send_access(&state, &principal, &group_id, &destination, &args)?;
    super::messaging::web_authority::prepare_user_message(&mut args, &principal)?;
    args.insert("group_id".into(), Value::String(group_id));
    call(&state, "send_cross_group", args).await
}

/// Allow cross-group delivery when the caller can directly access the destination
/// Group, OR when the caller (already authorized for `source_group_id`) is
/// replying to an existing outbound cross-group thread whose delivery is proven
/// in both the source and destination Group ledgers without widening recipients.
pub(super) fn ensure_send_access(
    state: &AppState,
    principal: &Principal,
    source_group_id: &str,
    destination_group_id: &str,
    args: &Map<String, Value>,
) -> Result<(), ApiError> {
    if principal.allows(destination_group_id) {
        return Ok(());
    }
    if allows_existing_thread_reply(state, source_group_id, destination_group_id, args) {
        return Ok(());
    }
    Err(ApiError::forbidden("group access denied"))
}

fn allows_existing_thread_reply(
    state: &AppState,
    source_group_id: &str,
    destination_group_id: &str,
    args: &Map<String, Value>,
) -> bool {
    if source_group_id == destination_group_id
        || cccc_core::group::validate_group_id(source_group_id).is_err()
        || cccc_core::group::validate_group_id(destination_group_id).is_err()
    {
        return false;
    }
    let Some(reply_to) = args
        .get("reply_to")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return false;
    };
    // Continuing an existing thread uses reply modes only; block request_reply
    // escalation into a Group the caller cannot otherwise open.
    if let Some(mode) = args
        .get("message_mode")
        .and_then(Value::as_str)
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty())
        && !matches!(mode.as_str(), "send" | "mail")
    {
        return false;
    }
    let requested_recipients = recipient_set(args.get("to"));
    if requested_recipients.is_empty() {
        return false;
    }

    let Ok(store) = GroupStore::new(state.home.clone()) else {
        return false;
    };
    let Ok(source_ledger) = store.ledger_path(source_group_id) else {
        return false;
    };
    let Ok(Some(parent)) = ledger::find_event(&source_ledger, reply_to) else {
        return false;
    };
    if parent.kind != "chat.message"
        || parent.data.contains_key("connect_message")
        || parent.data.contains_key("dst_instance_id")
        || parent.data.get("dst_group_id").and_then(Value::as_str) != Some(destination_group_id)
    {
        return false;
    }

    let sent_to = match parent.data.get("dst_to") {
        Some(recipients) => Some(recipients),
        None => parent.data.get("to").filter(|recipients| {
            !recipients
                .as_array()
                .into_iter()
                .flatten()
                .any(|id| matches!(id.as_str(), Some("user" | "@user")))
        }),
    };
    let allowed_recipients = recipient_set(sent_to);
    if allowed_recipients.is_empty() || !requested_recipients.is_subset(&allowed_recipients) {
        return false;
    }

    // Mirror daemon `map_own_relay_reply`: only the destination ledger's relay
    // copy proves that the transport actually delivered this thread there.
    let Ok(destination_ledger) = store.ledger_path(destination_group_id) else {
        return false;
    };
    let Ok(Some(copy)) = ledger::find_relay(&destination_ledger, &parent.id) else {
        return false;
    };
    let prefix = format!("{source_group_id}::");
    copy.data.get("src_group_id").and_then(Value::as_str) == Some(source_group_id)
        && copy.by.strip_prefix(&prefix).unwrap_or(&copy.by) == parent.by
        && recipient_set(copy.data.get("to")) == allowed_recipients
}

fn recipient_set(value: Option<&Value>) -> BTreeSet<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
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
