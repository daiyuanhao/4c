//! Private clones of a Group's members. A clone starts from one message, talks only to the
//! user and is deleted for good when it is closed. Nothing it says reaches the Group.
//!
//! `HomeLayout::for_group_clones` names the clones of one Group. `chet_sessions` keeps
//! them like the sessions of a Chet, but each has settings of its own: a copy of its
//! source member's. The member's private values are not copied; they are read at launch.
use crate::chet_sessions::{self, Error, Session};
use crate::fs::{read_json, write_json};
use crate::group_scope::configured_scope;
use crate::{GroupDoc, GroupStore, HomeLayout, actors, ledger};
use cccc_contracts::{Actor, ActorAvatarBadge, AgentRuntimeSettings, Event, RuntimeStateSource};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::PathBuf;
use uuid::Uuid;

#[cfg(test)]
#[path = "group_clones_tests.rs"]
mod tests;

pub const MAX_CLONES: usize = 20;
const MAX_CONTEXT_BYTES: usize = 48 * 1024;
const OMITTED: &str = "[Omitted: this message may contain a credential]";

/// What a clone keeps of its source, so it can still be read after the member is gone.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub event_id: String,
    pub actor_id: String,
    /// A member added again under the same ID is another one.
    pub actor_generation: String,
    pub actor_title: String,
    #[serde(default)]
    pub avatar_asset_path: String,
    #[serde(default)]
    pub avatar_badge: Option<ActorAvatarBadge>,
    pub settings: AgentRuntimeSettings,
    /// The member's role notes in this Group.
    #[serde(default)]
    pub persona: String,
}

/// One message the clone starts with, for the user and for its first turn.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextMessage {
    pub event_id: String,
    pub by: String,
    pub by_title: String,
    pub text: String,
    pub ts: String,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SourceError {
    #[error("this message no longer exists")]
    MessageMissing,
    #[error("the member of this message is no longer in the Group")]
    Missing,
    #[error("a member on another person's computer cannot be cloned here")]
    Remote,
    #[error("this member cannot be cloned")]
    Unsupported,
}

pub(crate) fn root(home: &HomeLayout, group_id: &str) -> PathBuf {
    home.root()
        .join("state")
        .join("group_clones")
        .join(group_id)
}

/// The Group a clone belongs to must still exist.
pub(crate) fn group(home: &HomeLayout, group_id: &str) -> io::Result<GroupDoc> {
    GroupStore::new(home.root_layout())?.load(group_id)
}

/// Whether the Group was deleted. One that only cannot be read right now was not.
#[must_use]
pub fn group_is_gone(home: &HomeLayout, group_id: &str) -> bool {
    group(home, group_id).is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
}

/// The clone `home` is scoped to.
pub fn scoped(home: &HomeLayout) -> io::Result<Option<(String, Session, Source)>> {
    let Some(group_id) = home.clone_group() else {
        return Ok(None);
    };
    let missing = || io::Error::new(io::ErrorKind::NotFound, "This clone does not exist");
    let id = home.session().ok_or_else(missing)?;
    let session = chet_sessions::get(home, id).map_err(|error| match error {
        Error::NotFound => missing(),
        Error::Io(error) => error,
        error => io::Error::other(error),
    })?;
    let source = session.clone_of.clone().ok_or_else(missing)?;
    Ok(Some((group_id.to_owned(), session, source)))
}

/// The member a clone was made from, unless it was removed or replaced since.
#[must_use]
pub fn source_actor<'a>(group: &'a GroupDoc, source: &Source) -> Option<&'a Actor> {
    actors::find(group, &source.actor_id)
        .filter(|actor| actors::generation_identity(actor) == source.actor_generation)
}

fn gone() -> io::Error {
    io::Error::new(
        io::ErrorKind::NotFound,
        "The member this clone was made from is no longer in the Group",
    )
}

fn live_source(home: &HomeLayout) -> io::Result<(GroupDoc, Actor)> {
    let (group_id, _, source) = scoped(home)?.ok_or_else(gone)?;
    let group = group(home, &group_id)?;
    let actor = source_actor(&group, &source).cloned().ok_or_else(gone)?;
    Ok((group, actor))
}

/// Whether what a clone runs with is still there. Every other session needs no source.
pub fn has_source(home: &HomeLayout) -> io::Result<bool> {
    if home.clone_group().is_none() {
        return Ok(true);
    }
    match live_source(home) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        other => other.map(|_| true),
    }
}

