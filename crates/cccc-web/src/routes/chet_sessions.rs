//! The sessions of one Chet. `…/chet/sessions/{sid}/chet/…` and
//! `…/chet/sessions/{sid}/codex_voice/…` answer like the Chet's own routes, for that
//! session; `main` is the Chet's own.
use axum::{
    Json, Router,
    extract::{Path, Request, State},
    response::Response,
    routing::{any, get, patch},
};
use cccc_contracts::{ActorRuntime, AgentRuntimeSettings};
use cccc_core::{
    HomeLayout,
    chet_history::Store,
    chet_session_model::SessionModel,
    chet_session_runtime::{self, Refused},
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
        "runtime":session.runtime.as_ref().map(runtime_view),
        "effective_runtime":effective_runtime(&home),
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
        "runtime":null,
        "effective_runtime":effective_runtime(&state.home),
        "latest_result_id":latest_result(&state.home),
        "opened":super::chet_children::cards(&state.home),
        "status":status(state, &state.home)?,
    }))
}

/// The choice as `PATCH` takes it.
fn runtime_view(own: &AgentRuntimeSettings) -> Value {
    if own.uses_profile() {
        json!({
            "profile_id":own.profile_id,
            "profile_scope":own.profile_scope,
            "profile_owner":own.profile_owner,
        })
    } else {
        json!({"runtime":own.runtime})
    }
}

/// What the next message runs, or null if that cannot be told, as after its Profile was
/// deleted.
fn effective_runtime(home: &HomeLayout) -> Option<ActorRuntime> {
    let settings = codex_voice_settings::load_with_auto_default(home).ok()?;
    codex_voice_settings::configured_runtime(home, &settings).ok()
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
    /// `null` follows the Chet's settings again.
    #[serde(default, deserialize_with = "given")]
    runtime: Option<Option<Value>>,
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
                    ..Update::default()
                },
            )
        })
    };
    if let Some(choice) = body.runtime {
        change_runtime(&state, &home, choice, body.model, body.discard_current_work).await?;
    } else if let Some(choice) = body.model {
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

/// One Runtime started the default way, or one Runtime Profile.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeChoice {
    runtime: Option<ActorRuntime>,
    profile_id: Option<String>,
    profile_scope: Option<String>,
    profile_owner: Option<String>,
}

fn invalid_runtime(message: impl Into<String>) -> ApiError {
    ApiError::bad_code("chet_session_runtime_invalid", message, json!({}))
}

fn chosen_runtime(value: Value) -> Result<AgentRuntimeSettings, ApiError> {
    let choice: RuntimeChoice =
        serde_json::from_value(value).map_err(|error| invalid_runtime(error.to_string()))?;
    match (choice.runtime, choice.profile_id) {
        (Some(runtime), None)
            if choice.profile_scope.is_none() && choice.profile_owner.is_none() =>
        {
            Ok(chet_session_runtime::plain(runtime))
        }
        (None, Some(id)) if !id.trim().is_empty() => {
            let mut settings = AgentRuntimeSettings {
                profile_id: id,
                ..Default::default()
            };
            if let Some(scope) = choice.profile_scope {
                settings.profile_scope = scope;
            }
            settings.profile_owner = choice.profile_owner.unwrap_or_default();
            codex_voice_settings::normalize(settings)
                .map_err(|error| invalid_runtime(error.to_string()))
        }
        _ => Err(invalid_runtime(
            "choose either a Runtime or a Runtime Profile",
        )),
    }
}

