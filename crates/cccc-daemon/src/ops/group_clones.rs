//! What a Group's lifecycle does to the private clones of its members.
use cccc_core::{HomeLayout, chet_sessions, group_clones};
use serde_json::{Value, json};

use crate::dispatch::OpError;
use crate::session_owner::route_chet;

/// Put every running clone to sleep; its next message starts it again.
pub(super) fn stop(home: &HomeLayout, group_id: &str) -> Result<(), OpError> {
    for clone in clones(home, group_id)? {
        stop_one(&clone)?;
    }
    Ok(())
}

/// Stop and delete every clone. Any that fails is still listed, so it can be tried again.
pub(super) fn remove(home: &HomeLayout, group_id: &str) -> Result<(), OpError> {
    let scoped = home.for_group_clones(group_id);
    for clone in clones(home, group_id)? {
        let id = clone.session().expect("a clone has a session");
        group_clones::begin_delete(&scoped, id).map_err(unavailable)?;
        stop_one(&clone)?;
        super::codex_voice_analyst::remove_claude_chet_settings(&clone).map_err(OpError::io)?;
        group_clones::finish_delete(&scoped, id).map_err(unavailable)?;
    }
    Ok(())
}

fn clones(home: &HomeLayout, group_id: &str) -> Result<Vec<HomeLayout>, OpError> {
    let scoped = home.for_group_clones(group_id);
    let (_, sessions) = chet_sessions::list(&scoped).map_err(OpError::io)?;
    Ok(sessions
        .iter()
        .map(|session| scoped.for_session(session.id))
        .collect())
}

/// Returns once the clone has no process left.
fn stop_one(clone: &HomeLayout) -> Result<(), OpError> {
    let held = holder(clone, json!({"op":"discover"}))?;
    if held.is_null() {
        return Ok(());
    }
    let generation = held["generation"].as_str().ok_or_else(not_stopped)?;
    holder(
        clone,
        json!({"op":"control","generation":generation,"action":{"stop":{"interrupt":true}}}),
    )?;
    if holder(clone, json!({"op":"discover"}))?.is_null() {
        Ok(())
    } else {
        Err(not_stopped())
    }
}

/// What the process holder answers; null when it holds nothing.
fn holder(clone: &HomeLayout, command: Value) -> Result<Value, OpError> {
    let mut reply = route_chet(clone, command).map_err(OpError::io)?;
    if reply.is_null() {
        return Ok(Value::Null);
    }
    match reply.get_mut("value") {
        Some(value) => Ok(value.take()),
        None => Err(not_stopped()),
    }
}

fn not_stopped() -> OpError {
    OpError::new(
        "group_clone_stop_failed",
        "A clone of a member of this Group has not finished stopping. Please try again.",
    )
}

fn unavailable(error: chet_sessions::Error) -> OpError {
    OpError::new("group_clones_unavailable", error.to_string())
}