/// The folder the source member works in.
pub(crate) fn workdir(home: &HomeLayout) -> io::Result<PathBuf> {
    let (group, actor) = live_source(home)?;
    configured_scope(&group, Some(&actor))
        .map(|scope| scope.path)
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "The member this clone was made from has no folder",
            )
        })
}

/// The member's own environment, private values included. A Profile brings its own.
pub(crate) fn environment(home: &HomeLayout) -> io::Result<BTreeMap<String, String>> {
    let (group, actor) = live_source(home)?;
    if !actor.profile_id.is_empty() {
        return Ok(BTreeMap::new());
    }
    let mut environment = actor.env.clone();
    match read_json::<BTreeMap<String, String>>(&actor_secret_path(
        home,
        &group.group_id,
        &actor.id,
    )) {
        Ok(private) => environment.extend(private),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    Ok(environment)
}

/// Where a member's private environment is kept.
#[must_use]
pub fn actor_secret_path(home: &HomeLayout, group_id: &str, actor_id: &str) -> PathBuf {
    let digest = format!("{:x}", Sha256::digest(actor_id.as_bytes()));
    let slug = actor_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                character
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches(['.', '_', '-'])
        .chars()
        .take(24)
        .collect::<String>();
    let slug = if slug.is_empty() { "actor" } else { &slug };
    home.root()
        .join("state/secrets/actors")
        .join(group_id)
        .join(format!("{slug}.{}.json", &digest[..16]))
}

fn is_person(by: &str) -> bool {
    by == "user" || by.starts_with("user:")
}

fn is_remote(group: &GroupDoc, id: &str) -> bool {
    actors::shared_agents(group).any(|agent| agent["id"].as_str() == Some(id))
}

/// Whom a clone started from this message is made from: the member who wrote it, or the
/// first member here that a person addressed, or else the foreman.
pub fn resolve<'a>(
    home: &HomeLayout,
    group: &'a GroupDoc,
    event: &Event,
) -> Result<&'a Actor, SourceError> {
    if event.kind != "chat.message" {
        return Err(SourceError::MessageMissing);
    }
    if actors::has_current_chet_provenance(group, event) {
        return Err(SourceError::Unsupported);
    }
    let actor = if is_person(&event.by) {
        let to = recipients(event);
        let named = |id: &&String| !id.starts_with('@') && !is_person(id);
        if let Some(actor) = to.iter().find_map(|id| member(group, id)) {
            actor
        } else if let Some(id) = to.iter().find(named) {
            // Never quietly someone else than the member the user addressed.
            return Err(if is_remote(group, id) {
                SourceError::Remote
            } else {
                SourceError::Missing
            });
        } else if to.iter().any(|id| id.eq_ignore_ascii_case("@chet")) {
            return Err(SourceError::Unsupported);
        } else {
            actors::unique_available_foreman(group).map_err(|_| {
                if actors::shared_agents(group).next().is_some() {
                    SourceError::Remote
                } else {
                    SourceError::Missing
                }
            })?
        }
    } else if let Some(actor) = member(group, &event.by) {
        actor
    } else if is_remote(group, &event.by) {
        return Err(SourceError::Remote);
    } else {
        return Err(SourceError::Missing);
    };
    let supported = actor.external_session_id.is_empty()
        && actor.acp_plugin_id.is_empty()
        && actor.runtime_state_source != RuntimeStateSource::ExternalSession
        // A Chet in a Group brings its own memory, which a clone must not share.
        && matches!(crate::chet_members::find(home, &group.group_id, actor), Ok(None))
        && crate::codex_voice_settings::supports_structured_runtime(
            actor.runtime,
            settings(actor).runtime_mode,
        );
    supported.then_some(actor).ok_or(SourceError::Unsupported)
}

fn member<'a>(group: &'a GroupDoc, id: &str) -> Option<&'a Actor> {
    actors::visible(group).find(|actor| actor.id == id)
}

fn recipients(event: &Event) -> Vec<String> {
    event
        .data
        .get("to")
        .and_then(|to| serde_json::from_value(to.clone()).ok())
        .unwrap_or_default()
}

