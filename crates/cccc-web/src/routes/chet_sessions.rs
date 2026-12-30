//! The sessions of one Chet. `…/chet/sessions/{sid}/chet/…` and
//! `…/chet/sessions/{sid}/codex_voice/…` answer like the Chet's own routes, for that
//! session; `main` is the Chet's own.
use axum::{
    Json, Router,
    extract::{Path, Request, State},
    response::Response,
    routing::{any, get, patch},
};
use cccc_core::{
    HomeLayout,
    chet_history::Store,
    chet_session_model::SessionModel,
    chet_sessions::{self, BranchSource, Error, MAIN, Session, Update},
    codex_voice_settings,
};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

use super::{chet::require_interactive_web, chets::redispatch};
use crate::{
    AppState,
    api::{ApiError, ApiResult, success},
    codex_voice::{
        CodexVoiceSessions, analyst_settings::ModelRejected, chet_lifecycle::ChetAdmissionGate,
        restart::VoiceGateError,
    },
};

/// Their state has the scope of one Chet and always the first Chet's manager, which keeps
/// those of all sessions.
pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/chet/sessions", get(list).post(create))
        .route("/api/v1/chet/sessions/{sid}", patch(change))
        .route("/api/v1/chet/sessions/{sid}/{*rest}", any(forward))
}

pub(super) fn api_error(error: Error) -> ApiError {
    let message = error.to_string();
    match error {
        Error::NotFound => ApiError::not_found_code("chet_session_not_found", message),
        Error::TooMany => ApiError::conflict("chet_sessions_full", message, json!({})),
        Error::Invalid(_) => ApiError::bad_code("chet_session_invalid", message, json!({})),
        Error::BranchNotReady => ApiError::conflict("chet_branch_not_ready", message, json!({})),
        Error::BranchInvalid => ApiError::bad_code("chet_branch_invalid", message, json!({})),
        Error::Io(error) if error.kind() == std::io::ErrorKind::NotFound => {
            ApiError::not_found_code("chet_not_found", "This Chet does not exist")
        }
        Error::History(_) | Error::Io(_) => {
            tracing::warn!(%message, "Chet sessions are unavailable");
            ApiError::unavailable(
                "chet_sessions_unavailable",
                "The sessions of this Chet could not be read.",
            )
        }
    }
}

pub(super) async fn stored<T: Send + 'static>(
    home: &HomeLayout,
    work: impl FnOnce(&HomeLayout) -> Result<T, Error> + Send + 'static,
) -> Result<T, ApiError> {
    let home = home.clone();
    tokio::task::spawn_blocking(move || work(&home))
        .await
        .map_err(|_| {
            ApiError::unavailable("chet_sessions_unavailable", "The request did not finish.")
        })?
        .map_err(api_error)
}

/// A session that has not been used since Web started is asleep.
pub(super) fn status(state: &AppState, home: &HomeLayout) -> Result<Value, ApiError> {
    let sessions = if home.is_first_chet() {
        Some(Arc::clone(&state.codex_voice))
    } else {
        state.codex_voice.known(home)
    };
    sessions
        .unwrap_or_else(|| Arc::new(CodexVoiceSessions::default()))
        .chet_user_status(home)
        .map_err(ChetAdmissionGate::api_error)
}

fn view(state: &AppState, session: &Session) -> Result<Value, ApiError> {
    let home = state.home.for_session(session.id);
    Ok(json!({
        "id":session.id,
        "title":session.title,
        "created_at":session.created_at,
        "archived":session.archived,
        "branched_from":session.branched_from,
        "model":session.model,
        "latest_result_id":latest_result(&home),
        "status":status(state, &home)?,
    }))
}

fn main_view(state: &AppState, title: &str) -> Result<Value, ApiError> {
    Ok(json!({
        "id":MAIN,
        "title":title,
        "created_at":null,
        "archived":false,
        "branched_from":null,
        "latest_result_id":latest_result(&state.home),
        "opened":super::chet_children::cards(&state.home),
        "status":status(state, &state.home)?,
    }))
}

/// Only a hint that there is something new; the conversation itself reports its errors.
pub(super) fn latest_result(home: &HomeLayout) -> Option<Uuid> {
    Store::for_home(home).latest_result().ok().flatten()
}

