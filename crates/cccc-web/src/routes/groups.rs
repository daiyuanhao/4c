use axum::extract::{Extension, Path, Query, State};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use std::collections::HashMap;

use crate::AppState;
use crate::api::{ApiError, ApiResult, body_object, call, object};
use crate::auth::Principal;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/groups", get(list).post(create))
        .route("/api/v1/group-layout", put(update_layout))
        .route(
            "/api/v1/groups/{group_id}",
            get(show).put(update).delete(remove),
        )
        .route(
            "/api/v1/groups/{group_id}/delete_preview",
            get(delete_preview),
        )
        .route("/api/v1/groups/{group_id}/reset", post(reset))
        .route("/api/v1/groups/{group_id}/clear", post(clear))
        .route("/api/v1/groups/{group_id}/start", post(start))
        .route("/api/v1/groups/{group_id}/stop", post(stop))
        .route("/api/v1/groups/{group_id}/foreman", post(set_foreman))
        .route("/api/v1/groups/{group_id}/state", post(set_state))
        .route("/api/v1/groups/{group_id}/attach", post(attach))
        .route(
            "/api/v1/groups/{group_id}/scopes/{scope_key}",
            delete(detach),
        )
        .merge(super::group_prompts::routes())
}

async fn list(
    State(state): State<AppState>,
    Extension(principal): Extension<Principal>,
) -> ApiResult {
    let mut response = call(
        &state,
        "groups",
        object(json!({
            // 与 GET /actors 对齐：只读 / exhibit 模式不暴露需手动启动提示。
            "include_manual_start": !state.web_mode.is_read_only(),
        })),
    )
    .await?;
    // The sidebar arrangement is the instance user's own. Its absence tells a
    // Group token or an exhibit to keep the order of its own browser; null means
    // nothing is saved yet.
    if principal.is_admin
        && !state.web_mode.is_read_only()
        && let Some(result) = response.0.get_mut("result").and_then(Value::as_object_mut)
    {
        match cccc_core::group_layout::load(&state.home) {
            Ok(layout) => {
                result.insert("group_layout".into(), json!(layout));
            }
            Err(error) => tracing::warn!(%error, "cannot read the Group sidebar arrangement"),
        }
    }
    if !principal.is_admin
        && let Some(groups) = response
            .0
            .get_mut("result")
            .and_then(|result| result.get_mut("groups"))
            .and_then(Value::as_array_mut)
    {
        groups.retain(|group| {
            group
                .get("group_id")
                .and_then(Value::as_str)
                .is_some_and(|group_id| principal.allows(group_id))
        });
    }
    Ok(response)
}

#[derive(serde::Deserialize)]
struct LayoutUpdate {
    order: Option<Vec<String>>,
    archived: Option<Vec<String>>,
    #[serde(default)]
    only_if_unset: bool,
}

async fn update_layout(
    State(state): State<AppState>,
    Json(update): Json<LayoutUpdate>,
) -> ApiResult {
    let response = call(
        &state,
        "group_layout_update",
        object(json!({
            "by": "user",
            "order": update.order,
            "archived": update.archived,
            "only_if_unset": update.only_if_unset,
        })),
    )
    .await?;
    state.ledger_events.publish_layout_change();
    Ok(response)
}

async fn create(State(state): State<AppState>, Json(body): Json<Value>) -> ApiResult {
    let mut args = body_object(body)?;
    let op = match args.get("path") {
        None => "group_create",
        Some(Value::String(path)) if !path.trim().is_empty() => {
            args.insert("path".into(), Value::String(path.trim().into()));
            "group_create_with_scope"
        }
        Some(_) => {
            return Err(ApiError::bad_code(
                "invalid_path",
                "path must be a non-empty string",
                json!({}),
            ));
        }
    };
    call(&state, op, args).await
}

async fn show(State(state): State<AppState>, Path(group_id): Path<String>) -> ApiResult {
    call(&state, "group_show", object(json!({"group_id":group_id}))).await
}

async fn update(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let body = body_object(body)?;
    let Some(args) = group_update_args(group_id, body) else {
        return Ok(Json(json!({"ok":true,"result":{"message":"no changes"}})));
    };
    call(&state, "group_update", args).await
}

fn group_update_args(group_id: String, mut body: Map<String, Value>) -> Option<Map<String, Value>> {
    let by = body
        .remove("by")
        .unwrap_or_else(|| Value::String("user".into()));
    let mut patch = Map::new();
    for key in ["title", "topic"] {
        if let Some(value) = body.remove(key)
            && !value.is_null()
        {
            patch.insert(key.into(), value);
        }
    }
    if patch.is_empty() {
        return None;
    }
    Some(object(json!({"group_id":group_id,"by":by,"patch":patch})))
}

#[cfg(test)]
mod tests {
    use super::group_update_args;
    use serde_json::json;

    #[test]
    fn group_update_treats_absent_or_null_fields_as_no_change() {
        for body in [json!({}), json!({"title":null,"topic":null})] {
            assert!(
                group_update_args("g_test".into(), body.as_object().cloned().expect("body"))
                    .is_none()
            );
        }
    }
}