/// The member's runtime, as a conversation CCCC shows itself.
fn settings(actor: &Actor) -> AgentRuntimeSettings {
    AgentRuntimeSettings {
        runtime: actor.runtime,
        runtime_mode: crate::codex_voice_settings::default_runtime_mode(actor.runtime),
        command: actor.command.clone(),
        profile_id: actor.profile_id.clone(),
        profile_scope: actor.profile_scope.clone(),
        profile_owner: actor.profile_owner.clone(),
    }
}

/// What the user and this member said to each other up to `event`, and what `event` quotes:
/// the newest part that fits, oldest first.
fn context(
    events: &[Event],
    group: &GroupDoc,
    actor: &Actor,
    event_id: &str,
) -> Vec<ContextMessage> {
    let Some(at) = events.iter().position(|event| event.id == event_id) else {
        return Vec::new();
    };
    let events = &events[..=at];
    let mut quoted = HashSet::from([event_id.to_owned()]);
    for event in events.iter().rev() {
        if quoted.contains(&event.id)
            && let Some(parent) = event.data.get("reply_to").and_then(|value| value.as_str())
        {
            quoted.insert(parent.to_owned());
        }
    }
    let foreman = actors::unique_available_foreman(group).is_ok_and(|found| found.id == actor.id);
    let between = |event: &Event| {
        let to = recipients(event);
        if event.by == actor.id {
            return to
                .iter()
                .any(|id| is_person(id) || id == "@all" || id == "@user")
                || to.is_empty();
        }
        is_person(&event.by)
            && (to.iter().any(|id| *id == actor.id || id == "@all")
                || (!foreman && to.iter().any(|id| id == "@peers"))
                || (foreman && (to.is_empty() || to.iter().any(|id| id == "@foreman"))))
    };
    let mut left = MAX_CONTEXT_BYTES;
    let mut kept = Vec::new();
    for event in events.iter().rev() {
        if event.kind != "chat.message" || !(quoted.contains(&event.id) || between(event)) {
            continue;
        }
        // Only what is needed: a message with anything unusual must not go missing.
        let text = event.data.get("text").and_then(|text| text.as_str());
        let mut text = text.unwrap_or_default().to_owned();
        let files = event
            .data
            .get("attachments")
            .and_then(|files| files.as_array());
        for file in files.into_iter().flatten() {
            let name = |key: &str| file[key].as_str().filter(|name| !name.trim().is_empty());
            let title = name("title").or_else(|| name("name")).unwrap_or("file");
            text.push_str(&format!("\n[Attachment: {}]", title.trim()));
        }
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        let mut text = if crate::chet_personal::secrets::contains_secret(text) {
            OMITTED.to_owned()
        } else {
            text.to_owned()
        };
        let full = text.len() > left;
        if full {
            // The end of a message says most about what came next.
            text = format!("…{}", &text[text.ceil_char_boundary(text.len() - left)..]);
        }
        left = left.saturating_sub(text.len());
        kept.push(ContextMessage {
            event_id: event.id.clone(),
            by: event.by.clone(),
            by_title: title(group, &event.by),
            text,
            ts: event.ts.clone(),
        });
        if full || left == 0 {
            break;
        }
    }
    kept.reverse();
    kept
}

fn title(group: &GroupDoc, id: &str) -> String {
    let local = member(group, id).map(|actor| actor.title.trim());
    let remote = || {
        actors::shared_agents(group)
            .find(|agent| agent["id"].as_str() == Some(id))
            .and_then(|agent| agent["title"].as_str())
    };
    local
        .or_else(remote)
        .filter(|title| !title.is_empty())
        .unwrap_or(id)
        .to_owned()
}

