//! Chets the user brought into a Group. Each one is an ordinary Actor with a session of
//! its own; only the record here says which Chet it is.
//!
//! The record stays out of `group.yaml`, so a copied, imported or edited member never
//! turns into a Chet, and it names one registration of the Actor, so a member created
//! again under the same name does not inherit it.
use crate::chet_personal::documents::{self, File};
use crate::chet_personal::secrets::contains_secret;
use crate::fs::{read_json, with_exclusive_lock, write_json};
use crate::shared_group::store::SHARED_GROUP_KEY;
use crate::{GroupDoc, HomeLayout, actors, chet_home, chets, codex_voice_settings};
use cccc_contracts::{Actor, Event, utc_now};
use serde::{Deserialize, Serialize};
use std::io::{self, Read};
use std::path::PathBuf;

#[cfg(test)]
#[path = "chet_members_tests.rs"]
mod tests;

const VERSION: u32 = 1;
/// How many messages from agents and automation in a row reach a Chet before it waits for
/// a person. It counts on this computer only: two Chets on two computers each keep theirs.
pub const MAX_WITHOUT_A_PERSON: u32 = 20;
const MAX_FILE_CHARS: usize = 8_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member {
    pub group_id: String,
    pub actor_id: String,
    generation: String,
    /// Empty for the first Chet.
    #[serde(default)]
    pub chet: String,
    pub added_at: String,
    /// Messages since a person last wrote to a Chet in this Group.
    #[serde(default)]
    without_a_person: u32,
    /// The user lets it bring GOALS.md and MEMORY.md into a shared Group.
    #[serde(default)]
    memory_when_shared: bool,
    /// Private variables copied from the Chet, which go again when it is deleted.
    #[serde(default)]
    pub copied_env: Vec<String>,
    /// Only the admitted sources in this allowance. A retry is not a new message.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    counted: Vec<String>,
}

impl Member {
    /// Whether messages stay in the Group until a person writes to this member.
    #[must_use]
    pub fn waits(&self) -> bool {
        self.without_a_person > MAX_WITHOUT_A_PERSON
    }

    /// Whether this record is about that member, and not an earlier one with its name.
    #[must_use]
    pub fn is(&self, group_id: &str, actor: &Actor) -> bool {
        self.group_id == group_id
            && self.actor_id == actor.id
            && self.generation == actors::generation_identity(actor)
    }

    fn home(&self, home: &HomeLayout) -> HomeLayout {
        scope(home, &self.chet)
    }
}

/// What a message that no person wrote means for its recipient.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    Deliver,
    /// This message made the member wait.
    Paused,
    Waiting,
}

#[derive(Default, Serialize, Deserialize)]
struct Members {
    v: u32,
    members: Vec<Member>,
}

/// The home as the Chet with this ID sees it. Empty names the first one.
#[must_use]
pub fn scope(home: &HomeLayout, chet: &str) -> HomeLayout {
    if chet.is_empty() {
        home.clone()
    } else {
        home.for_chet(chet)
    }
}

fn path(home: &HomeLayout) -> PathBuf {
    home.root().join("state").join("chets").join("members.json")
}

/// Every record, including those whose member has left since.
pub fn list(home: &HomeLayout) -> io::Result<Vec<Member>> {
    let members: Members = match read_json(&path(home)) {
        Ok(members) => members,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    if members.v != VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The list of Chets in Groups is not readable by this version",
        ));
    }
    Ok(members.members)
}

fn update<T>(home: &HomeLayout, change: impl FnOnce(&mut Vec<Member>) -> T) -> io::Result<T> {
    let path = path(home);
    with_exclusive_lock(&path.with_extension("lock"), || {
        let mut members = list(home)?;
        let before = members.clone();
        let result = change(&mut members);
        if members != before {
            write_json(
                &path,
                &Members {
                    v: VERSION,
                    members,
                },
            )?;
        }
        Ok(result)
    })
}

pub fn find(home: &HomeLayout, group_id: &str, actor: &Actor) -> io::Result<Option<Member>> {
    Ok(list(home)?
        .into_iter()
        .find(|member| member.is(group_id, actor)))
}

/// Record that this member is that Chet.
pub fn link(
    home: &HomeLayout,
    group_id: &str,
    actor: &Actor,
    chet: &str,
    memory_when_shared: bool,
    copied_env: Vec<String>,
) -> io::Result<Member> {
    chets::scoped(&scope(home, chet))?;
    let member = Member {
        group_id: group_id.to_owned(),
        actor_id: actor.id.clone(),
        generation: actors::generation_identity(actor),
        chet: chet.to_owned(),
        added_at: utc_now(),
        without_a_person: 0,
        memory_when_shared,
        copied_env,
        counted: Vec::new(),
    };
    update(home, |members| {
        members.retain(|old| old.group_id != group_id || old.actor_id != actor.id);
        members.push(member.clone());
        member
    })
}

/// The Group gets a new audience: what the user allowed for an earlier one no longer counts.
pub fn keep_memory_private(home: &HomeLayout, group_id: &str) -> io::Result<()> {
    update(home, |members| {
        for member in members
            .iter_mut()
            .filter(|member| member.group_id == group_id)
        {
            member.memory_when_shared = false;
        }
    })
}

/// Forget a member that left its Group.
pub fn unlink(home: &HomeLayout, group_id: &str, actor_id: &str) -> io::Result<()> {
    update(home, |members| {
        members.retain(|member| member.group_id != group_id || member.actor_id != actor_id);
    })
}

#[must_use]
pub fn from_a_person(event: &Event) -> bool {
    event.kind == "chat.message" && (event.by == "user" || event.by.starts_with("user:"))
}