/// Give a session its own Runtime, or that of its Chet again. Its conversation stays; a
/// different Runtime is told what was said when it starts with the next message.
async fn change_runtime(
    state: &AppState,
    home: &HomeLayout,
    choice: Option<Value>,
    model: Option<Option<ModelChoice>>,
    discard_current_work: bool,
) -> Result<(), ApiError> {
    if home.session().is_none() {
        return Err(ApiError::bad_code(
            "chet_session_runtime_main",
            "The main session uses the Runtime in the Chet's settings.",
            json!({}),
        ));
    }
    let next = choice.map(chosen_runtime).transpose()?;
    let current = {
        let home = home.clone();
        stored(&state.home, move |_| saved_launch(&home))
            .await?
            .runtime
    };
    // Neither the new Profile nor the one a refused change returns to may be deleted now.
    let linked = |own: &Option<AgentRuntimeSettings>| {
        own.as_ref().is_some_and(AgentRuntimeSettings::uses_profile)
    };
    let _binding = (linked(&next) || linked(&current))
        .then(|| cccc_core::profiles::try_chet_binding_lock(&state.home))
        .transpose()
        .map_err(|_| {
            ApiError::conflict(
                "chet_profile_busy",
                "The Runtime Profile is being changed. Try again.",
                json!({}),
            )
        })?;
    if let Some(own) = next.clone() {
        let home = home.clone();
        tokio::task::spawn_blocking(move || chet_session_runtime::check(&home, &own))
            .await
            .map_err(|_| {
                ApiError::unavailable("chet_sessions_unavailable", "The request did not finish.")
            })?
            .map_err(|refused| {
                let message = refused.to_string();
                match refused {
                    Refused::Invalid(_) => invalid_runtime(message),
                    Refused::ProfileMissing => {
                        ApiError::not_found_code("chet_session_profile_missing", message)
                    }
                    Refused::NotInstalled => {
                        ApiError::conflict("chet_session_runtime_unavailable", message, json!({}))
                    }
                }
            })?;
    }
    // A model belongs to the Runtime it was chosen for.
    let model = match model {
        None if next != current => Some(None),
        given => given,
    };
    change_launch(state, home, Some(next), model, discard_current_work).await
}

pub(super) async fn change_model(
    state: &AppState,
    home: &HomeLayout,
    choice: Option<ModelChoice>,
    discard_current_work: bool,
) -> Result<(), ApiError> {
    change_launch(state, home, None, Some(choice), discard_current_work).await
}

struct SavedLaunch {
    runtime: Option<AgentRuntimeSettings>,
    model: Option<SessionModel>,
}

fn saved_launch(home: &HomeLayout) -> Result<SavedLaunch, Error> {
    let session = home
        .session()
        .map(|id| chet_sessions::get(home, id))
        .transpose()?;
    Ok(session.map_or(
        SavedLaunch {
            runtime: None,
            model: None,
        },
        |session| SavedLaunch {
            runtime: session.runtime,
            model: session.model,
        },
    ))
}

/// Saved first, since that is what the session starts with; put back if it cannot be used.
/// A `None` stays as it is.
async fn change_launch(
    state: &AppState,
    home: &HomeLayout,
    runtime: Option<Option<AgentRuntimeSettings>>,
    model: Option<Option<ModelChoice>>,
    discard_current_work: bool,
) -> Result<(), ApiError> {
    let id = home.session();
    let own = home.clone();
    let previous = stored(&state.home, move |home| {
        let model = model
            .map(|choice| {
                choice
                    .map(|choice| {
                        let settings = match &runtime {
                            Some(Some(own)) => own.clone(),
                            Some(None) => codex_voice_settings::load_with_auto_default(home)?,
                            None => codex_voice_settings::load_with_auto_default(&own)?,
                        };
                        let runtime = codex_voice_settings::configured_runtime(home, &settings)?;
                        SessionModel::new(runtime, &choice.model, &choice.effort)
                            .map_err(Error::Invalid)
                    })
                    .transpose()
            })
            .transpose()?;
        let previous = saved_launch(&own)?;
        let next = Update {
            model,
            runtime,
            ..Update::default()
        };
        chet_sessions::change(home, id, next)?;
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
                tracing::warn!(%error, "a Chet session could not change what it runs");
                ApiError::unavailable(
                    "chet_stop_failed",
                    "This session has not finished stopping. Please try again.",
                )
            }
        },
    };
    let previous = Update {
        model: Some(previous.model),
        runtime: Some(previous.runtime),
        ..Update::default()
    };
    stored(&state.home, move |home| {
        chet_sessions::change(home, id, previous)
    })
    .await?;
    Err(refused)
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
