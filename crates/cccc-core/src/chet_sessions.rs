//! The conversations of one Chet. The main one is the Chet's own and always exists;
//! voice, `@chet`, private IM chats and turns CCCC starts by itself reach only it.
//!
//! `HomeLayout::for_session` names one of the others. Its conversation and saved
//! Runtime session follow that scope, and it may use a model of its own. Settings,
//! folder, memory, linked Groups and attachments stay the Chet's and are shared by all.
use crate::HomeLayout;
use crate::chet_history::{self, Store};
use crate::chet_session_model::SessionModel;
use crate::fs::{read_json, with_exclusive_lock, write_json};
use cccc_contracts::AgentRuntimeSettings;
use serde::{Deserialize, Serialize};
use std::io;
use std::path::PathBuf;
use uuid::Uuid;

#[cfg(test)]
#[path = "chet_sessions_tests.rs"]
mod tests;

const VERSION: u32 = 1;
pub const MAIN: &str = "main";
/// Archived ones included, so the list stays readable in one request.
pub const MAX_SESSIONS: usize = 200;
const MAX_TITLE_CHARS: usize = 80;
const AUTO_TITLE_CHARS: usize = 40;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchSource {
    /// `main` or a session ID of the same Chet.
    pub session_id: String,
    pub record_id: Uuid,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    pub id: Uuid,
    #[serde(default)]
    pub title: String,
    /// A title the user chose is never replaced by one taken from a message.
    #[serde(default)]
    pub titled_by_user: bool,
    pub created_at: String,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub branched_from: Option<BranchSource>,
    /// `None` follows the Chet's settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<SessionModel>,
    /// `None` follows the Chet's settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<AgentRuntimeSettings>,
    /// Only for a clone of a Group member: whom it was made from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clone_of: Option<crate::group_clones::Source>,
    /// Being deleted: it takes no more messages, and deleting it can be tried again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleting: bool,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Registry {
    v: u32,
    #[serde(default)]
    main_title: String,
    #[serde(default)]
    pub(crate) sessions: Vec<Session>,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("this Chet session does not exist")]
    NotFound,
    #[error("there are too many Chet sessions")]
    TooMany,
    #[error("{0}")]
    Invalid(&'static str),
    #[error("the turn of this message has not ended yet")]
    BranchNotReady,
    #[error("this message cannot start a new session")]
    BranchInvalid,
    #[error(transparent)]
    History(#[from] chet_history::Error),
    #[error(transparent)]
    Io(#[from] io::Error),
}

#[derive(Default)]
pub struct Update {
    /// An empty title returns to the automatic one.
    pub title: Option<String>,
    pub archived: Option<bool>,
    /// `Some(None)` follows the Chet's settings again.
    pub model: Option<Option<SessionModel>>,
    /// `Some(None)` follows the Chet's settings again.
    pub runtime: Option<Option<AgentRuntimeSettings>>,
}

pub(crate) fn sessions_root(home: &HomeLayout) -> PathBuf {
    if let Some(group) = home.clone_group() {
        return crate::group_clones::root(home, group);
    }
    match home.chet() {
        Some(id) => crate::chets::state_dir(home, id),
        None => home.root().join("state").join("chet"),
    }
    .join("sessions")
}

/// Private records of one session: its conversation and saved Runtime session.
pub(crate) fn state_dir(home: &HomeLayout, id: Uuid) -> PathBuf {
    sessions_root(home).join(id.to_string())
}

fn read(home: &HomeLayout) -> io::Result<Registry> {
    let registry: Registry = match read_json(&sessions_root(home).join("registry.json")) {
        Ok(registry) => registry,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(Registry {
                v: VERSION,
                ..Registry::default()
            });
        }
        Err(error) => return Err(error),
    };
    if registry.v != VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The list of Chet sessions is not readable by this version",
        ));
    }
    Ok(registry)
}

pub(crate) fn update<T>(
    home: &HomeLayout,
    change: impl FnOnce(&mut Registry) -> Result<T, Error>,
) -> Result<T, Error> {
    // A deleted Chet's or Group's late request must not bring its records back.
    match home.clone_group() {
        Some(group) => drop(crate::group_clones::group(home, group)?),
        None => drop(crate::chets::scoped(home)?),
    }
    let root = sessions_root(home);
    private_dir(&root)?;
    let mut outcome = None;
    with_exclusive_lock(&root.join("registry.lock"), || {
        let mut registry = read(home)?;
        let result = change(&mut registry);
        if result.is_ok() {
            write_json(&root.join("registry.json"), &registry)?;
        }
        outcome = Some(result);
        Ok(())
    })?;
    outcome.expect("the change ran")
}

pub(crate) fn private_dir(path: &std::path::Path) -> io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The title of the main session and the others, in the order they were created.
pub fn list(home: &HomeLayout) -> io::Result<(String, Vec<Session>)> {
    let registry = read(home)?;
    Ok((registry.main_title, registry.sessions))
}