#[derive(Debug, thiserror::Error)]
pub enum CreateError {
    #[error(transparent)]
    Source(#[from] SourceError),
    #[error(transparent)]
    Session(#[from] Error),
}

impl From<io::Error> for CreateError {
    fn from(error: io::Error) -> Self {
        Self::Session(error.into())
    }
}

/// Make a clone from a message; nothing is started. Repeating the same ID and message
/// returns the first one.
pub fn create(
    home: &HomeLayout,
    group_id: &str,
    id: Uuid,
    event_id: &str,
    title: &str,
) -> Result<Session, CreateError> {
    if id.is_nil() {
        return Err(Error::Invalid("a clone ID is required").into());
    }
    let title = chet_sessions::clean_title(title)?;
    let store = GroupStore::new(home.root_layout())?;
    let group = store.load(group_id)?;
    let home = home.for_group_clones(group_id);
    let repeated = |session: &Session| {
        let same = session
            .clone_of
            .as_ref()
            .map(|source| source.event_id.as_str());
        if same == Some(event_id) && !session.deleting {
            Ok(session.clone())
        } else {
            Err(Error::Invalid("this clone ID is already in use"))
        }
    };
    if let Ok(existing) = chet_sessions::get(&home, id) {
        return Ok(repeated(&existing)?);
    }
    let events = ledger::read_all(&store.ledger_path(group_id)?)?;
    let event = events
        .iter()
        .find(|event| event.id == event_id)
        .ok_or(SourceError::MessageMissing)?;
    let actor = resolve(&home, &group, event)?;
    let context = context(&events, &group, actor, event_id);
    let help = crate::group_prompts::read_help(&store, group_id)?;
    let persona = help
        .content
        .map(|help| crate::group_prompts::parse_help_markdown(&help))
        .and_then(|mut help| help.actor_notes.remove(&actor.id))
        .unwrap_or_default();
    let source = Source {
        event_id: event_id.to_owned(),
        actor_id: actor.id.clone(),
        actor_generation: actors::generation_identity(actor),
        actor_title: self::title(&group, &actor.id),
        avatar_asset_path: actor.avatar_asset_path.clone(),
        avatar_badge: actor.avatar_badge.clone(),
        settings: crate::codex_voice_settings::normalize(settings(actor))?,
        persona,
    };
    Ok(chet_sessions::update(&home, |registry| {
        if let Some(existing) = registry.sessions.iter().find(|session| session.id == id) {
            return repeated(existing);
        }
        if registry.sessions.len() >= MAX_CLONES {
            return Err(Error::TooMany);
        }
        let directory = chet_sessions::state_dir(&home, id);
        remove_dir(&directory)?;
        chet_sessions::private_dir(&directory)?;
        write_json(&directory.join("context.json"), &context)?;
        let session = Session {
            id,
            titled_by_user: !title.is_empty(),
            title,
            created_at: cccc_contracts::utc_now(),
            archived: false,
            branched_from: None,
            model: None,
            runtime: None,
            clone_of: Some(source),
            deleting: false,
        };
        registry.sessions.push(session.clone());
        Ok(session)
    })?)
}

/// The messages the clone `home` is scoped to started with.
pub fn starting_context(home: &HomeLayout) -> io::Result<Vec<ContextMessage>> {
    let Some(id) = home.session().filter(|_| home.clone_group().is_some()) else {
        return Ok(Vec::new());
    };
    read_json(&chet_sessions::state_dir(home, id).join("context.json"))
}

/// From now on the clone takes no message and cannot start. `false`: it does not exist.
pub fn begin_delete(home: &HomeLayout, id: Uuid) -> Result<bool, Error> {
    match chet_sessions::get(home, id) {
        Err(Error::NotFound) => return Ok(false),
        other => drop(other?),
    }
    chet_sessions::update(home, |registry| {
        let found = registry
            .sessions
            .iter_mut()
            .find(|session| session.id == id);
        Ok(found.map(|session| session.deleting = true).is_some())
    })
}

/// Delete a stopped clone with everything CCCC kept of it.
pub fn finish_delete(home: &HomeLayout, id: Uuid) -> Result<(), Error> {
    chet_sessions::update(home, |registry| {
        // Files first: after a failure it is still listed, so it can be tried again.
        remove_dir(&chet_sessions::state_dir(home, id))?;
        registry.sessions.retain(|session| session.id != id);
        Ok(())
    })
}

/// The Groups that have clones, whether or not they still exist.
pub fn groups(home: &HomeLayout) -> io::Result<Vec<String>> {
    let entries = match std::fs::read_dir(home.root().join("state").join("group_clones")) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let names = entries.filter_map(|entry| entry.ok()?.file_name().into_string().ok());
    Ok(names
        .filter(|name| crate::group::validate_group_id(name).is_ok())
        .collect())
}

/// Delete the records of all clones of a Group whose clones have been stopped.
pub fn purge(home: &HomeLayout, group_id: &str) -> io::Result<()> {
    crate::group::validate_group_id(group_id)?;
    remove_dir(&root(home, group_id))
}

fn remove_dir(path: &std::path::Path) -> io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
