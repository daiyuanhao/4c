//! Chet's own files with their history, and how it follows up by itself.
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, header::ACCEPT_LANGUAGE},
    routing::{get, post, put},
};
use cccc_core::HomeLayout;
use cccc_core::chet_history::TextRequest;
use cccc_core::chet_personal::{
    documents::{self, File},
    first_run::{self, FirstRun},
    look_around,
    proactive::{self, Settings},
    upkeep,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io;
use uuid::Uuid;

use super::chet::{SubmitInput, admit, require_interactive_web};
use crate::{
    AppState,
    api::{ApiError, ApiResult, success},
};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/chet/personal", get(overview))
        .route("/api/v1/chet/personal/briefings", get(briefings))
        .route("/api/v1/chet/personal/files/{file}", put(save))
        .route("/api/v1/chet/personal/changes/{id}", get(snapshot))
        .route("/api/v1/chet/personal/changes/{id}/restore", post(restore))
        .route("/api/v1/chet/personal/proactive", put(update_proactive))
        .route("/api/v1/chet/personal/look-around", put(update_look_around))
        .route("/api/v1/chet/personal/upkeep", put(update_upkeep))
        .route(
            "/api/v1/chet/personal/init-suggestions",
            get(init_suggestions),
        )
        .route("/api/v1/chet/personal/first-run", post(open_first_run))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    text: String,
    base_revision: String,
}

fn map_error(error: documents::Error) -> ApiError {
    use documents::Error;
    let message = error.to_string();
    match error {
        Error::Conflict => ApiError::conflict("chet_file_changed", message, json!({})),
        Error::Secret => ApiError::bad_code("chet_file_secret", message, json!({})),
        Error::TooLong => ApiError::bad_code("chet_file_too_long", message, json!({})),
        Error::Linked => ApiError::conflict("chet_file_linked", message, json!({})),
        Error::UnknownChange => ApiError::not_found_code("chet_change_not_found", message),
        Error::Io(error) => match error.kind() {
            io::ErrorKind::NotFound => {
                ApiError::not_found_code("chet_not_found", "This Chet does not exist")
            }
            io::ErrorKind::InvalidInput => {
                ApiError::bad_code("chet_proactive_invalid", error.to_string(), json!({}))
            }
            _ => {
                tracing::warn!(%error, "Chet's files are unavailable");
                ApiError::unavailable(
                    "chet_personal_unavailable",
                    "Chet's files could not be accessed.",
                )
            }
        },
    }
}

/// Run a change, then answer with everything the page shows.
async fn answer(
    state: &AppState,
    change: impl FnOnce(&HomeLayout) -> Result<(), documents::Error> + Send + 'static,
) -> ApiResult {
    let live = live(state)?;
    blocking(state, move |home| {
        change(home)?;
        view(home, &live)
    })
    .await
}

/// Which inputs Chet still works on. While its owner is busy nothing is known to be lost.
fn live(state: &AppState) -> Result<impl Fn(Uuid) -> bool + Send + 'static, ApiError> {
    require_interactive_web(state)?;
    let status = state
        .codex_voice
        .chet_user_status(&state.home)
        .unwrap_or(Value::Null);
    let ids = ["preparing", "queued", "working"]
        .iter()
        .filter_map(|name| status[*name].as_array())
        .flatten()
        .filter_map(|id| id.as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    let unknown = ids.is_empty() && status["owner_busy"] != false;
    Ok(move |id: Uuid| unknown || ids.contains(&id.to_string()))
}

async fn blocking(
    state: &AppState,
    work: impl FnOnce(&HomeLayout) -> Result<Value, documents::Error> + Send + 'static,
) -> ApiResult {
    require_interactive_web(state)?;
    let home = state.home.clone();
    tokio::task::spawn_blocking(move || work(&home))
        .await
        .map_err(|_| map_error(io::Error::other("task failed").into()))?
        .map(success)
        .map_err(map_error)
}

fn reports(home: &HomeLayout) -> io::Result<(Vec<proactive::Briefing>, Vec<proactive::Briefing>)> {
    Ok((
        proactive::about_existing_groups(home, proactive::briefings(home)?)?,
        proactive::about_existing_groups(home, look_around::reports(home)?)?,
    ))
}

// A conversation can read its reports without loading private files or their history.
async fn briefings(State(state): State<AppState>) -> ApiResult {
    blocking(&state, |home| {
        let (briefings, reports) = reports(home)?;
        Ok(json!({"chet_id":home.chet(),"briefings":briefings,"look_around_reports":reports}))
    })
    .await
}

