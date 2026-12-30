//! The user's private clones of a Group's members. `…/clones/{cid}/chet/…` and
//! `…/clones/{cid}/codex_voice/…` answer like the routes of a Chet session, for that clone.
use axum::{
    Json, Router,
    extract::{Path, Request, State},
    response::Response,
    routing::{any, get},
};
use cccc_core::{
    GroupDoc, GroupStore, HomeLayout,
    chet_history::Store,
    chet_sessions::{self, Error, Session, Update},
    codex_voice_settings,
    group_clones::{self, CreateError, SourceError},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    chet::require_interactive_web,
    chet_sessions::{ModelChoice, change_model, given, latest_result, scoped, status},
    chets::redispatch,
};
use crate::{
    AppState,
    api::{ApiError, ApiResult, success},
};

/// The manager of all clones is the first Chet's, which keeps those of every session.
pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/groups/{gid}/clones", get(list).post(create))
        .route(
            "/api/v1/groups/{gid}/clones/{cid}",
            get(read).patch(change).delete(remove),
        )
        .route("/api/v1/groups/{gid}/clones/{cid}/{*rest}", any(forward))
}

fn not_found() -> ApiError {
    ApiError::not_found_code("group_clone_not_found", "This clone does not exist")
}

fn api_error(error: Error) -> ApiError {
    let message = error.to_string();
    match error {
        Error::NotFound => not_found(),
        Error::TooMany => ApiError::conflict(
            "group_clone_limit",
            format!(
                "A Group can have at most {} clones. Delete one first.",
                group_clones::MAX_CLONES
            ),
            json!({}),
        ),
        Error::Invalid(_) => ApiError::bad_code("group_clone_invalid", message, json!({})),
        Error::Io(error) if error.kind() == std::io::ErrorKind::NotFound => {
            ApiError::not_found_code("group_not_found", "This Group does not exist")
        }
        _ => {
            tracing::warn!(%message, "the clones of a Group are unavailable");
            ApiError::unavailable(
                "group_clones_unavailable",
                "The clones of this Group could not be read.",
            )
        }
    }
}

fn create_error(error: CreateError) -> ApiError {
    let source = match error {
        CreateError::Session(error) => return api_error(error),
        CreateError::Source(source) => source,
    };
    let code = match source {
        SourceError::MessageMissing | SourceError::Missing => "group_clone_source_missing",
        SourceError::Remote => "group_clone_source_remote",
        SourceError::Unsupported => "group_clone_source_unsupported",
    };
    ApiError::conflict(code, source.to_string(), json!({}))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(work).await.map_err(|_| {
        ApiError::unavailable("group_clones_unavailable", "The request did not finish.")
    })?
}

/// The state whose home names the clones of this Group.
fn of_group(state: AppState, gid: &str) -> Result<AppState, ApiError> {
    require_interactive_web(&state)?;
    cccc_core::group::validate_group_id(gid)
        .map_err(|_| ApiError::not_found_code("group_not_found", "This Group does not exist"))?;
    let home = state.home.for_group_clones(gid);
    Ok(AppState { home, ..state })
}

fn load(state: &AppState) -> Result<GroupDoc, ApiError> {
    let gid = state.home.clone_group().unwrap_or_default();
    GroupStore::new(state.home.root_layout())
        .and_then(|store| store.load(gid))
        .map_err(|error| api_error(error.into()))
}

/// Ids become path components: only the canonical form of an existing one passes.
fn find(state: &AppState, cid: &str) -> Result<HomeLayout, ApiError> {
    if cid == chet_sessions::MAIN {
        return Err(not_found());
    }
    load(state)?;
    chet_sessions::scope(&state.home, cid).map_err(api_error)
}

fn view(state: &AppState, group: &GroupDoc, session: &Session) -> Result<Value, ApiError> {
    let home = state.home.for_session(session.id);
    let source = session.clone_of.as_ref().ok_or_else(not_found)?;
    let store = Store::for_home(&home);
    let avatar = source
        .avatar_asset_path
        .strip_prefix("state/blobs/")
        .filter(|name| !name.is_empty())
        .map(|name| format!("/api/v1/groups/{}/blobs/{name}", group.group_id));
    Ok(json!({
        "id":session.id,
        "group_id":group.group_id,
        "title":session.title,
        "created_at":session.created_at,
        "source":{
            "event_id":source.event_id,
            "actor_id":source.actor_id,
            "actor_title":source.actor_title,
            "avatar_url":avatar,
            "avatar_badge":source.avatar_badge,
            "runtime":source.settings.runtime,
            "available":group_clones::source_actor(group, source).is_some(),
        },
        "runtime":codex_voice_settings::configured_runtime(&home, &source.settings)
            .unwrap_or(source.settings.runtime),
        "model":session.model,
        // Everything in a clone's history follows an input of the user. When it cannot be
        // read, closing the clone asks first.
        "has_user_turns":store.page(None, 1).map_or(true, |page| !page.records.is_empty()),
        "latest_result_id":latest_result(&home),
        "status":status(state, &home)?,
    }))
}