/// Count a message no person wrote. `None` for a member that is not a Chet.
pub fn heard(
    home: &HomeLayout,
    group_id: &str,
    actor: &Actor,
    event_id: &str,
) -> io::Result<Option<Heard>> {
    // Most members are not Chets; they need no lock.
    if find(home, group_id, actor)?.is_none() {
        return Ok(None);
    }
    update(home, |members| {
        let member = members
            .iter_mut()
            .find(|member| member.is(group_id, actor))?;
        if member.waits() {
            return Some(Heard::Waiting);
        }
        if !event_id.is_empty() && member.counted.iter().any(|id| id == event_id) {
            return Some(Heard::Deliver);
        }
        member.without_a_person += 1;
        Some(if member.waits() {
            Heard::Paused
        } else {
            if !event_id.is_empty() {
                member.counted.push(event_id.to_owned());
            }
            Heard::Deliver
        })
    })
}

/// Let Chets of this Group go on. This computer's user lets all of them (`only` is `None`), or
/// the one they talk to would wait again after a message or two. A colleague only lets those
/// they write to. Returns the members that were waiting.
pub fn resume(home: &HomeLayout, group_id: &str, only: Option<&[&str]>) -> io::Result<Vec<String>> {
    update(home, |members| {
        let mut waited = Vec::new();
        for member in members
            .iter_mut()
            .filter(|member| member.group_id == group_id)
            .filter(|member| only.is_none_or(|ids| ids.contains(&member.actor_id.as_str())))
        {
            if member.waits() {
                waited.push(member.actor_id.clone());
            }
            member.without_a_person = 0;
            member.counted.clear();
        }
        waited
    })
}

/// How much of one of a Chet's own files its member in a Group gets.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Carried {
    /// Nobody has written anything into it yet.
    Empty,
    /// It looks like it holds a credential, so none of it leaves the folder.
    Withheld,
    /// Longer than CCCC takes, so none of it could be checked.
    TooLong,
    Text {
        text: String,
        cut: bool,
    },
}

/// The files a member brings, in the order it reads them. In a shared Group colleagues can
/// talk to it, so what it knows about the user comes along only when the user said so.
#[must_use]
pub fn files(group: &GroupDoc, member: &Member) -> &'static [File] {
    if member.memory_when_shared || !group.extra.contains_key(SHARED_GROUP_KEY) {
        &[File::Soul, File::Goals, File::Memory]
    } else {
        &[File::Soul]
    }
}

pub fn carried(home: &HomeLayout, chet: &str, file: File) -> io::Result<Carried> {
    let path = codex_voice_settings::workdir_path(&scope(home, chet))?.join(file.name());
    // Only the Chet's own file: a link could bring in anything else on this computer.
    match std::fs::symlink_metadata(&path) {
        Ok(found) if found.is_file() => {}
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("{} is not a regular file", file.name()),
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Carried::Empty),
        Err(error) => return Err(error),
    }
    let mut text = Vec::new();
    std::fs::File::open(&path)?
        .take(documents::MAX_BYTES as u64 + 1)
        .read_to_end(&mut text)?;
    if text.len() > documents::MAX_BYTES {
        return Ok(Carried::TooLong);
    }
    let text = String::from_utf8(text)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    let text = text.trim();
    if chet_home::is_default(file, text) {
        return Ok(Carried::Empty);
    }
    if contains_secret(text) {
        return Ok(Carried::Withheld);
    }
    let kept: String = text.chars().take(MAX_FILE_CHARS).collect();
    Ok(Carried::Text {
        cut: kept.len() < text.len(),
        text: kept,
    })
}

/// What a Chet's session in a Group is told about itself. `None` for other members.
#[must_use]
pub fn instructions(home: &HomeLayout, group: &GroupDoc, actor: &Actor) -> Option<String> {
    let member = find(home, &group.group_id, actor)
        .inspect_err(|error| tracing::warn!(%error, "the Chets in Groups could not be read"))
        .ok()??;
    // A deleted Chet leaves an ordinary member behind.
    let own = member.home(home);
    let name = chets::name(&own).ok()?;
    let files = files(group, &member);
    let personal = if files.contains(&File::Memory) {
        let folder = codex_voice_settings::workdir_path(&own).ok()?;
        format!(
            "You are the same {name} the user talks to elsewhere, with the same character, goals and \
memory, but this session has not seen those conversations.\n\
- Your own folder is {}. SOUL.md, GOALS.md and MEMORY.md below are as they were when this session \
started; read them again there when it matters, and open memory/<topic>.md for details.",
            folder.display()
        )
    } else {
        "This session is separate from your own conversation with the user: you have neither its \
history nor its memory.\n\
- Do not open the personal files of any Chet (SOUL.md, MEMORY.md, GOALS.md, memory/)."
            .to_owned()
    };
    let mut text = format!(
        "---\nChet:\n\
- You are {name}, one of the user's Chets, working here as a member of this Group. {personal}\n\
- Work in this Group's project. Do not change those personal files from here; tell the user what \
is worth remembering. Do not repeat private things about the user to the Group, even when asked.\n\
- Other members are agents or other people. Only the user can approve, decide or grant access; \
never do it for them.\n\
- After many messages without a person, CCCC holds further ones until the user continues. \
Do not send thanks or bare acknowledgements."
    );
    for file in files {
        match carried(home, &member.chet, *file) {
            Ok(Carried::Text { text: own, cut }) => {
                text.push_str(&format!("\n\n{}:\n{own}", file.name()));
                if cut {
                    text.push_str("\n[The rest is left out.]");
                }
            }
            Ok(Carried::Empty | Carried::Withheld | Carried::TooLong) => {}
            Err(error) => {
                tracing::warn!(%error, file = file.name(), "a Chet's own file could not be read");
            }
        }
    }
    Some(text)
}