fn view(home: &HomeLayout, live: &dyn Fn(Uuid) -> bool) -> Result<Value, documents::Error> {
    let files = documents::list(home)?;
    let goals = files
        .iter()
        .find(|document| document.file == File::Goals)
        .map(|document| documents::open_goals(&document.text))
        .unwrap_or_default();
    let history = documents::history(home)?;
    // Each text is read on its own, when the user looks at that change.
    let changes = history
        .iter()
        .map(|change| {
            json!({
                "id":change.id,
                "at":change.at,
                "file":change.file,
                "origin":change.origin,
                "excerpt":change.excerpt,
                "added":change.added,
                "removed":change.removed,
                "result_id":change.result_id,
            })
        })
        .collect::<Vec<_>>();
    let (briefings, reports) = reports(home)?;
    Ok(json!({
        "first_run":first_run::state(home, &files, live)?.name(),
        "files":files,
        "goals":goals,
        "changes":changes,
        "receipts":documents::receipts(&history),
        "proactive":proactive::settings(home)?,
        "checked_at":proactive::patrol(home)?.checked_at,
        "briefings":briefings,
        "look_around":{
            "settings":look_around::settings(home)?,
            "checked_at":look_around::seen(home)?.checked_at,
            "reports":reports,
        },
        "upkeep":{
            "settings":upkeep::settings(home)?,
            "last_run":upkeep::last_run(home, &history, live)?,
        },
    }))
}

async fn overview(State(state): State<AppState>) -> ApiResult {
    answer(&state, |_| Ok(())).await
}

async fn save(
    State(state): State<AppState>,
    Path(file): Path<File>,
    Json(body): Json<Save>,
) -> ApiResult {
    answer(&state, move |home| {
        documents::save(home, file, &body.text, &body.base_revision)
    })
    .await
}

/// The text that restoring this change brings back.
async fn snapshot(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult {
    blocking(&state, move |home| {
        documents::history(home)?
            .into_iter()
            .find(|change| change.id == id)
            .map(|change| json!({"text":change.snapshot}))
            .ok_or(documents::Error::UnknownChange)
    })
    .await
}

async fn restore(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult {
    answer(&state, move |home| documents::restore(home, id)).await
}

async fn update_proactive(
    State(state): State<AppState>,
    Json(settings): Json<Settings>,
) -> ApiResult {
    answer(&state, move |home| {
        proactive::save_settings(home, settings)?;
        Ok(())
    })
    .await
}

async fn update_look_around(
    State(state): State<AppState>,
    Json(settings): Json<look_around::Settings>,
) -> ApiResult {
    answer(&state, move |home| {
        Ok(look_around::save_settings(home, settings)?)
    })
    .await
}

async fn update_upkeep(
    State(state): State<AppState>,
    Json(settings): Json<upkeep::Settings>,
) -> ApiResult {
    answer(&state, move |home| {
        Ok(upkeep::save_settings(home, settings)?)
    })
    .await
}

async fn init_suggestions(State(state): State<AppState>) -> ApiResult {
    blocking(&state, |home| {
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        Ok(json!(first_run::suggestions(home, &today)?))
    })
    .await
}

async fn first_run_state(state: &AppState) -> Result<FirstRun, ApiError> {
    let live = live(state)?;
    let home = state.home.clone();
    tokio::task::spawn_blocking(move || {
        Ok(first_run::state(&home, &documents::list(&home)?, &live)?)
    })
    .await
    .map_err(|_| map_error(io::Error::other("task failed").into()))?
    .map_err(map_error)
}

/// Let Chet speak first, when nobody has talked to it. Asking again is harmless.
async fn open_first_run(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let answer = |name: &str, id: Option<Uuid>| success(json!({"state":name,"input_id":id}));
    let id = match first_run_state(&state).await? {
        FirstRun::Pending(id) => id,
        FirstRun::Running(id) => return Ok(answer("running", Some(id))),
        FirstRun::Done => return Ok(answer("done", None)),
    };
    // An assistant that cannot start does not use up an opening.
    let ready = super::process_recovery::ensure_voice_start_allowed(&state)
        .await
        .is_ok()
        && matches!(
            state
                .codex_voice
                .prepare_chet_for_group_input(&state.home)
                .await,
            Ok(Some(_))
        );
    if !ready {
        return Ok(answer("unavailable", None));
    }
    let home = state.home.clone();
    let language = headers
        .get(ACCEPT_LANGUAGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let text = tokio::task::spawn_blocking(move || first_run::opening(&home, language.as_deref()))
        .await
        .unwrap_or_else(|_| Err(io::Error::other("task failed")))
        .map_err(|error| map_error(error.into()))?;
    let request = TextRequest {
        text,
        ..Default::default()
    };
    let registered = admit(state.clone(), SubmitInput { id, request }).await;
    Ok(match registered {
        Ok(response) if response.0["result"]["registration"] == "inserted" => {
            answer("started", Some(id))
        }
        // Another tab was first, perhaps with other words.
        _ => match first_run_state(&state).await? {
            FirstRun::Running(id) => answer("running", Some(id)),
            FirstRun::Done => answer("done", None),
            FirstRun::Pending(_) => answer("unavailable", None),
        },
    })
}

#[cfg(test)]
#[path = "chet_personal_tests.rs"]
mod tests;
