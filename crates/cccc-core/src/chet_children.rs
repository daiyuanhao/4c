//! The sessions Chet opened for its user, and what became of each one's task.
//!
//! They are ordinary sessions of `chet_sessions`. This list alone says who opened them and
//! is kept apart from the history and the session list: older versions refuse a history
//! with a record they do not know, and would drop a new field of the session list.
use crate::HomeLayout;
use crate::fs::{read_json, with_exclusive_lock, write_json};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io;
use std::path::PathBuf;
use uuid::Uuid;

#[cfg(test)]
#[path = "chet_children_tests.rs"]
mod tests;

const VERSION: u32 = 1;
pub const MAX_BRIEF_BYTES: usize = 4 * 1024;
pub const MAX_TASK_BYTES: usize = 4 * 1024;
const MAX_TITLE_CHARS: usize = 80;
/// The session keeps the whole answer.
const MAX_RESULT_BYTES: usize = 8 * 1024;
/// As many as there can be sessions.
const MAX_CHILDREN: usize = crate::chet_sessions::MAX_SESSIONS;
/// A request nobody took for this long must not start work out of the blue.
const TAKE_WITHIN_MINUTES: i64 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Waits for the Web server to open it.
    Requested,
    Running,
    /// The session asks the user for permission.
    NeedsUser,
    Completed,
    Failed,
    Stopped,
}

impl State {
    #[must_use]
    pub fn ended(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Stopped)
    }
}

/// The turn in which the user asked for it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Turn {
    pub generation: String,
    pub turn_id: String,
}

impl Turn {
    /// One turn opens one session, so its ID follows from the turn: asking again in the
    /// same turn, or after a restart, finds the first one.
    #[must_use]
    pub fn session_id(&self) -> Uuid {
        let mut digest = Sha256::new();
        digest.update(b"cccc.chet.child.v1\0");
        for part in [&self.generation, &self.turn_id] {
            digest.update((part.len() as u64).to_be_bytes());
            digest.update(part.as_bytes());
        }
        let mut bytes = [0; 16];
        bytes.copy_from_slice(&digest.finalize()[..16]);
        Uuid::from_bytes(bytes)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Child {
    /// Of the session, and of the first input in it.
    pub id: Uuid,
    pub turn: Turn,
    pub title: String,
    pub brief: String,
    pub task: String,
    pub created_at: String,
    pub state: State,
    /// The answer to the task, possibly cut.
    #[serde(default)]
    pub result: String,
    #[serde(default)]
    pub truncated: bool,
    /// Why it failed: `session_limit`, `not_taken`, `unconfirmed`, `chet_stopped`,
    /// `not_started`, or what the Runtime reported.
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub ended_at: Option<String>,
    #[serde(default)]
    pub stop_requested: bool,
    /// The main session has been told how it ended.
    #[serde(default)]
    pub reported: bool,
}

impl Child {
    /// The first message of the session, which the user reads there as it is.
    #[must_use]
    pub fn first_input(&self) -> String {
        if self.brief.is_empty() {
            self.task.clone()
        } else {
            format!("{}\n\n{}", self.task, self.brief)
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct List {
    v: u32,
    #[serde(default)]
    children: Vec<Child>,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("this turn already opened a session; one user message opens at most one")]
    AlreadyOpened,
    #[error("Chet did not open a session with this ID")]
    NotFound,
    #[error(transparent)]
    Io(#[from] io::Error),
}

pub struct Request<'a> {
    pub title: &'a str,
    pub brief: &'a str,
    pub task: &'a str,
}

/// How a session's task ended.
pub enum End {
    Completed(String),
    Failed(String),
    Stopped,
}

fn path(home: &HomeLayout) -> PathBuf {
    crate::chet_sessions::sessions_root(home).join("opened_by_chet.json")
}

fn read(home: &HomeLayout) -> io::Result<List> {
    let list: List = match read_json(&path(home)) {
        Ok(list) => list,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(List {
                v: VERSION,
                ..List::default()
            });
        }
        Err(error) => return Err(error),
    };
    if list.v != VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The sessions Chet opened are not readable by this version",
        ));
    }
    Ok(list)
}

/// `change` says whether it changed anything.
fn update<T>(
    home: &HomeLayout,
    change: impl FnOnce(&mut List) -> Result<(T, bool), Error>,
) -> Result<T, Error> {
    // A deleted Chet's late request must not bring its records back.
    crate::chets::scoped(home)?;
    crate::chet_sessions::private_dir(&crate::chet_sessions::sessions_root(home))?;
    let path = path(home);
    let mut outcome = None;
    with_exclusive_lock(&path.with_extension("lock"), || {
        let mut list = read(home)?;
        let result = change(&mut list);
        if matches!(result, Ok((_, true))) {
            write_json(&path, &list)?;
        }
        outcome = Some(result.map(|(value, _)| value));
        Ok(())
    })?;
    outcome.expect("the change ran")
}

/// In the order they were asked for.
pub fn list(home: &HomeLayout) -> io::Result<Vec<Child>> {
    Ok(read(home)?.children)
}

/// Changes with every change of the list, also with two within one tick of the file's time.
#[must_use]
pub fn stamp(home: &HomeLayout) -> Option<(std::time::SystemTime, u64, u64)> {
    let file = std::fs::metadata(path(home)).ok()?;
    // Each write replaces the file.
    #[cfg(unix)]
    let number = std::os::unix::fs::MetadataExt::ino(&file);
    #[cfg(not(unix))]
    let number = 0;
    Some((file.modified().ok()?, file.len(), number))
}