async fn list(State(state): State<AppState>, Path(gid): Path<String>) -> ApiResult {
    let state = of_group(state, &gid)?;
    let clones = blocking(move || {
        let group = load(&state)?;
        let (_, sessions) =
            chet_sessions::list(&state.home).map_err(|error| api_error(error.into()))?;
        sessions
            .iter()
            .map(|session| view(&state, &group, session))
            .collect::<Result<Vec<_>, _>>()
    })
    .await?;
    Ok(success(json!({"clones":clones})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    id: Uuid,
    source_event_id: String,
    #[serde(default)]
    title: Option<String>,
}

async fn create(
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(body): Json<Create>,
) -> ApiResult {
    let state = of_group(state, &gid)?;
    let clone = blocking(move || {
        let title = body.title.as_deref().unwrap_or_default();
        let session =
            group_clones::create(&state.home, &gid, body.id, &body.source_event_id, title)
                .map_err(create_error)?;
        view(&state, &load(&state)?, &session)
    })
    .await?;
    Ok(success(json!({"clone":clone})))
}

/// `home` is the clone's own.
async fn current(state: &AppState, home: &HomeLayout) -> Result<Value, ApiError> {
    let (state, home) = (state.clone(), home.clone());
    blocking(move || {
        let id = home.session().ok_or_else(not_found)?;
        let session = chet_sessions::get(&home, id).map_err(api_error)?;
        view(&state, &load(&state)?, &session)
    })
    .await
}

async fn read(
    State(state): State<AppState>,
    Path((gid, cid)): Path<(String, String)>,
) -> ApiResult {
    let state = of_group(state, &gid)?;
    let home = find(&state, &cid)?;
    let clone = current(&state, &home).await?;
    let context = blocking(move || {
        group_clones::starting_context(&home).map_err(|error| api_error(error.into()))
    })
    .await?;
    Ok(success(json!({"clone":clone,"context":context})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(default)]
    title: Option<String>,
    /// `null` follows the member's settings again.
    #[serde(default, deserialize_with = "given")]
    model: Option<Option<ModelChoice>>,
    /// Stop unfinished work of this clone if the model needs it to start again.
    #[serde(default)]
    discard_current_work: bool,
}

async fn change(
    State(state): State<AppState>,
    Path((gid, cid)): Path<(String, String)>,
    Json(body): Json<Change>,
) -> ApiResult {
    let state = of_group(state, &gid)?;
    let home = find(&state, &cid)?;
    if let Some(choice) = body.model {
        // Its settings are its own, not those of a Chet above it.
        let own = AppState {
            home: home.clone(),
            ..state.clone()
        };
        change_model(&own, &home, choice, body.discard_current_work).await?;
    }
    if let Some(title) = body.title {
        let home = home.clone();
        blocking(move || {
            let next = Update {
                title: Some(title),
                ..Update::default()
            };
            chet_sessions::change(&home, home.session(), next).map_err(api_error)
        })
        .await?;
    }
    Ok(success(json!({"clone":current(&state, &home).await?})))
}

/// Also succeeds when the clone is already gone.
async fn remove(
    State(state): State<AppState>,
    Path((gid, cid)): Path<(String, String)>,
) -> ApiResult {
    let state = of_group(state, &gid)?;
    let id = Uuid::parse_str(&cid).map_err(|_| not_found())?;
    state
        .codex_voice
        .remove_clone(&state.home.for_session(id))
        .await?;
    Ok(success(json!({"id":id,"deleted":true})))
}

async fn forward(
    State(state): State<AppState>,
    Path((gid, cid, rest)): Path<(String, String, String)>,
    request: Request,
) -> Result<Response, ApiError> {
    let state = of_group(state, &gid)?;
    let home = find(&state, &cid)?;
    let scoped = scoped(state, home).await?;
    let routes = super::chet::session_routes().merge(super::codex_voice::session_routes());
    redispatch(request, &rest, routes.with_state(scoped)).await
}

#[cfg(test)]
#[path = "group_clones_tests.rs"]
mod tests;