pub fn get(home: &HomeLayout, id: Uuid) -> Result<Session, Error> {
    read(home)?
        .sessions
        .into_iter()
        .find(|session| session.id == id)
        .ok_or(Error::NotFound)
}

/// The home of a session of the Chet that `home` is scoped to.
pub fn scope(home: &HomeLayout, id: &str) -> Result<HomeLayout, Error> {
    if id == MAIN {
        return Ok(home.main_session());
    }
    // Ids become path components: only the canonical form of an existing one passes.
    let parsed = Uuid::parse_str(id).map_err(|_| Error::NotFound)?;
    if parsed.to_string() != id {
        return Err(Error::NotFound);
    }
    get(home, parsed)?;
    Ok(home.for_session(parsed))
}

pub(crate) fn clean_title(title: &str) -> Result<String, Error> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() > MAX_TITLE_CHARS || title.chars().any(char::is_control) {
        return Err(Error::Invalid("the title is too long"));
    }
    Ok(title)
}

/// Create a session; nothing is started. Repeating the same ID returns the first one.
pub fn create(
    home: &HomeLayout,
    id: Uuid,
    title: &str,
    branched_from: Option<BranchSource>,
) -> Result<Session, Error> {
    if id.is_nil() {
        return Err(Error::Invalid("a session ID is required"));
    }
    let title = clean_title(title)?;
    update(home, |registry| {
        if let Some(existing) = registry.sessions.iter().find(|session| session.id == id) {
            return if existing.branched_from == branched_from {
                Ok(existing.clone())
            } else {
                Err(Error::Invalid("this session ID is already in use"))
            };
        }
        if registry.sessions.len() >= MAX_SESSIONS {
            return Err(Error::TooMany);
        }
        let directory = state_dir(home, id);
        // Left by a creation that never reached the list.
        match std::fs::remove_dir_all(&directory) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
        private_dir(&directory)?;
        if let Some(source) = &branched_from {
            let from = match source.session_id.as_str() {
                MAIN => home.main_session(),
                other => registry
                    .sessions
                    .iter()
                    .find(|session| session.id.to_string() == other)
                    .map(|session| home.for_session(session.id))
                    .ok_or(Error::NotFound)?,
            };
            Store::for_home(&from)
                .branch_into(&Store::for_home(&home.for_session(id)), source.record_id)
                .map_err(|error| match error {
                    chet_history::Error::BranchNotReady => Error::BranchNotReady,
                    chet_history::Error::UnknownInput => Error::BranchInvalid,
                    other => Error::History(other),
                })?;
        }
        // A branch goes on with the Runtime and model its conversation had.
        let (runtime, model) = branched_from
            .as_ref()
            .and_then(|source| {
                registry
                    .sessions
                    .iter()
                    .find(|session| session.id.to_string() == source.session_id)
            })
            .map(|from| (from.runtime.clone(), from.model.clone()))
            .unwrap_or_default();
        let session = Session {
            id,
            titled_by_user: !title.is_empty(),
            title,
            created_at: cccc_contracts::utc_now(),
            archived: false,
            branched_from,
            model,
            runtime,
            clone_of: None,
            deleting: false,
        };
        registry.sessions.push(session.clone());
        Ok(session)
    })
}

/// Change a session; `None` is the main one, which has no archive.
pub fn change(home: &HomeLayout, id: Option<Uuid>, next: Update) -> Result<(), Error> {
    let title = next.title.as_deref().map(clean_title).transpose()?;
    update(home, |registry| {
        let Some(id) = id else {
            if next.archived.is_some() {
                return Err(Error::Invalid("the main session cannot be archived"));
            }
            if next.model.is_some() || next.runtime.is_some() {
                return Err(Error::Invalid(
                    "the main session uses the Runtime and model in the Chet's settings",
                ));
            }
            if let Some(title) = title {
                registry.main_title = title;
            }
            return Ok(());
        };
        let session = registry
            .sessions
            .iter_mut()
            .find(|session| session.id == id)
            .ok_or(Error::NotFound)?;
        if let Some(title) = title {
            session.titled_by_user = !title.is_empty();
            session.title = title;
        }
        if let Some(archived) = next.archived {
            session.archived = archived;
        }
        if let Some(model) = next.model {
            session.model = model;
        }
        if let Some(runtime) = next.runtime {
            session.runtime = runtime;
        }
        Ok(())
    })
}

/// Name a session after the user's first message in it. The main one keeps no such title.
pub fn title_from_input(home: &HomeLayout, text: &str) -> Result<(), Error> {
    let Some(id) = home.session() else {
        return Ok(());
    };
    let line = text.lines().map(str::trim).find(|line| !line.is_empty());
    let title: String = line
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(AUTO_TITLE_CHARS)
        .collect();
    let title = title.trim().to_owned();
    if title.is_empty() || !get(home, id)?.title.is_empty() {
        return Ok(());
    }
    update(home, |registry| {
        if let Some(session) = registry
            .sessions
            .iter_mut()
            .find(|session| session.id == id && session.title.is_empty())
        {
            session.title = title;
        }
        Ok(())
    })
}