/// Those that have not ended, without the results of the others.
pub fn open(home: &HomeLayout) -> io::Result<Vec<Child>> {
    let mut children = list(home)?;
    children.retain(|child| !child.state.ended());
    Ok(children)
}

pub fn get(home: &HomeLayout, id: Uuid) -> Result<Child, Error> {
    list(home)?
        .into_iter()
        .find(|child| child.id == id)
        .ok_or(Error::NotFound)
}

/// Keep a request for a new session. The caller has checked that the user is who asks in
/// `turn`. The same request in the same turn returns the first one and `false`.
pub fn request(
    home: &HomeLayout,
    turn: Turn,
    request: &Request<'_>,
) -> Result<(Child, bool), Error> {
    let title = request
        .title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let (brief, task) = (request.brief.trim(), request.task.trim());
    if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS {
        return Err(Error::Invalid(
            "a title of at most 80 characters is required",
        ));
    }
    if title.chars().any(char::is_control) {
        return Err(Error::Invalid("the title has control characters"));
    }
    if task.is_empty() || task.len() > MAX_TASK_BYTES {
        return Err(Error::Invalid("a task of at most 4 KiB is required"));
    }
    if brief.len() > MAX_BRIEF_BYTES {
        return Err(Error::Invalid("the brief is longer than 4 KiB"));
    }
    if [title.as_str(), brief, task]
        .iter()
        .any(|text| crate::chet_personal::secrets::contains_secret(text))
    {
        return Err(Error::Invalid(
            "the request seems to contain a password or token; leave it out",
        ));
    }
    let id = turn.session_id();
    update(home, |list| {
        if let Some(existing) = list.children.iter().find(|child| child.id == id) {
            return if existing.title == title && existing.brief == brief && existing.task == task {
                Ok(((existing.clone(), false), false))
            } else {
                Err(Error::AlreadyOpened)
            };
        }
        while list.children.len() >= MAX_CHILDREN {
            let Some(oldest) = list.children.iter().position(|child| child.state.ended()) else {
                return Err(Error::Invalid("too many sessions are open"));
            };
            list.children.remove(oldest);
        }
        let child = Child {
            id,
            turn,
            title,
            brief: brief.into(),
            task: task.into(),
            created_at: cccc_contracts::utc_now(),
            state: State::Requested,
            result: String::new(),
            truncated: false,
            error: String::new(),
            ended_at: None,
            stop_requested: false,
            reported: false,
        };
        list.children.push(child.clone());
        Ok(((child, true), true))
    })
}

fn find(list: &mut List, id: Uuid) -> Result<&mut Child, Error> {
    list.children
        .iter_mut()
        .find(|child| child.id == id)
        .ok_or(Error::NotFound)
}

/// Ask the Web server to stop it. One that ended stays as it is.
pub fn request_stop(home: &HomeLayout, id: Uuid) -> Result<Child, Error> {
    update(home, |list| {
        let child = find(list, id)?;
        let changed = !child.state.ended() && !child.stop_requested;
        child.stop_requested |= changed;
        Ok((child.clone(), changed))
    })
}

/// What a session that has not ended does now.
pub fn progress(home: &HomeLayout, id: Uuid, state: State) -> Result<(), Error> {
    update(home, |list| {
        let child = find(list, id)?;
        let changed = !child.state.ended() && !state.ended() && child.state != state;
        if changed {
            child.state = state;
        }
        Ok(((), changed))
    })
}

/// How it ended. The first answer stays.
pub fn end(home: &HomeLayout, id: Uuid, end: End) -> Result<(), Error> {
    update(home, |list| {
        let child = find(list, id)?;
        if child.state.ended() {
            return Ok(((), false));
        }
        match end {
            End::Completed(text) => {
                child.state = State::Completed;
                let mut kept = text.len().min(MAX_RESULT_BYTES);
                while !text.is_char_boundary(kept) {
                    kept -= 1;
                }
                child.truncated = kept < text.len();
                child.result = text[..kept].to_owned();
            }
            End::Failed(error) => {
                child.state = State::Failed;
                child.error = error.chars().take(500).collect();
            }
            End::Stopped => child.state = State::Stopped,
        }
        child.ended_at = Some(cccc_contracts::utc_now());
        Ok(((), true))
    })
}

/// Whether a request waited too long to still be what the user expects.
#[must_use]
pub fn overdue(child: &Child, now: chrono::DateTime<chrono::Utc>) -> bool {
    child.state == State::Requested
        && chrono::DateTime::parse_from_rfc3339(&child.created_at).map_or(true, |created| {
            now.signed_duration_since(created) > chrono::Duration::minutes(TAKE_WITHIN_MINUTES)
        })
}

/// Those that ended and that the main session has not been told about.
pub fn unreported(home: &HomeLayout) -> io::Result<Vec<Child>> {
    let mut children = list(home)?;
    children.retain(|child| child.state.ended() && !child.reported);
    Ok(children)
}

/// The main session's Runtime has taken an input that told it about these.
pub fn mark_reported(home: &HomeLayout, ids: &[Uuid]) -> Result<(), Error> {
    update(home, |list| {
        let mut changed = false;
        for child in &mut list.children {
            if ids.contains(&child.id) && child.state.ended() && !child.reported {
                child.reported = true;
                changed = true;
            }
        }
        Ok(((), changed))
    })
}
