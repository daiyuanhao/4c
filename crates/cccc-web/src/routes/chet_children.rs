//! The sessions Chet opened, as cards in its main conversation.
use axum::{
    Router,
    extract::{Path, State},
    routing::post,
};
use cccc_core::HomeLayout;
use cccc_core::chet_children::{self as children, Child, Error};
use serde_json::{Value, json};
use uuid::Uuid;

use super::chet::require_interactive_web;
use crate::{
    AppState,
    api::{ApiError, ApiResult, success},
};

const SHOWN: usize = 50;
const EXCERPT_CHARS: usize = 400;

/// Only the first Chet's main session opens any.
pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/v1/chet/children/{id}/stop", post(stop))
}

/// The latest ones, in the order they were asked for. The conversation itself is not in
/// doubt when they cannot be read.
pub(super) fn cards(home: &HomeLayout) -> Vec<Value> {
    if !home.is_first_chet() {
        return Vec::new();
    }
    let children = children::list(home).unwrap_or_else(|error| {
        tracing::warn!(%error, "the sessions Chet opened are unavailable");
        Vec::new()
    });
    let from = children.len().saturating_sub(SHOWN);
    children[from..].iter().map(view).collect()
}

fn view(child: &Child) -> Value {
    let excerpt: String = child.result.chars().take(EXCERPT_CHARS).collect();
    json!({
        "id":child.id,
        "title":child.title,
        "state":child.state,
        "created_at":child.created_at,
        "ended_at":child.ended_at,
        "stop_requested":child.stop_requested,
        "excerpt":excerpt,
        "truncated":child.truncated || excerpt.len() < child.result.len(),
        "error":child.error,
    })
}

async fn stored<T: Send + 'static>(
    state: AppState,
    work: impl FnOnce(&HomeLayout) -> Result<T, Error> + Send + 'static,
) -> Result<T, ApiError> {
    let unavailable = || {
        ApiError::unavailable(
            "chet_sessions_unavailable",
            "The sessions Chet opened could not be read.",
        )
    };
    tokio::task::spawn_blocking(move || work(&state.home))
        .await
        .map_err(|_| unavailable())?
        .map_err(|error| match error {
            Error::NotFound => {
                ApiError::not_found_code("chet_session_not_found", error.to_string())
            }
            error => {
                tracing::warn!(%error, "the sessions Chet opened are unavailable");
                unavailable()
            }
        })
}

/// The owner in `crate::chet_children` stops it within a moment.
async fn stop(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult {
    require_interactive_web(&state)?;
    let child = stored(state, move |home| children::request_stop(home, id)).await?;
    Ok(success(json!({"child":view(&child)})))
}
