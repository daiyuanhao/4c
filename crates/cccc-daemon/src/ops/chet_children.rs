//! Chet opening a session of its own for work the user asked for.
//!
//! Only the first Chet's main session holds an origin, so the sessions it opens cannot
//! open more. Opening and stopping also need the user to have started the turn that is
//! running now. The session holder alone knows which inputs that turn took: the history
//! records what was registered or handed over, in an order that need not be the one the
//! Runtime works in.
use super::operation::{Operation, Policy::ResourceOwned};
use crate::dispatch::{OpError, OpResult, object};
use crate::session_owner::chet::history::resolve_input_id;
use cccc_contracts::DaemonRequest;
use cccc_core::chet_children::{self as children, Child, Turn};
use cccc_core::chet_history::{OwnInput, Receipt, Record, Store};
use cccc_core::{HomeLayout, voice_notifications};
use chrono::{DateTime, FixedOffset};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::time::Duration;
use uuid::Uuid;

#[cfg(test)]
#[path = "chet_children_tests.rs"]
mod tests;

/// While the holder is busy, or writes the turn before into the history, the two parts of
/// one look disagree for a moment.
const READS: usize = 5;
const READ_AGAIN: Duration = Duration::from_millis(100);

pub(super) fn resolve_operation(request: &DaemonRequest) -> Option<Operation> {
    (request.op == "chet_session").then(|| Operation::new(ResourceOwned, handle))
}

fn handle(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    answer(home, request, |generation| {
        // Not `discover`: that also renews the holder's lease.
        let command = json!({"op":"control","generation":generation,
                             "action":{"observe":{"after":0}}});
        let mut reply = crate::session_owner::route_chet(home, command).ok()?;
        serde_json::from_value::<Observation>(reply.get_mut("value")?.take())
            .ok()
            .map(|observation| observation.state)
    })
}

fn answer(
    home: &HomeLayout,
    request: &DaemonRequest,
    observe: impl Fn(&str) -> Option<Now>,
) -> OpResult {
    let generation = caller(home, request)?;
    let action = text(request, "action")?;
    match action {
        "create" => {
            let turn = user_turn(home, &generation, asked_at(request)?, observe)?;
            let wanted = children::Request {
                title: text(request, "title")?,
                brief: request
                    .args
                    .get("brief")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                task: text(request, "task")?,
            };
            let (child, new) = children::request(home, turn, &wanted).map_err(map_error)?;
            object(json!({"session":view(&child),"new":new}))
        }
        "list" => {
            let children = children::list(home).map_err(OpError::io)?;
            let sessions: Vec<_> = children.iter().rev().take(20).map(summary).collect();
            object(json!({"sessions":sessions}))
        }
        "get" => {
            let child = children::get(home, session_id(request)?).map_err(map_error)?;
            object(json!({"session":view(&child)}))
        }
        "stop" => {
            user_turn(home, &generation, asked_at(request)?, observe)?;
            let child = children::request_stop(home, session_id(request)?).map_err(map_error)?;
            object(json!({"session":view(&child)}))
        }
        _ => Err(OpError::invalid("action must be create, list, get or stop")),
    }
}

fn text<'a>(request: &'a DaemonRequest, key: &str) -> Result<&'a str, OpError> {
    request
        .args
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| OpError::invalid(format!("{key} is required")))
}

/// When the tool was called, by the MCP server beside the Runtime.
fn asked_at(request: &DaemonRequest) -> Result<DateTime<FixedOffset>, OpError> {
    DateTime::parse_from_rfc3339(text(request, "asked_at")?)
        .map_err(|_| OpError::invalid("asked_at is not a time"))
}

fn session_id(request: &DaemonRequest) -> Result<Uuid, OpError> {
    Uuid::parse_str(text(request, "session_id")?)
        .map_err(|_| OpError::invalid("session_id is not a session ID"))
}

fn map_error(error: children::Error) -> OpError {
    let code = match &error {
        children::Error::Invalid(_) => "invalid_args",
        children::Error::AlreadyOpened => "chet_session_already_opened",
        children::Error::NotFound => "chet_session_not_found",
        children::Error::Io(_) => "chet_sessions_unavailable",
    };
    OpError::new(code, error.to_string())
}

fn summary(child: &Child) -> Value {
    json!({"session_id":child.id,"title":child.title,"state":child.state,
           "created_at":child.created_at,"ended_at":child.ended_at,"error":child.error})
}

fn view(child: &Child) -> Value {
    let mut view = summary(child);
    view["task"] = json!(child.task);
    view["result"] = json!(child.result);
    view["result_truncated"] = json!(child.truncated);
    view["stop_requested"] = json!(child.stop_requested);
    view
}