async fn list(State(state): State<AppState>) -> ApiResult {
    require_interactive_web(&state)?;
    let items = tokio::task::spawn_blocking(move || {
        let (title, sessions) =
            chet_sessions::list(&state.home).map_err(|error| api_error(error.into()))?;
        let mut items = vec![main_view(&state, &title)?];
        for session in &sessions {
            items.push(view(&state, session)?);
        }
        Ok::<_, ApiError>(items)
    })
    .await
    .map_err(|_| {
        ApiError::unavailable("chet_sessions_unavailable", "The request did not finish.")
    })??;
    Ok(success(json!({"sessions":items})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    id: Uuid,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    branch_from: Option<BranchSource>,
}

async fn create(State(state): State<AppState>, Json(body): Json<Create>) -> ApiResult {
    require_interactive_web(&state)?;
    let session = stored(&state.home, move |home| {
        chet_sessions::create(
            home,
            body.id,
            body.title.as_deref().unwrap_or_default(),
            body.branch_from,
        )
    })
    .await?;
    Ok(success(json!({"session":view(&state, &session)?})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    archived: Option<bool>,
    /// `null` follows the Chet's settings again.
    #[serde(default, deserialize_with = "given")]
    model: Option<Option<ModelChoice>>,
    /// Stop unfinished work of this session if the model needs it to start again.
    #[serde(default)]
    discard_current_work: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ModelChoice {
    #[serde(default)]
    model: String,
    #[serde(default)]
    effort: String,
}

/// Tells `null` from a field that was left out.
pub(super) fn given<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    value: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(value).map(Some)
}

async fn change(
    State(state): State<AppState>,
    Path(sid): Path<String>,
    Json(body): Json<Change>,
) -> ApiResult {
    require_interactive_web(&state)?;
    let home = scope(&state, &sid).await?;
    let id = home.session();
    let update = |title, archived| {
        stored(&state.home, move |home| {
            chet_sessions::change(
                home,
                id,
                Update {
                    title,
                    archived,
                    model: None,
                },
            )
        })
    };
    if let Some(choice) = body.model {
        change_model(&state, &home, choice, body.discard_current_work).await?;
    }
    update(body.title, body.archived).await?;
    if body.archived == Some(true)
        && let Some(sessions) = state.codex_voice.known(&home)
    {
        // Listed as archived first: from then on no message can start it again.
        if let Err(error) = sessions.stop_chet_session(&home).await {
            update(None, Some(false)).await?;
            return Err(error);
        }
    }
    if body.archived == Some(true) {
        // It holds a copy of the private environment; the next launch writes it anew.
        let removed = cccc_daemon::experimental_codex_voice::remove_claude_chet_settings(&home);
        if let Err(error) = removed {
            tracing::warn!(%error, "the launch settings of an archived session remain");
        }
    }
    let session = match id {
        None => {
            let (title, _) =
                chet_sessions::list(&state.home).map_err(|error| api_error(error.into()))?;
            main_view(&state, &title)?
        }
        Some(id) => view(
            &state,
            &chet_sessions::get(&state.home, id).map_err(api_error)?,
        )?,
    };
    Ok(success(json!({"session":session})))
}

/// Saved first, since that is what the session starts with; put back if it cannot be used.
pub(super) async fn change_model(
    state: &AppState,
    home: &HomeLayout,
    choice: Option<ModelChoice>,
    discard_current_work: bool,
) -> Result<(), ApiError> {
    let id = home.session();
    let previous = stored(&state.home, move |home| {
        let model = choice
            .map(|choice| {
                let settings = codex_voice_settings::load_with_auto_default(home)?;
                let runtime = codex_voice_settings::configured_runtime(home, &settings)?;
                SessionModel::new(runtime, &choice.model, &choice.effort).map_err(Error::Invalid)
            })
            .transpose()?;
        let previous = id
            .map(|id| chet_sessions::get(home, id))
            .transpose()?
            .and_then(|session| session.model);
        set_model(home, id, model)?;
        Ok(previous)
    })
    .await?;
    // One that has not been used since Web started simply starts with it.
    let Some(sessions) = state.codex_voice.known(home) else {
        return Ok(());
    };
    let refused = match sessions.use_session_model(home, discard_current_work).await {
        Ok(true) => return Ok(()),
        Ok(false) => ApiError::conflict(
            "codex_voice_settings_busy",
            "This session still has active or queued work.",
            json!({}),
        ),
        Err(error) => match error.downcast_ref::<ModelRejected>() {
            Some(rejected) => ApiError::bad_code("model_rejected", rejected.0.clone(), json!({})),
            None => {
                tracing::warn!(%error, "a Chet session could not change its model");
                ApiError::unavailable(
                    "chet_stop_failed",
                    "This session has not finished stopping. Please try again.",
                )
            }
        },
    };
    stored(&state.home, move |home| set_model(home, id, previous)).await?;
    Err(refused)
}

fn set_model(
    home: &HomeLayout,
    id: Option<Uuid>,
    model: Option<SessionModel>,
) -> Result<(), Error> {
    let next = Update {
        model: Some(model),
        ..Update::default()
    };
    chet_sessions::change(home, id, next)
}

async fn scope(state: &AppState, sid: &str) -> Result<HomeLayout, ApiError> {
    let sid = sid.to_owned();
    stored(&state.home, move |home| chet_sessions::scope(home, &sid)).await
}

/// The state of the session `home` is scoped to.
pub(crate) async fn scoped(state: AppState, home: HomeLayout) -> Result<AppState, ApiError> {
    if home.is_first_chet() {
        return Ok(state);
    }
    Ok(AppState {
        codex_voice: state
            .codex_voice
            .further(&home)
            .await
            .map_err(VoiceGateError::into_api_error)?,
        client: cccc_client::DaemonClient::new(home.clone()).without_voice_origin(),
        home,
        ..state
    })
}

async fn forward(
    State(state): State<AppState>,
    Path((sid, rest)): Path<(String, String)>,
    request: Request,
) -> Result<Response, ApiError> {
    require_interactive_web(&state)?;
    let home = scope(&state, &sid).await?;
    let scoped = scoped(state, home).await?;
    let routes = super::chet::session_routes().merge(super::codex_voice::session_routes());
    redispatch(request, &rest, routes.with_state(scoped)).await
}

#[cfg(test)]
#[path = "chet_sessions_tests.rs"]
mod tests;
