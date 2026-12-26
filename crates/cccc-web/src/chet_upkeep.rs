//! The one Web owner that starts each Chet's memory upkeep when it is due.
use cccc_core::chet_history::TextRequest;
use cccc_core::chet_personal::upkeep;
use serde_json::Value;
use std::time::Duration;

use crate::AppState;
use crate::routes::{
    chet::{SubmitInput, admit},
    chets::scoped,
};

const POLL: Duration = Duration::from_secs(60);

pub(crate) fn spawn(state: AppState) {
    let mut shutdown = state.shutdown.subscribe();
    tokio::spawn(async move {
        let owner =
            crate::chet_im_input::take_owner(&state.home, "chet-upkeep.lock", &mut shutdown).await;
        let Some(_owner) = owner else {
            return;
        };
        loop {
            tokio::select! {
                _ = shutdown.recv() => return,
                _ = tokio::time::sleep(POLL) => {},
            }
            start_due(&state).await;
        }
    });
}

async fn start_due(state: &AppState) {
    start(state.clone()).await;
    let chets = cccc_core::chets::list(&state.home).unwrap_or_else(|error| {
        tracing::warn!(%error, "memory upkeep could not list the Chets");
        Vec::new()
    });
    for chet in chets {
        if let Ok(state) = scoped(state.clone(), &chet.id).await {
            start(state).await;
        }
    }
}

/// A stopped or busy Chet catches up later.
async fn start(state: AppState) {
    let Ok(status) = state.codex_voice.chet_user_status(&state.home) else {
        return;
    };
    let busy = ["preparing", "queued", "working"]
        .iter()
        .any(|name| status[*name].as_array().is_some_and(|ids| !ids.is_empty()));
    if busy || status["owner_busy"] == true || status["manually_stopped"] != Value::Bool(false) {
        return;
    }
    let home = state.home.clone();
    let begun =
        tokio::task::spawn_blocking(move || upkeep::begin(&home, &chrono::Local::now())).await;
    let id = match begun {
        Ok(Ok(Some(id))) => id,
        Ok(Ok(None)) => return,
        Ok(Err(error)) => {
            tracing::warn!(%error, "memory upkeep could not be checked");
            return;
        }
        Err(_) => return,
    };
    let request = TextRequest {
        text: upkeep::INSTRUCTIONS.to_owned(),
        context: None,
        groups: Vec::new(),
        attachments: Vec::new(),
    };
    if admit(state, SubmitInput { id, request }).await.is_err() {
        tracing::warn!("memory upkeep could not start");
    }
}