/// The Runtime launch of the first Chet's main session that calls, by its origin.
fn caller(home: &HomeLayout, request: &DaemonRequest) -> Result<String, OpError> {
    let denied = || {
        OpError::new(
            "permission_denied",
            "Only Chet's main conversation can open sessions.",
        )
    };
    if request.args.get("by").and_then(Value::as_str) != Some("user")
        || [
            "_cccc_native_binding",
            "_cccc_native_source_binding",
            "_cccc_web_binding",
            "chet",
        ]
        .iter()
        .any(|key| request.args.contains_key(*key))
    {
        return Err(denied());
    }
    let origin = request
        .args
        .get(voice_notifications::ORIGIN_ARG)
        .and_then(Value::as_str)
        .ok_or_else(denied)?;
    voice_notifications::origin_generation(home, origin).map_err(|error| {
        if error.kind() == std::io::ErrorKind::InvalidInput {
            denied()
        } else {
            OpError::io(error)
        }
    })
}

#[derive(Deserialize)]
struct Observation {
    state: Now,
}

/// What the holder says runs now.
#[derive(Clone, Deserialize)]
struct Now {
    disconnected: bool,
    /// The inputs that wait, and those the Runtime works on or is just done with.
    in_flight: Option<(Vec<String>, Vec<String>)>,
    voice: HashMap<String, Uuid>,
    #[serde(default)]
    live: Option<Live>,
}

#[derive(Clone, Deserialize)]
struct Live {
    turn_id: String,
    delegation_ids: Vec<String>,
}

/// The turn that runs now, if every input in it is the user's own and the history says
/// that this turn took it and has not ended. Anything else, and anything that cannot be
/// told, is refused. No Runtime names the turn a tool call belongs to, so a call made
/// before this turn took its input is an earlier turn's.
fn user_turn(
    home: &HomeLayout,
    generation: &str,
    asked_at: DateTime<FixedOffset>,
    observe: impl Fn(&str) -> Option<Now>,
) -> Result<Turn, OpError> {
    let mut asked_in: Option<String> = None;
    for read in 0..READS {
        if read > 0 {
            std::thread::sleep(READ_AGAIN);
        }
        // The request belongs to the turn it was made in, so the first look has to name it:
        // the next turn may be someone else's.
        let Some(now) = observe(generation).filter(|now| !now.disconnected) else {
            break;
        };
        let Some(live) = &now.live else {
            break;
        };
        if asked_in.get_or_insert_with(|| live.turn_id.clone()) != &live.turn_id {
            break;
        }
        // `live` may be an earlier look and leaves out another member's private result;
        // `working` may still name the turn before. Only when they agree is this the turn.
        let Some((_, working)) = &now.in_flight else {
            continue;
        };
        let names = |ids: &[String]| ids.iter().cloned().collect::<BTreeSet<_>>();
        if working.is_empty() || names(working) != names(&live.delegation_ids) {
            continue;
        }
        let store = Store::for_home(home);
        let receipt = Receipt {
            generation: generation.into(),
            turn_id: live.turn_id.clone(),
        };
        let mut inputs = Vec::new();
        for id in working {
            inputs.push(from_user(&store, id, &now.voice, &receipt, asked_at)?);
        }
        if inputs.contains(&Source::Other) {
            break;
        }
        if inputs.contains(&Source::NotYetTaken) {
            continue;
        }
        return Ok(Turn {
            generation: receipt.generation,
            turn_id: receipt.turn_id,
        });
    }
    Err(OpError::new(
        "chet_session_needs_user",
        "The user did not start this turn, or that could not be confirmed. Only the user's own message to you can open or stop a session. Tell the user what you would like to open and why; do not try again in this turn.",
    ))
}

#[derive(PartialEq)]
enum Source {
    User,
    /// The user's, without a receipt so far: the holder writes it just after the turn starts.
    NotYetTaken,
    Other,
}

fn from_user(
    store: &Store,
    key: &str,
    voice: &HashMap<String, Uuid>,
    turn: &Receipt,
    asked_at: DateTime<FixedOffset>,
) -> Result<Source, OpError> {
    if key.starts_with("chet-group:") {
        return Ok(Source::Other);
    }
    let Some(id) = resolve_input_id(key, voice) else {
        return Ok(Source::Other);
    };
    let records = store
        .find_input(id)
        .map_err(super::chet_history::map_error)?
        .unwrap_or_default();
    let (mut own, mut taken) = (false, false);
    for record in &records {
        match record {
            Record::Input { id: input, .. } => own |= *input == id && OwnInput::of(id).is_none(),
            Record::VoiceDelegation { id: input, .. } | Record::ImInput { id: input, .. } => {
                own |= *input == id;
            }
            Record::Receipt {
                created_at,
                receipt,
                ..
            } => {
                let before_the_call = DateTime::parse_from_rfc3339(created_at)
                    .is_ok_and(|taken_at| taken_at <= asked_at);
                if receipt != turn || !before_the_call {
                    return Ok(Source::Other);
                }
                taken = true;
            }
            Record::Result { .. } | Record::NotStarted { .. } => return Ok(Source::Other),
            _ => {}
        }
    }
    Ok(match (own, taken) {
        (true, true) => Source::User,
        (true, false) => Source::NotYetTaken,
        (false, _) => Source::Other,
    })
}