async fn delete_preview(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let args = object(
        json!({"group_id":group_id,"by":query.get("by").cloned().unwrap_or_else(||"user".into())}),
    );
    call(&state, "group_delete_preview", args).await
}

async fn remove(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let mut args = object(
        json!({"group_id":group_id,"by":query.get("by").cloned().unwrap_or_else(||"user".into())}),
    );
    if let Some(confirm) = query.get("confirm") {
        args.insert("confirm".into(), Value::String(confirm.clone()));
    }
    if let Some(action) = query.get("workspace_action") {
        args.insert("workspace_action".into(), Value::String(action.clone()));
    }
    if let Some(fingerprint) = query.get("workspace_fingerprint") {
        args.insert(
            "workspace_fingerprint".into(),
            Value::String(fingerprint.clone()),
        );
    }
    let mut response = call(&state, "group_delete", args).await?;
    cleanup_group_resources(&state, &group_id, &mut response).await;
    Ok(response)
}

#[derive(serde::Deserialize)]
struct ResetQuery {
    #[serde(default)]
    confirm: String,
}

async fn reset(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Query(query): Query<ResetQuery>,
) -> ApiResult {
    if query.confirm != group_id {
        return Err(ApiError::bad_code(
            "confirm_required",
            format!("confirm must equal group_id: {group_id}"),
            json!({}),
        ));
    }
    let mut response = call(
        &state,
        "group_reset",
        object(json!({"group_id":group_id,"confirm":query.confirm,"by":"user"})),
    )
    .await?;
    cleanup_group_resources(&state, &group_id, &mut response).await;
    Ok(response)
}

/// The Group keeps its ID and its IM bridge, so only its browsers are closed.
async fn clear(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Query(query): Query<ResetQuery>,
) -> ApiResult {
    let mut response = call(
        &state,
        "group_clear",
        object(json!({"group_id":group_id,"confirm":query.confirm,"by":"user"})),
    )
    .await?;
    close_group_browsers(
        &state,
        &group_id,
        &mut response,
        cccc_core::group_disk::clear_browser_data,
    )
    .await;
    Ok(response)
}

async fn cleanup_group_resources(state: &AppState, group_id: &str, response: &mut Json<Value>) {
    state.im_workers.stop(group_id).await;
    close_group_browsers(
        state,
        group_id,
        response,
        cccc_core::group_disk::remove_browser_data,
    )
    .await;
}

async fn close_group_browsers(
    state: &AppState,
    group_id: &str,
    response: &mut Json<Value>,
    remove: fn(&cccc_core::HomeLayout, &str) -> std::io::Result<()>,
) {
    let prefixes = [format!("{group_id}::"), format!("web-model::{group_id}::")];
    if let Err(error) = state.browser_surfaces.close_prefixes(&prefixes).await {
        response.0["result"]["browser_cleanup_warning"] = Value::String(error.to_string());
        return;
    }
    // The daemon already removed these files; a browser open until now may have written more.
    let (home, id) = (state.home.clone(), group_id.to_owned());
    let removed = tokio::task::spawn_blocking(move || remove(&home, &id))
        .await
        .map_err(std::io::Error::other)
        .and_then(|result| result);
    if let Err(error) = removed {
        response.0["result"]["browser_cleanup_warning"] = Value::String(error.to_string());
    }
}
async fn start(State(state): State<AppState>, Path(group_id): Path<String>) -> ApiResult {
    call(
        &state,
        "group_start",
        object(json!({"group_id":group_id,"by":"user"})),
    )
    .await
}
async fn stop(State(state): State<AppState>, Path(group_id): Path<String>) -> ApiResult {
    call(
        &state,
        "group_stop",
        object(json!({"group_id":group_id,"by":"user"})),
    )
    .await
}
/// Makes a visible member the Foreman while the whole Group is stopped. The path names the
/// Group and the caller is always the user, whatever the body says.
async fn set_foreman(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let actor_id = body_object(body)?.remove("actor_id").unwrap_or(Value::Null);
    call(
        &state,
        "group_set_foreman",
        object(json!({"group_id":group_id,"actor_id":actor_id,"by":"user"})),
    )
    .await
}
async fn set_state(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let state_value = query
        .get("state")
        .cloned()
        .ok_or_else(|| ApiError::bad("state is required"))?;
    call(
        &state,
        "group_set_state",
        object(json!({"group_id":group_id,"state":state_value,"by":"user"})),
    )
    .await
}
async fn attach(
    State(state): State<AppState>,
    Path(group_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let mut args = body_object(body)?;
    args.insert("group_id".into(), Value::String(group_id));
    call(&state, "attach", args).await
}
async fn detach(
    State(state): State<AppState>,
    Path((group_id, scope_key)): Path<(String, String)>,
) -> ApiResult {
    call(
        &state,
        "group_detach_scope",
        object(json!({"group_id":group_id,"scope_key":scope_key,"by":"user"})),
    )
    .await
}
